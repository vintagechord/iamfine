'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { accountSaveQueue, readAccount } from '@/lib/accountMetadata';
import { getAuthSessionUser, hasSupabaseEnv, isReasonToReload, retryLoad, supabase, updateUserMetadataForSession } from '@/lib/supabaseClient';
import {
    areVisitScheduleListsSame,
    areVisitsUnknown,
    findMissingVisits,
    getVisitScheduleKey,
    hasSavedVisitSchedules,
    normalizeVisitScheduleList,
    parseVisitScheduleCache,
    parseVisitScheduleList,
    resolveVisitSchedules,
    type VisitScheduleItem,
} from '@/lib/visitSchedules';

const USER_METADATA_NAMESPACE = 'iamfine';

type VisitAccount = { userId: string | null; revision: number };

function buildUpdatedUserMetadata(raw: unknown, visitSchedules: VisitScheduleItem[]) {
    const root = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
    const namespaced = root[USER_METADATA_NAMESPACE];
    const scoped = namespaced && typeof namespaced === 'object' && !Array.isArray(namespaced)
        ? { ...(namespaced as Record<string, unknown>) } : {};
    scoped.visitSchedules = visitSchedules;
    root[USER_METADATA_NAMESPACE] = scoped;
    return root;
}

function isMissingAuthSession(error: unknown) {
    if (!error || typeof error !== 'object') return false;
    const candidate = error as { name?: string; message?: string };
    return candidate.name === 'AuthSessionMissingError' || /auth session missing/i.test(candidate.message ?? '');
}

function readLocalValue(key: string) {
    try { return localStorage.getItem(key); } catch { return null; }
}

function writeLocalValue(key: string, value: string) {
    try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function removeLocalValue(key: string) {
    try { localStorage.removeItem(key); } catch { /* The same list is offered again at worst. */ }
}

/**
 * Appointments for the signed-in account, or for this device when signed out.
 * accountRevision changes with the account so an open form can be discarded.
 */
export function useVisitSchedules() {
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    const [signedOut, setSignedOut] = useState(false);
    const [visits, setVisits] = useState<VisitScheduleItem[]>([]);
    /** Written on this device before signing in. They may be old or someone else's, so the person decides. */
    const [guestVisits, setGuestVisits] = useState<VisitScheduleItem[]>([]);
    const [metadata, setMetadata] = useState<unknown>(null);
    const [accountRevision, setAccountRevision] = useState(0);
    const accountRef = useRef<{ userId: string | null | undefined; revision: number; ready: boolean; mounted: boolean }>({
        userId: undefined, revision: 0, ready: false, mounted: false,
    });
    const changeAccountRef = useRef<(userId: string | null) => void>(() => {});
    const reloadRef = useRef<() => void>(() => {});

    const isCurrentAccount = useCallback((account: VisitAccount) => {
        const current = accountRef.current;
        return current.mounted && current.userId === account.userId && current.revision === account.revision;
    }, []);

    /** Items on success, false when it can be retried, null when the account changed. */
    const syncToAccount = useCallback((
        update: (current: VisitScheduleItem[]) => VisitScheduleItem[],
        account: VisitAccount,
        /** On-screen items to start from when the account has no saved list yet. */
        unsaved: VisitScheduleItem[],
        migration = false
    ) => accountSaveQueue.enqueue(async (): Promise<{ items: VisitScheduleItem[] } | false | null> => {
        // Leaving this screen must not cancel what was just saved here. The account itself is checked below.
        const isDropped = () => accountRef.current.mounted && !isCurrentAccount(account);
        if (isDropped()) return null;
        if (!account.userId || !supabase) return false;
        try {
            const { user, error, metadataSource } = await getAuthSessionUser();
            if (isDropped()) return null;
            if (error && !isMissingAuthSession(error)) return false;
            if (!user || user.id !== account.userId) {
                changeAccountRef.current(user?.id ?? null);
                return null;
            }
            // Session metadata can be old; writing it back would undo newer changes.
            if (metadataSource === 'session') return false;
            const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
            if (isDropped()) return null;
            if (sessionError && !isMissingAuthSession(sessionError)) return false;
            if (sessionData.session?.user.id !== account.userId) {
                changeAccountRef.current(sessionData.session?.user.id ?? null);
                return null;
            }
            // Existing server arrays, including an empty array after deletion, are authoritative.
            const current = resolveVisitSchedules(user.user_metadata, unsaved);
            if (migration && hasSavedVisitSchedules(user.user_metadata)) return { items: current };
            const items = normalizeVisitScheduleList(update(current));
            const { user: updatedUser, error: updateError } = await updateUserMetadataForSession(
                sessionData.session.access_token,
                buildUpdatedUserMetadata(user.user_metadata, items)
            );
            if (isDropped()) return null;
            if (updateError || !updatedUser) return false;
            if (updatedUser.id !== account.userId) {
                changeAccountRef.current(updatedUser.id);
                return null;
            }
            return { items };
        } catch {
            return isDropped() ? null : false;
        }
    }), [isCurrentAccount]);

    useEffect(() => {
        accountRef.current.mounted = true;
        let reloadTimer: ReturnType<typeof setTimeout> | null = null;

        const beginAccount = (userId: string | null | undefined) => {
            accountRef.current = { userId, revision: accountRef.current.revision + 1, ready: false, mounted: true };
            setAccountRevision(accountRef.current.revision);
            setReady(false);
            setFailed(false);
            setSignedOut(false);
            setVisits([]);
            setGuestVisits([]);
            setMetadata(null);
        };

        const load = async () => {
            let revision = accountRef.current.revision;
            try {
                const { user, error, metadataSource = 'server' } = hasSupabaseEnv && supabase
                    ? await readAccount(() => { if (accountRef.current.mounted) queueReload(); })
                    : { user: null, error: null, metadataSource: 'server' as const };
                if (!accountRef.current.mounted || revision !== accountRef.current.revision) return;
                if (error && !isMissingAuthSession(error)) throw error;
                const userId = user?.id ?? null;
                if (accountRef.current.userId !== userId) beginAccount(userId);
                revision = accountRef.current.revision;
                const account = { userId, revision };
                // The copy on this device says nothing newer than the list that is already on screen.
                if (metadataSource === 'session' && accountRef.current.ready) return;
                const localCache = parseVisitScheduleCache(readLocalValue(getVisitScheduleKey(userId)));
                let resolved = localCache ?? [];
                let offered: VisitScheduleItem[] = [];
                if (user) {
                    if (areVisitsUnknown(user.user_metadata, localCache, metadataSource)) throw new Error('The appointments could not be read.');
                    const localVisits = resolved;
                    resolved = resolveVisitSchedules(user.user_metadata, localCache, metadataSource);
                    if (metadataSource === 'server' && !hasSavedVisitSchedules(user.user_metadata) && localVisits.length > 0) {
                        // Older versions kept appointments on the device only. A failure is retried on the next save.
                        const result = await syncToAccount((current) => current, account, localVisits, true);
                        if (!isCurrentAccount(account) || result === null) return;
                        if (result) resolved = result.items;
                    }
                    const written = parseVisitScheduleList(readLocalValue(getVisitScheduleKey(null)));
                    if (metadataSource === 'server' && written.length > 0) {
                        offered = findMissingVisits(resolved, written);
                        if (offered.length === 0) removeLocalValue(getVisitScheduleKey(null));
                    }
                    if (metadataSource === 'server' && (localCache === null || !areVisitScheduleListsSame(localVisits, resolved))) {
                        writeLocalValue(getVisitScheduleKey(user.id), JSON.stringify(resolved));
                    }
                }
                if (!isCurrentAccount(account)) return;
                setVisits(resolved);
                setGuestVisits(offered);
                setMetadata(user?.user_metadata ?? null);
                setSignedOut(hasSupabaseEnv && !user);
                setFailed(false);
                accountRef.current.ready = true;
                setReady(true);
            } catch {
                // A list that is already on screen stays there when it could not be read again.
                if (!accountRef.current.mounted || revision !== accountRef.current.revision || accountRef.current.ready) return;
                setFailed(true);
            }
        };

        const queueReload = () => {
            if (reloadTimer) clearTimeout(reloadTimer);
            reloadTimer = setTimeout(() => { void load(); }, 0);
        };
        changeAccountRef.current = (userId) => {
            if (!accountRef.current.mounted) return;
            beginAccount(userId);
            queueReload();
        };
        reloadRef.current = () => {
            if (!accountRef.current.mounted) return;
            beginAccount(accountRef.current.userId);
            queueReload();
        };
        queueReload();
        const subscription = supabase?.auth.onAuthStateChange((event, session) => {
            const nextUserId = event === 'SIGNED_OUT' ? null : session?.user.id ?? null;
            if (event === 'SIGNED_OUT' || nextUserId !== accountRef.current.userId) {
                // Clear the previous account synchronously; session reads run outside this callback.
                changeAccountRef.current(nextUserId);
            } else if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && isReasonToReload(event)) {
                // Sent when the app comes back to the front; another device may have changed the list.
                queueReload();
            }
        }).data.subscription;
        return () => {
            accountRef.current.mounted = false;
            accountRef.current.ready = false;
            accountRef.current.revision += 1;
            if (reloadTimer) clearTimeout(reloadTimer);
            subscription?.unsubscribe();
        };
    }, [isCurrentAccount, syncToAccount]);

    /** True when saved, false when it can be retried, null when the account changed meanwhile. */
    const save = useCallback(async (update: (current: VisitScheduleItem[]) => VisitScheduleItem[]): Promise<boolean | null> => {
        const current = accountRef.current;
        if (!current.ready || current.userId === undefined) return false;
        const account = { userId: current.userId, revision: current.revision };
        let items: VisitScheduleItem[];
        if (account.userId) {
            const result = await syncToAccount(update, account, visits);
            if (!result) return result;
            items = result.items;
            writeLocalValue(getVisitScheduleKey(account.userId), JSON.stringify(items));
        } else {
            items = normalizeVisitScheduleList(update(visits));
            if (!writeLocalValue(getVisitScheduleKey(null), JSON.stringify(items))) return false;
        }
        window.dispatchEvent(new Event('iamfine:visits-changed'));
        if (!isCurrentAccount(account)) return null;
        setVisits(items);
        return true;
    }, [isCurrentAccount, syncToAccount, visits]);

    /** Once they are in the account, or not wanted, this device keeps none. Taking that back puts them here again. */
    const keepGuestVisits = useCallback((items: VisitScheduleItem[]) => {
        if (items.length > 0) writeLocalValue(getVisitScheduleKey(null), JSON.stringify(items));
        else removeLocalValue(getVisitScheduleKey(null));
        setGuestVisits(items);
    }, []);

    const reload = useCallback(() => retryLoad(() => reloadRef.current()), []);

    return { ready, failed, signedOut, visits, guestVisits, metadata, accountRevision, save, keepGuestVisits, reload };
}
