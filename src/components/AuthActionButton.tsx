'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { isSignedOut } from '@/lib/authErrors';
import { getAuthSessionUser, hasSupabaseEnv, signOutHere, supabase } from '@/lib/supabaseClient';

type AuthActionButtonProps = {
    showSignUpWhenLoggedOut?: boolean;
    showProfileWhenLoggedIn?: boolean;
};

export default function AuthActionButton({
    showSignUpWhenLoggedOut = false,
    showProfileWhenLoggedIn = false,
}: AuthActionButtonProps) {
    const [loggedIn, setLoggedIn] = useState(false);
    const [loading, setLoading] = useState(false);
    const [signOutError, setSignOutError] = useState(false);

    useEffect(() => {
        let mounted = true;

        const loadAuth = async () => {
            if (!hasSupabaseEnv || !supabase) {
                if (mounted) {
                    setLoggedIn(false);
                }
                return;
            }

            const { user, error } = await getAuthSessionUser();
            // When the check itself failed, the login is still stored on this device.
            if (mounted) {
                setLoggedIn(Boolean(user) || !isSignedOut(error));
            }
        };

        void loadAuth();

        if (!hasSupabaseEnv || !supabase) {
            return () => {
                mounted = false;
            };
        }

        const handleOnline = () => {
            void loadAuth();
        };
        window.addEventListener('online', handleOnline);

        const {
            data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
            if (session || event === 'SIGNED_OUT') setLoggedIn(Boolean(session));
        });

        return () => {
            mounted = false;
            window.removeEventListener('online', handleOnline);
            subscription.unsubscribe();
        };
    }, []);

    const handleSignOut = async () => {
        if (!supabase) {
            return;
        }

        setLoading(true);
        setSignOutError(false);
        try {
            if (await signOutHere()) {
                setSignOutError(true);
                return;
            }
            // A fresh page clears patient data held by any mounted client page.
            window.location.assign('/auth?mode=login');
        } catch {
            setSignOutError(true);
        } finally {
            setLoading(false);
        }
    };

    const baseClassName = 'uiButton uiButton--secondary uiButton--small';
    const secondaryClassName = 'uiButton uiButton--ghost uiButton--small';

    if (loggedIn) {
        return (
            <div className="flex flex-wrap items-center justify-end gap-1">
                {showProfileWhenLoggedIn && (
                    <Link href="/profile" className={secondaryClassName} aria-label="내 정보">
                        내 정보
                    </Link>
                )}
                <button
                    type="button"
                    onClick={handleSignOut}
                    disabled={loading}
                    className={baseClassName}
                    aria-label="로그아웃"
                >
                    {loading ? '처리 중...' : signOutError ? '로그아웃 재시도' : '로그아웃'}
                </button>
                {signOutError && <span role="status" className="sr-only">로그아웃하지 못했어요. 연결을 확인하고 다시 시도해 주세요.</span>}
            </div>
        );
    }

    return (
        <div className="flex flex-wrap items-center justify-end gap-1">
            {showSignUpWhenLoggedOut && (
                <Link href="/auth?mode=signup" className={secondaryClassName} aria-label="회원가입">
                    회원가입
                </Link>
            )}
            <Link href="/auth?mode=login" className={baseClassName} aria-label="로그인">
                로그인
            </Link>
        </div>
    );
}
