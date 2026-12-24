'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthSessionUser, hasSupabaseEnv, supabase, updateUserMetadataForSession } from '@/lib/supabaseClient';
import { createSerialLogSaveQueue } from '@/lib/medicationLog';

type MetadataRecord = Record<string, unknown>;
export type MetadataPatch = (scoped: MetadataRecord) => MetadataRecord;

const NAMESPACE = 'iamfine';
const DIET_STORE_PREFIX = 'diet-store-v2';
// Quick taps are saved one after another so an earlier response cannot undo a later one.
const saveQueue = createSerialLogSaveQueue();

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

/** Change only the given fields on the latest saved metadata; null means nothing was saved. */
export function patchAccountMetadata(userId: string, patch: MetadataPatch) {
    return saveQueue.enqueue(() => patchNow(userId, patch));
}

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

    const load = useCallback(async () => {
        const request = ++requestRef.current;
        if (!hasSupabaseEnv || !supabase) {
            setState({ ...LOADING, status: 'error' });
            return;
        }
        try {
            const { user, error } = await getAuthSessionUser();
            if (request !== requestRef.current) return;
            if (user) {
                setState({ status: 'ready', userId: user.id, metadata: asRecord(user.user_metadata) });
                return;
            }
            const signedOut = !error || error.name === 'AuthSessionMissingError' || /session missing|refresh token|invalid|expired/i.test(error.message);
            setState({ ...LOADING, status: signedOut ? 'signed_out' : 'error' });
        } catch {
            if (request === requestRef.current) setState({ ...LOADING, status: 'error' });
        }
    }, []);

    useEffect(() => {
        let timer = setTimeout(() => { void load(); }, 0);
        const subscription = supabase?.auth.onAuthStateChange((event, session) => {
            if (event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') return;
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
        void load();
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
