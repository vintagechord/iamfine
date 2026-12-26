'use client';

import { useEffect, useRef, useState } from 'react';
import { patchAccountMetadata, readAccountScope } from '@/lib/accountMetadata';
import { getAuthSessionUser, supabase } from '@/lib/supabaseClient';

type TextScaleMode = 'normal' | 'large';

const TEXT_SCALE_STORAGE_KEY = 'iamfine:text-scale:v1';
/** Present while the size chosen here has not reached the account, whose older size must not undo it. */
const UNSENT_STORAGE_KEY = 'iamfine:text-scale-unsent:v1';
const LARGE_TEXT_CLASS = 'ui-text-large';
const UI_PREFERENCES_KEY = 'uiPreferences';

function normalizeTextScaleMode(raw: unknown): TextScaleMode | null {
    if (raw === 'normal' || raw === 'large') {
        return raw;
    }
    return null;
}

function applyTextScale(mode: TextScaleMode) {
    const root = document.documentElement;
    if (mode === 'large') {
        root.classList.add(LARGE_TEXT_CLASS);
    } else {
        root.classList.remove(LARGE_TEXT_CLASS);
    }
}

function readStoredTextScaleMode() {
    try {
        const stored = localStorage.getItem(TEXT_SCALE_STORAGE_KEY);
        return normalizeTextScaleMode(stored) ?? 'normal';
    } catch {
        return 'normal' as TextScaleMode;
    }
}

function hasUnsentTextScale() {
    try {
        return localStorage.getItem(UNSENT_STORAGE_KEY) !== null;
    } catch {
        return false;
    }
}

function setUnsentTextScale(unsent: boolean) {
    try {
        if (unsent) localStorage.setItem(UNSENT_STORAGE_KEY, '1');
        else localStorage.removeItem(UNSENT_STORAGE_KEY);
    } catch {
        // Ignore storage quota/privacy mode errors.
    }
}

function persistTextScaleMode(mode: TextScaleMode) {
    try {
        localStorage.setItem(TEXT_SCALE_STORAGE_KEY, mode);
    } catch {
        // Ignore storage quota/privacy mode errors.
    }
}

function readUiPreferences(scoped: Record<string, unknown>) {
    const raw = scoped[UI_PREFERENCES_KEY];
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

let lastSave = 0;

async function saveTextScale(textScale: TextScaleMode) {
    const thisSave = ++lastSave;
    try {
        const session = await supabase?.auth.getSession();
        const userId = session?.data.session?.user.id;
        if (!userId) return;
        const saved = await patchAccountMetadata(userId, (scoped) => ({
            [UI_PREFERENCES_KEY]: { ...readUiPreferences(scoped), textScale },
        }));
        if (!saved) console.error('글자 크기 설정 저장 실패');
        // A later tap that is still on its way has not reached the account, even when it chose the same size.
        else if (thisSave === lastSave && readStoredTextScaleMode() === textScale) setUnsentTextScale(false);
    } catch (error) {
        console.error('글자 크기 설정 저장 실패', error);
    }
}

export default function TextSizeToggle() {
    const [mode, setMode] = useState<TextScaleMode>('normal');
    // Counts taps so an account answer that arrives late cannot undo the size just chosen.
    const tapsRef = useRef(0);

    useEffect(() => {
        let canceled = false;
        const localMode = readStoredTextScaleMode();

        applyTextScale(localMode);
        const initialModeTimer = window.setTimeout(() => {
            setMode(localMode);
        }, 0);

        const syncModeFromAccount = async () => {
            const taps = tapsRef.current;
            const { user, metadataSource } = await getAuthSessionUser();
            if (canceled || !user || metadataSource !== 'server' || taps !== tapsRef.current) {
                return;
            }

            const accountMode = normalizeTextScaleMode(readUiPreferences(readAccountScope(user.user_metadata)).textScale);
            if (!accountMode || hasUnsentTextScale()) {
                void saveTextScale(readStoredTextScaleMode());
                return;
            }
            setMode(accountMode);
            applyTextScale(accountMode);
            persistTextScaleMode(accountMode);
        };

        // Runs once when the page opens and again when another account signs in.
        let syncedUserId: string | null = null;
        let syncTimer = 0;
        const subscription = supabase?.auth.onAuthStateChange((_event, session) => {
            const userId = session?.user.id ?? null;
            if (userId === syncedUserId) return;
            syncedUserId = userId;
            window.clearTimeout(syncTimer);
            if (userId) syncTimer = window.setTimeout(() => { void syncModeFromAccount(); }, 0);
        }).data.subscription;

        return () => {
            canceled = true;
            window.clearTimeout(initialModeTimer);
            window.clearTimeout(syncTimer);
            subscription?.unsubscribe();
        };
    }, []);

    const toggleTextScale = () => {
        const nextMode: TextScaleMode = mode === 'large' ? 'normal' : 'large';

        tapsRef.current += 1;
        setMode(nextMode);
        applyTextScale(nextMode);
        persistTextScaleMode(nextMode);
        setUnsentTextScale(true);
        void saveTextScale(nextMode);
    };

    return (
        <button
            type="button"
            className="uiButton uiButton--ghost uiButton--small textSizeToggle whitespace-nowrap"
            onClick={toggleTextScale}
            aria-label={mode === 'large' ? '글자 크기를 기본으로 변경' : '글자 크기를 크게 변경'}
            aria-pressed={mode === 'large'}
        >
            <span className="textSizeToggleIcon text-base font-semibold" aria-hidden="true">가</span>
            <span suppressHydrationWarning>{mode === 'large' ? '기본 글자' : '큰 글자'}</span>
        </button>
    );
}
