'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthSessionUser, hasSupabaseEnv, isReasonToReload, retryLoad, supabase, updateUserMetadataForSession } from '@/lib/supabaseClient';
import { isSignedOut } from '@/lib/authErrors';
import { collectChanges, createSerialLogSaveQueue } from '@/lib/medicationLog';

type MetadataRecord = Record<string, unknown>;
export type MetadataPatch = (scoped: MetadataRecord) => MetadataRecord;

const NAMESPACE = 'iamfine';
const DIET_STORE_PREFIX = 'diet-store-v2';
const WAIT_FOR_SAVES_MS = 3000;
// Every save replaces the whole account copy, so they run one after another across all screens.
export const accountSaveQueue = createSerialLogSaveQueue();

function asRecord(raw: unknown): MetadataRecord {
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as MetadataRecord : {};
}

export function readAccountScope(metadata: unknown) {
    return asRecord(asRecord(metadata)[NAMESPACE]);
}

async function patchNow(userId: string, patch: MetadataPatch): Promise<MetadataRecord | null> {
    if (!supabase) return null;
    try {
        const { user, metadataSource } = await getAuthSessionUser();
        // An offline session copy may be old. Saving it back would drop newer changes.
        if (!user || user.id !== userId || metadataSource !== 'server') return null;
        const { data } = await supabase.auth.getSession();
        if (data.session?.user.id !== userId) return null;
        const root = asRecord(user.user_metadata);
        const scoped = asRecord(root[NAMESPACE]);
        const { user: saved, error } = await updateUserMetadataForSession(data.session.access_token, {
            ...root,
            [NAMESPACE]: { ...scoped, ...patch(scoped) },
        });
        return error || !saved || saved.id !== userId ? null : asRecord(saved.user_metadata);
    } catch {
        return null;
    }
}

/**
 * For opening a screen: what was just saved on another one may still be on its way. A screen that can read
 * again does not wait long for it: it opens with what the account holds, and `readAgain` runs once that is over.
 */
export async function readAccount(readAgain?: () => void) {
    let isOver = false;
    const saves = accountSaveQueue.enqueue(async () => { isOver = true; });
    await (readAgain ? Promise.race([saves, new Promise((resolve) => { setTimeout(resolve, WAIT_FOR_SAVES_MS); })]) : saves);
    if (!isOver && readAgain) void saves.then(readAgain);
    return getAuthSessionUser();
}

/** Change only the given fields on the latest saved metadata; null means nothing was saved. */
export const patchAccountMetadata = collectChanges(accountSaveQueue, (userId, patches: MetadataPatch[]) => patchNow(userId, (scoped) =>
    patches.reduce<MetadataRecord>((changed, patch) => ({ ...changed, ...patch({ ...scoped, ...changed }) }), {})));

export function readDietStore(userId: string): MetadataRecord {
    try {
        return asRecord(JSON.parse(localStorage.getItem(`${DIET_STORE_PREFIX}:${userId}`) ?? '{}'));
    } catch {
        return {};
    }
}

/** Keep the meal screens' device copy in step with what was just saved. */
export function patchDietStore(userId: string, patch: MetadataRecord) {
    try {
        localStorage.setItem(`${DIET_STORE_PREFIX}:${userId}`, JSON.stringify({ ...readDietStore(userId), ...patch }));
    } catch {
        // The account copy is authoritative; a full device cache is not an error here.
    }
}

type AccountState = {
    status: 'loading' | 'signed_out' | 'error' | 'ready';
    userId: string | null;
    metadata: MetadataRecord;
};

const LOADING: AccountState = { status: 'loading', userId: null, metadata: {} };

export function useAccountMetadata() {
    const [state, setState] = useState<AccountState>(LOADING);
    const requestRef = useRef(0);

    const load = useCallback(async function read() {
        const request = ++requestRef.current;
        // A list that is already on screen stays there when it could not be read again.
        const fail = () => setState((current) => current.status === 'ready' ? current : { ...LOADING, status: 'error' });
        if (!hasSupabaseEnv || !supabase) {
            fail();
            return;
        }
        try {
            const { user, error, confirmed } = await readAccount(() => { if (request === requestRef.current) void read(); });
            if (request !== requestRef.current) return;
            // An unconfirmed copy can lack what was saved last, and old amounts invite saving them again.
            if (user && confirmed) {
                setState({ status: 'ready', userId: user.id, metadata: asRecord(user.user_metadata) });
                return;
            }
            if (!user && isSignedOut(error)) setState({ ...LOADING, status: 'signed_out' });
            else fail();
        } catch {
            if (request === requestRef.current) fail();
        }
    }, []);

    useEffect(() => {
        let timer = setTimeout(() => { void load(); }, 0);
        const subscription = supabase?.auth.onAuthStateChange((event, session) => {
            if (event === 'USER_UPDATED' || !isReasonToReload(event)) return;
            // The rest includes coming back to the app, as SIGNED_IN or after a long break as TOKEN_REFRESHED.
            const nextUserId = session?.user.id ?? null;
            // Never leave one account's medicine on screen while another one loads.
            setState((current) => current.userId === nextUserId && current.status === 'ready' ? current : LOADING);
            clearTimeout(timer);
            timer = setTimeout(() => { void load(); }, 0);
        }).data.subscription;
        return () => {
            requestRef.current += 1;
            clearTimeout(timer);
            subscription?.unsubscribe();
        };
    }, [load]);

    const reload = useCallback(() => {
        setState(LOADING);
        retryLoad(() => { void load(); });
    }, [load]);

    const save = useCallback(async (patch: MetadataPatch) => {
        const userId = state.userId;
        if (!userId) return false;
        const metadata = await patchAccountMetadata(userId, patch);
        if (!metadata) return false;
        setState((current) => current.userId === userId ? { ...current, metadata } : current);
        return true;
    }, [state.userId]);

    return { ...state, save, reload };
}
