'use client';

import { useEffect, useState } from 'react';
import { koreaDateKey } from '@/lib/visitSchedules';

/** Today's date in Korea, kept current when the page stays open past midnight. */
export function useKoreaToday() {
    const [today, setToday] = useState(() => koreaDateKey());
    useEffect(() => {
        const refresh = () => setToday(koreaDateKey());
        const clock = setInterval(refresh, 60_000);
        window.addEventListener('focus', refresh);
        return () => {
            clearInterval(clock);
            window.removeEventListener('focus', refresh);
        };
    }, []);
    return today;
}
