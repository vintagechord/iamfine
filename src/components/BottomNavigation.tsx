'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { CalendarDays, Ellipsis, NotebookPen, Pill, Utensils } from 'lucide-react';
import { ignoreRepeatedTap } from '@/lib/repeatedTap';

const ITEMS = [
    { href: '/diet', label: '식단', icon: Utensils, key: 'diet' },
    { href: '/diet?view=record', label: '기록', icon: NotebookPen, key: 'record' },
    { href: '/schedule', label: '진료', icon: CalendarDays, key: 'schedule' },
    { href: '/medicine', label: '약', icon: Pill, key: 'medicine' },
    { href: '/more', label: '더보기', icon: Ellipsis, key: 'more' },
];

function activeKey(pathname: string, view: string | null) {
    if ((pathname === '/diet' && view === 'record') || pathname.startsWith('/diet/')) return 'record';
    if (pathname === '/' || pathname === '/diet') return 'diet';
    if (pathname === '/schedule' || pathname === '/medicine') return pathname.slice(1);
    return pathname === '/auth' ? '' : 'more';
}

export default function BottomNavigation({ placement = 'mobile' }: { placement?: 'mobile' | 'desktop' }) {
    const pathname = usePathname();
    const view = useSearchParams().get('view');
    const active = activeKey(pathname, view);

    // The second tap on a link must not press a button on the page it just opened.
    useEffect(() => ignoreRepeatedTap(), [pathname, view]);

    return (
        <nav className={placement === 'desktop' ? 'desktopNavigation' : 'bottomNavigation'} aria-label="주요 메뉴">
            {ITEMS.map(({ href, label, icon: Icon, key }) => (
                <Link key={key} href={href} aria-current={active === key ? 'page' : undefined}>
                    <Icon size={placement === 'desktop' ? 18 : 25} strokeWidth={active === key ? 2.1 : 1.7} aria-hidden="true" />
                    <span>{label}</span>
                </Link>
            ))}
        </nav>
    );
}
