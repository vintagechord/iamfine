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
        window.addEventListener('pageshow', refresh);
        // Phones pause timers in the background and may return without a focus event.
        document.addEventListener('visibilitychange', refresh);
        return () => {
            clearInterval(clock);
            window.removeEventListener('focus', refresh);
            window.removeEventListener('pageshow', refresh);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, []);
    return today;
}
