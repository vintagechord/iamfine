/**
 * A memo the account has not confirmed yet, with the account's memo it was written from.
 * sent: each memo sent from here without an answer; the account may already hold one of them.
 */
export type UnsentMemo = { memo: string; before: string; sent?: string[] };

export function parseUnsentMemo(raw: string | null): UnsentMemo | null {
    try {
        const { memo, before, sent } = (JSON.parse(raw ?? 'null') ?? {}) as Partial<UnsentMemo>;
        if (typeof memo !== 'string' || typeof before !== 'string') return null;
        return Array.isArray(sent) && sent.every((text) => typeof text === 'string') ? { memo, before, sent } : { memo, before };
    } catch {
        return null;
    }
}

function toLines(memo: string) {
    return memo.split('\n').map((line) => line.trim()).filter(Boolean);
}

/** Whole words only: a line saying 파 is not inside 파프리카. */
function asWords(text: string) {
    return ` ${text.split(/[\s,]+/).filter(Boolean).join(' ')} `;
}

/** Another device may have saved since `before`: keep its lines, add the ones written here and drop the ones removed here. */
export function joinMemo(before: string, here: string, account: string, sent: string[] = []) {
    if ([before, here, ...sent].includes(account)) return here;
    const hereLines = toLines(here);
    // The account was one of these before the other device changed it.
    const known = [before, ...sent].map(toLines);
    const kept = toLines(account).filter((line) => hereLines.includes(line) || !known.some((lines) => lines.includes(line)));
    const keptWords = asWords(kept.join('\n'));
    return [...kept, ...hereLines.filter((line) => !known.every((lines) => lines.includes(line)) && !keptWords.includes(asWords(line)))].join('\n');
}

/** The memo is about to be sent, or was sent without an answer: the account may hold it by now. */
export function addSent({ memo, before, sent = [] }: UnsentMemo): UnsentMemo {
    return { memo, before, sent: [...new Set([...sent, memo])] };
}
