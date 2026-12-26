function isSame(left: unknown, right: unknown) {
    return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

/**
 * The fields to save from a form: another device may have changed the rest since it was opened.
 * A field that was sent once is always sent again. Its answer can get lost after the account has it,
 * and then putting the old value back is a change too.
 */
export function changedFields<T extends object>(entered: T, shown: { [Key in keyof T]?: unknown }, sentBefore = new Set<string>()): Partial<T> {
    const changed = Object.entries(entered).filter(([key, value]) => sentBefore.has(key) || !isSame(value, shown[key as keyof T]));
    changed.forEach(([key]) => sentBefore.add(key));
    return Object.fromEntries(changed) as Partial<T>;
}

/** What was sent for the entries of a list, and how the account had each of them before. */
export type SentChanges<T> = Map<string, { before: T; changes: Array<Partial<T>> }>;

/** What the list says about an entry. Once it shows what did arrive, it says something else. */
const entryKey = (listed: object) => JSON.stringify(Object.entries(listed).sort());

/**
 * Change the account's copy of an entry as if nothing told as failed had arrived: an answer can get lost
 * after the account has the change. `sent` keeps that until `forgetChanges`.
 */
export function applyChange<T extends object>(listed: T, current: T, change: (before: T) => Partial<T>, sent: SentChanges<T>): T {
    const entry = entryKey(listed);
    const last = sent.get(entry);
    const before = Object.fromEntries(Object.entries(current).map(([key, value]) => [
        key, last?.changes.some((made) => key in made && isSame(made[key as keyof T], value)) ? last.before[key as keyof T] : value,
    ])) as T;
    const changes = change(before);
    sent.set(entry, { before, changes: [...(last?.changes ?? []), changes] });
    return { ...before, ...changes };
}

/** After a save that was not told as failed: what it changed is there to stay. */
export function forgetChanges<T extends object>(listed: T, sent: SentChanges<T>) {
    sent.delete(entryKey(listed));
}
