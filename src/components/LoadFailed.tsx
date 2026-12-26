'use client';

import { useState } from 'react';
import { fetchWithLimit } from '@/lib/limitedFetch';

/** Shown in place of a form or list when saved information could not be read, so it never looks empty. */
export default function LoadFailed({ title, onRetry }: { title: string; onRetry?: () => void }) {
    const [checking, setChecking] = useState(false);
    const [stillOffline, setStillOffline] = useState(false);

    /** Without a connection the browser's own error page would take the place of this one, so ask for the page first. */
    const openAgain = async () => {
        setChecking(true);
        try {
            await fetchWithLimit(window.location.href, { method: 'HEAD', cache: 'no-store' });
            window.location.reload();
        } catch {
            setStillOffline(true);
            setChecking(false);
        }
    };

    return (
        <section className="uiCard mx-auto w-full max-w-3xl p-6" role="alert">
            <h1 className="text-2xl font-bold text-[var(--ui-ink)]">{title}</h1>
            <p className="mt-2 text-base text-[var(--ui-muted)]">
                {stillOffline ? '아직 인터넷에 연결되지 않았어요. 연결한 뒤 다시 눌러 주세요.' : '저장된 정보는 그대로 있어요. 연결을 확인하고 다시 불러와 주세요.'}
            </p>
            <button type="button" onClick={onRetry ?? openAgain} disabled={checking} className="uiButton uiButton--primary mt-5">
                {checking ? '불러오는 중…' : '다시 불러오기'}
            </button>
        </section>
    );
}
