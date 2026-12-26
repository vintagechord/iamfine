import { mergeNewerLog } from './dietRecordContext.ts';
import { isMedicationTaken } from './medicationLog.ts';

type DeviceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type LogsByDate = Record<string, unknown>;

/**
 * before: what the account held when the edit began, so changes made on another device can be told apart.
 * sent: what was sent without an answer; the account may already hold it.
 */
export type PendingLog<T = unknown> = { log: T; before?: T; sent?: T; editedAt: string };

const PENDING_LOGS_PREFIX = 'diet-pending-v1';
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function asRecord(raw: unknown): Record<string, unknown> {
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

function isSameLog(left: unknown, right: unknown) {
    return JSON.stringify(left) === JSON.stringify(right);
}

/** Kept apart from the diet store, which other screens rewrite with server rows. */
export function getPendingLogsKey(userId: string) {
    return `${PENDING_LOGS_PREFIX}:${userId}`;
}

/** Records changed on this device that the account has not confirmed yet. */
export function readPendingLogs(storage: DeviceStorage, userId: string): Record<string, PendingLog> {
    try {
        return Object.fromEntries(Object.entries(asRecord(JSON.parse(storage.getItem(getPendingLogsKey(userId)) ?? '{}')))
            .filter((entry): entry is [string, PendingLog] => {
                const { log, editedAt } = asRecord(entry[1]);
                return DATE_KEY_PATTERN.test(entry[0]) && Boolean(log) && typeof log === 'object'
                    && typeof editedAt === 'string' && Number.isFinite(Date.parse(editedAt));
            }));
    } catch {
        return {};
    }
}

function writePendingLogs(storage: DeviceStorage, userId: string, pending: Record<string, PendingLog>) {
    try {
        const key = getPendingLogsKey(userId);
        if (Object.keys(pending).length === 0) storage.removeItem(key);
        else storage.setItem(key, JSON.stringify(pending));
        return true;
    } catch {
        return false;
    }
}

/** Keep unsaved records; settledDates are back to what the account already has. */
export function keepPendingLogs(
    storage: DeviceStorage, userId: string, unsaved: Record<string, Omit<PendingLog, 'editedAt'>>, settledDates: readonly string[], editedAt: string,
) {
    const pending = readPendingLogs(storage, userId);
    settledDates.forEach((dateKey) => { delete pending[dateKey]; });
    Object.entries(unsaved).forEach(([dateKey, item]) => {
        const kept = pending[dateKey];
        pending[dateKey] = { ...item, editedAt: kept && isSameLog(kept.log, item.log) ? kept.editedAt : editedAt };
    });
    return writePendingLogs(storage, userId, pending);
}

/** Drop only what was saved; an edit made during the request stays pending. */
export function clearPendingLogs(storage: DeviceStorage, userId: string, saved: LogsByDate) {
    const pending = readPendingLogs(storage, userId);
    Object.entries(saved).forEach(([dateKey, log]) => {
        if (pending[dateKey] && isSameLog(pending[dateKey].log, log)) delete pending[dateKey];
    });
    return writePendingLogs(storage, userId, pending);
}

/** Send every kept record; each stays on this device until the account confirms it. */
export async function sendPendingLogs(storage: DeviceStorage, userId: string, save: (pending: Record<string, PendingLog>) => Promise<boolean>) {
    const pending = readPendingLogs(storage, userId);
    if (Object.keys(pending).length > 0 && await save(pending)) {
        clearPendingLogs(storage, userId, Object.fromEntries(Object.entries(pending).map(([dateKey, { log }]) => [dateKey, log])));
    }
}

/** A later save from another device wins over an older unsent edit. */
export function isNewerThanServer(pending: Pick<PendingLog, 'editedAt'>, serverUpdatedAt: unknown) {
    const serverTime = typeof serverUpdatedAt === 'string' ? Date.parse(serverUpdatedAt) : Number.NaN;
    return !Number.isFinite(serverTime) || Date.parse(pending.editedAt) >= serverTime;
}

/** When the day was last changed. A record sent late must not look newer than a mark made elsewhere in between. */
export function lastChangedAt(editedAt: string, serverUpdatedAt: unknown) {
    return isNewerThanServer({ editedAt }, serverUpdatedAt) ? editedAt : serverUpdatedAt as string;
}

type DayRecord = Parameters<typeof mergeNewerLog>[1];

/** The day nobody else has changed yet: `before`, but each part the account holds just as it was sent did arrive from here. */
function findCommonLog<T extends DayRecord>({ before, sent }: PendingLog<T>, server: T): T | undefined {
    if (!sent) return before;
    const slots = Object.keys(server.meals) as (keyof DayRecord['meals'])[];
    const ids = [...new Set([before, sent, server].flatMap((log) => log?.medicationTakenIds ?? []))];
    return {
        ...server,
        meals: Object.fromEntries(slots.map((slot) => [slot, isSameLog(server.meals[slot], sent.meals[slot]) ? server.meals[slot] : before?.meals[slot] ?? []])),
        memo: server.memo === sent.memo ? server.memo : before?.memo ?? '',
        medicationTakenIds: ids.filter((id) => isMedicationTaken(isMedicationTaken(server, id) === isMedicationTaken(sent, id) ? server : before, id)),
    };
}

/** Another device saved the same day meanwhile: keep both. Where both changed the same meal, the later one stays. */
export function joinPendingLog<T extends DayRecord>(pending: PendingLog<T>, server: T, serverUpdatedAt: unknown): T {
    const before = findCommonLog(pending, server);
    return isNewerThanServer(pending, serverUpdatedAt)
        ? mergeNewerLog(before, pending.log, server)
        : mergeNewerLog(before, server, pending.log);
}
