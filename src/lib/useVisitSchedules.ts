'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthSessionUser, hasSupabaseEnv, supabase, updateUserMetadataForSession } from '@/lib/supabaseClient';
import {
    areVisitScheduleListsSame,
    getVisitScheduleKey,
    hasSavedVisitSchedules,
    normalizeVisitScheduleList,
    parseVisitScheduleCache,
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

/**
 * Appointments for the signed-in account, or for this device when signed out.
 * accountRevision changes with the account so an open form can be discarded.
 */
export function useVisitSchedules() {
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    const [visits, setVisits] = useState<VisitScheduleItem[]>([]);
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
    const syncToAccount = useCallback(async (
        update: (current: VisitScheduleItem[]) => VisitScheduleItem[],
        account: VisitAccount,
        /** On-screen items to start from when the account has no saved list yet. */
        unsaved: VisitScheduleItem[],
        migration = false
    ): Promise<{ items: VisitScheduleItem[] } | false | null> => {
        if (!isCurrentAccount(account)) return null;
        if (!account.userId || !supabase) return false;
        try {
            const { user, error, metadataSource } = await getAuthSessionUser();
            if (!isCurrentAccount(account)) return null;
            if (error && !isMissingAuthSession(error)) return false;
            if (!user || user.id !== account.userId) {
                changeAccountRef.current(user?.id ?? null);
                return null;
            }
            // Session metadata can be old; writing it back would undo newer changes.
            if (metadataSource === 'session') return false;
            const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
            if (!isCurrentAccount(account)) return null;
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
            if (!isCurrentAccount(account)) return null;
            if (updateError || !updatedUser) return false;
            if (updatedUser.id !== account.userId) {
                changeAccountRef.current(updatedUser.id);
                return null;
            }
            return { items };
        } catch {
            return isCurrentAccount(account) ? false : null;
        }
    }, [isCurrentAccount]);

    useEffect(() => {
        accountRef.current.mounted = true;
        let reloadTimer: ReturnType<typeof setTimeout> | null = null;

        const beginAccount = (userId: string | null | undefined) => {
            accountRef.current = { userId, revision: accountRef.current.revision + 1, ready: false, mounted: true };
            setAccountRevision(accountRef.current.revision);
            setReady(false);
            setFailed(false);
            setVisits([]);
            setMetadata(null);
        };

        const load = async () => {
            const revision = accountRef.current.revision;
            try {
                const { user, error, metadataSource = 'server' } = hasSupabaseEnv && supabase
                    ? await getAuthSessionUser()
                    : { user: null, error: null, metadataSource: 'server' as const };
                if (!accountRef.current.mounted || revision !== accountRef.current.revision) return;
                if (error && !isMissingAuthSession(error)) throw error;
                const userId = user?.id ?? null;
                if (accountRef.current.userId !== userId) beginAccount(userId);
                const account = { userId, revision: accountRef.current.revision };
                const localCache = parseVisitScheduleCache(readLocalValue(getVisitScheduleKey(userId)));
                let resolved = localCache ?? [];
                if (user) {
                    const localVisits = resolved;
                    resolved = resolveVisitSchedules(user.user_metadata, localCache, metadataSource);
                    if (metadataSource === 'server' && !hasSavedVisitSchedules(user.user_metadata) && localVisits.length > 0) {
                        // Older versions kept appointments on the device only. A failure is retried on the next save.
                        const result = await syncToAccount((current) => current, account, localVisits, true);
                        if (!isCurrentAccount(account) || result === null) return;
                        if (result) resolved = result.items;
                    }
                    if (metadataSource === 'server' && (localCache === null || !areVisitScheduleListsSame(localVisits, resolved))) {
                        writeLocalValue(getVisitScheduleKey(user.id), JSON.stringify(resolved));
                    }
                }
                if (!isCurrentAccount(account)) return;
                setVisits(resolved);
                setMetadata(user?.user_metadata ?? null);
                accountRef.current.ready = true;
                setReady(true);
            } catch {
                if (!accountRef.current.mounted || revision !== accountRef.current.revision) return;
                accountRef.current.ready = false;
                setReady(false);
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
            if (!isCurrentAccount(account) || result === null) return null;
            if (result === false) return false;
            items = result.items;
            writeLocalValue(getVisitScheduleKey(account.userId), JSON.stringify(items));
        } else {
            items = normalizeVisitScheduleList(update(visits));
            if (!writeLocalValue(getVisitScheduleKey(null), JSON.stringify(items))) return false;
        }
        setVisits(items);
        window.dispatchEvent(new Event('iamfine:visits-changed'));
        return true;
    }, [isCurrentAccount, syncToAccount, visits]);

    const reload = useCallback(() => reloadRef.current(), []);

    return { ready, failed, visits, metadata, accountRevision, save, reload };
}
