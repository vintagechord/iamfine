'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The message about a failed save. Once the list was read again it shows what the account really holds,
 * so the message goes with the old list, unless its sheet is still open and has to be saved.
 */
export function useSaveError(list: unknown, isSheetOpen: boolean) {
    const [failure, setFailure] = useState<{ text: string; list: unknown } | null>(null);
    const listRef = useRef(list);
    useEffect(() => { listRef.current = list; }, [list]);
    const setError = useCallback((text: string) => setFailure(text ? { text, list: listRef.current } : null), []);
    return [failure && (isSheetOpen || failure.list === list) ? failure.text : '', setError] as const;
}
