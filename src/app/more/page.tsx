'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight, MapPinned, ShoppingCart, Stethoscope, UserRound } from 'lucide-react';
import { useEffect } from 'react';
import AuthActionButton from '@/components/AuthActionButton';
import ThemeToggle from '@/components/ThemeToggle';

const LINKS = [
    { href: '/profile', label: '내 정보', detail: '건강 상태, 피할 재료', Icon: UserRound },
    { href: '/shopping', label: '장보기', detail: '식단에 필요한 재료', Icon: ShoppingCart },
    { href: '/restaurants', label: '건강식당', detail: '가까운 식당 찾기', Icon: MapPinned },
    { href: '/treatment', label: '치료 단계', detail: '항암, 수술, 방사선', Icon: Stethoscope },
];

export default function MorePage() {
    const router = useRouter();

    useEffect(() => {
        // Appointments used to live here; keep saved links working.
        if (window.location.hash === '#visit-schedules') router.replace('/schedule');
    }, [router]);

    return (
        <div className="mx-auto max-w-2xl space-y-6">
            <header className="uiPageHeader"><h1>더보기</h1></header>

            <nav aria-label="추가 기능" className="uiCard overflow-hidden">
                {LINKS.map(({ href, label, detail, Icon }, index) => (
                    <Link
                        key={href}
                        href={href}
                        className={`flex min-h-[84px] items-center gap-4 px-5 py-4 transition hover:bg-[var(--ui-surface-muted)] ${index ? 'border-t border-[var(--ui-border)]' : ''}`}
                    >
                        <Icon className="h-7 w-7 shrink-0 text-[var(--ui-accent)]" strokeWidth={1.7} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                            <span className="block text-lg font-bold leading-snug">{label}</span>
                            <span className="block text-base leading-snug text-[var(--ui-muted)]">{detail}</span>
                        </span>
                        <ChevronRight className="h-5 w-5 shrink-0 text-[var(--ui-muted)]" aria-hidden="true" />
                    </Link>
                ))}
            </nav>

            <section aria-label="화면과 계정" className="uiCard moreSettings overflow-hidden">
                <div className="flex min-h-[72px] flex-wrap items-center justify-between gap-3 px-5 py-4">
                    <span className="text-lg font-semibold">화면 모드</span>
                    <ThemeToggle />
                </div>
                <div className="flex min-h-[72px] flex-wrap items-center justify-between gap-3 border-t border-[var(--ui-border)] px-5 py-4">
                    <span className="text-lg font-semibold">계정</span>
                    <AuthActionButton showSignUpWhenLoggedOut />
                </div>
            </section>
        </div>
    );
}
