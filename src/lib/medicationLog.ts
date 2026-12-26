/** Serialize full-day writes so an older automatic save cannot finish last. */
export function createSerialLogSaveQueue() {
    let pending: Promise<void> = Promise.resolve();
    return {
        enqueue<T>(task: () => Promise<T>): Promise<T> {
            const result = pending.then(task);
            pending = result.then(() => undefined, () => undefined);
            return result;
        },
    };
}

/** Changes that come in while a save is running go together with the next one, so waiting for them does not add up. */
export function collectChanges<Change, Result>(
    queue: ReturnType<typeof createSerialLogSaveQueue>, save: (owner: string, changes: Change[]) => Promise<Result>,
) {
    let waiting: { owner: string; changes: Change[]; result: Promise<Result> } | null = null;
    return (owner: string, change: Change): Promise<Result> => {
        if (waiting?.owner === owner) {
            waiting.changes.push(change);
            return waiting.result;
        }
        const changes = [change];
        const result = queue.enqueue(() => {
            if (waiting?.changes === changes) waiting = null;
            return save(owner, changes);
        });
        waiting = { owner, changes, result };
        return result;
    };
}

export function isEditableMedicationDate(dateKey: string, todayKey: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || dateKey > todayKey) return false;
    const parsed = new Date(`${dateKey}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateKey;
}

export function isMedicationTaken(log: { medicationTakenIds?: string[] } | null | undefined, medicationId: string) {
    return log?.medicationTakenIds?.includes(medicationId) ?? false;
}

/** Apply an explicit checkbox value; retries must not invert the saved value. */
export function withMedicationTaken<T extends { medicationTakenIds?: string[] }>(log: T, medicationId: string, taken: boolean): T {
    const ids = new Set(log.medicationTakenIds ?? []);
    if (taken) ids.add(medicationId);
    else ids.delete(medicationId);
    return { ...log, medicationTakenIds: [...ids] };
}
