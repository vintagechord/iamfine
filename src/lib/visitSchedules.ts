export type VisitKind = 'clinic' | 'test' | 'treatment' | 'pharmacy' | 'other';

export const VISIT_KINDS: ReadonlyArray<{ value: VisitKind; label: string }> = [
    { value: 'clinic', label: '진료' },
    { value: 'test', label: '검사' },
    { value: 'treatment', label: '치료·주사' },
    { value: 'pharmacy', label: '약 받기' },
    { value: 'other', label: '기타' },
];

export const PREPARATION_OPTIONS = ['금식', '검사 결과지', '먹는 약 목록', '신분증', '보호자와 함께'] as const;

export type VisitScheduleItem = {
    id: string;
    /** Absent on appointments saved before kinds existed. */
    kind?: VisitKind;
    visitDate: string;
    visitTime: string;
    hospitalName: string;
    treatmentNote: string;
    preparationNote: string;
    createdAt: string;
};

const VISIT_SCHEDULE_PREFIX = 'visit-schedule-v1';
const USER_METADATA_NAMESPACE = 'iamfine';

export function getVisitScheduleKey(userId: string | null) {
    return `${VISIT_SCHEDULE_PREFIX}:${userId ?? 'guest'}`;
}

export function normalizeVisitScheduleList(items: VisitScheduleItem[]) {
    return [...items]
        .map((item) => ({
            ...item,
            hospitalName: item.hospitalName?.trim() ?? '',
        }))
        .sort((a, b) => {
            const aKey = `${a.visitDate} ${a.visitTime}`;
            const bKey = `${b.visitDate} ${b.visitTime}`;
            return aKey.localeCompare(bKey);
        });
}

function visitScheduleTimestamp(raw: string) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
}

export function mergeVisitScheduleLists(...lists: VisitScheduleItem[][]) {
    const byId = new Map<string, VisitScheduleItem>();

    lists.forEach((list) => {
        list.forEach((item) => {
            const current = byId.get(item.id);
            if (!current) {
                byId.set(item.id, item);
                return;
            }

            if (visitScheduleTimestamp(item.createdAt) >= visitScheduleTimestamp(current.createdAt)) {
                byId.set(item.id, item);
            }
        });
    });

    return normalizeVisitScheduleList(Array.from(byId.values()));
}

/**
 * Those the account does not have yet. The same words mean the same appointment, written before signing in or
 * entered again after a lost answer. Next to one that the list already showed (`listed`) it is a second one.
 */
export function findMissingVisits(current: VisitScheduleItem[], wanted: VisitScheduleItem[], listed: VisitScheduleItem[] = []) {
    const content = (item: VisitScheduleItem) => JSON.stringify([item.visitDate, item.visitTime, item.hospitalName, item.treatmentNote, item.preparationNote]);
    const unlisted = current.filter(({ id }) => !listed.some((item) => item.id === id));
    return wanted.filter((item) => !current.some(({ id }) => id === item.id) && !unlisted.some((saved) =>
        content(saved) === content(item) && (!saved.kind || !item.kind || saved.kind === item.kind)));
}

export function areVisitScheduleListsSame(left: VisitScheduleItem[], right: VisitScheduleItem[]) {
    if (left.length !== right.length) {
        return false;
    }

    return left.every((item, index) => {
        const compare = right[index];
        return (
            item.id === compare.id &&
            item.kind === compare.kind &&
            item.visitDate === compare.visitDate &&
            item.visitTime === compare.visitTime &&
            item.hospitalName === compare.hospitalName &&
            item.treatmentNote === compare.treatmentNote &&
            item.preparationNote === compare.preparationNote &&
            item.createdAt === compare.createdAt
        );
    });
}

export function parseVisitScheduleListFromUnknown(raw: unknown) {
    if (!Array.isArray(raw)) {
        return [] as VisitScheduleItem[];
    }

    const readString = (record: Record<string, unknown>, keys: string[]) => {
        for (const key of keys) {
            const value = record[key];
            if (typeof value === 'string') {
                const trimmed = value.trim();
                if (trimmed) {
                    return trimmed;
                }
            }
        }
        return '';
    };

    const parsed = raw
        .map((item, index) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                return null;
            }

            const candidate = item as Record<string, unknown>;
            const visitDate = readString(candidate, ['visitDate', 'date', 'appointmentDate']);
            if (!visitDate) {
                return null;
            }

            const visitTime = readString(candidate, ['visitTime', 'time', 'appointmentTime']);
            const treatmentNote = readString(candidate, ['treatmentNote', 'treatment', 'note']);
            if (!treatmentNote) {
                return null;
            }

            const hospitalName = readString(candidate, ['hospitalName', 'hospital']);
            const preparationNote = readString(candidate, ['preparationNote', 'preparation']);
            const createdAtRaw = readString(candidate, ['createdAt', 'updatedAt', 'timestamp']);
            const createdAt =
                createdAtRaw && Number.isFinite(Date.parse(createdAtRaw))
                    ? createdAtRaw
                    : `${visitDate}T${visitTime || '00:00'}:00`;
            const idRaw = readString(candidate, ['id', 'visitId']);
            const fallbackIdBase = `${visitDate}-${visitTime || 'na'}-${treatmentNote}`
                .toLowerCase()
                .replace(/[^a-z0-9-]/g, '-');
            const id = idRaw || `visit-legacy-${index}-${fallbackIdBase}`;

            const kind = VISIT_KINDS.find((option) => option.value === candidate.kind)?.value;

            return {
                id,
                ...(kind ? { kind } : {}),
                visitDate,
                visitTime,
                hospitalName,
                treatmentNote,
                preparationNote,
                createdAt,
            } satisfies VisitScheduleItem;
        })
        .filter((item): item is VisitScheduleItem => item !== null);

    return normalizeVisitScheduleList(parsed);
}

/** Null means no usable device cache; an empty array is a saved deletion. */
export function parseVisitScheduleCache(raw: string | null): VisitScheduleItem[] | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? parseVisitScheduleListFromUnknown(parsed) : null;
    } catch {
        return null;
    }
}

export function parseVisitScheduleList(raw: string | null) {
    return parseVisitScheduleCache(raw) ?? [];
}

export function readIamfineVisitSchedules(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return [] as VisitScheduleItem[];
    }

    const root = raw as Record<string, unknown>;
    const namespaced = root[USER_METADATA_NAMESPACE];
    if (!namespaced || typeof namespaced !== 'object' || Array.isArray(namespaced)) {
        return [] as VisitScheduleItem[];
    }

    const scoped = namespaced as Record<string, unknown>;
    return parseVisitScheduleListFromUnknown(scoped.visitSchedules);
}

export function hasSavedVisitSchedules(raw: unknown): boolean {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const scoped = (raw as Record<string, unknown>).iamfine;
    return Boolean(scoped && typeof scoped === 'object' && !Array.isArray(scoped)
        && Array.isArray((scoped as Record<string, unknown>).visitSchedules));
}

/** An older account copy without a list, and nothing kept on this device: that is not the same as having no appointments. */
export function areVisitsUnknown(metadata: unknown, local: VisitScheduleItem[] | null, metadataSource: 'server' | 'session') {
    return metadataSource === 'session' && local === null && !hasSavedVisitSchedules(metadata);
}

/** Fresh account data wins; offline session metadata must not overwrite a confirmed device cache. */
export function resolveVisitSchedules(
    metadata: unknown,
    local: VisitScheduleItem[] | null,
    metadataSource: 'server' | 'session' = 'server'
): VisitScheduleItem[] {
    if (metadataSource === 'session' && local !== null) return normalizeVisitScheduleList(local);
    return hasSavedVisitSchedules(metadata) ? readIamfineVisitSchedules(metadata) : normalizeVisitScheduleList(local ?? []);
}

export function formatVisitScheduleDate(rawDate: string) {
    if (!rawDate) {
        return '날짜 미정';
    }

    const [year, month, day] = rawDate.split('-').map(Number);
    if (!year || !month || !day) {
        return rawDate;
    }

    const date = new Date(year, month - 1, day);
    const weekday = ['일', '월', '화', '수', '목', '금', '토'][date.getDay()];
    return `${month}/${day}(${weekday})`;
}

export function formatVisitScheduleTime(rawTime: string) {
    if (!rawTime) {
        return '시간 미정';
    }

    const [hour, minute] = rawTime.split(':').map(Number);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
        return rawTime;
    }

    const period = hour >= 12 ? '오후' : '오전';
    const normalizedHour = hour % 12 === 0 ? 12 : hour % 12;
    return `${period} ${normalizedHour}:${String(minute).padStart(2, '0')}`;
}

function visitDayTimestamp(dateKey: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
    const timestamp = Date.parse(`${dateKey}T00:00:00Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === dateKey ? timestamp : null;
}

export function koreaDateKey(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${value('year')}-${value('month')}-${value('day')}`;
}

export function formatVisitScheduleDday(rawDate: string, now = new Date()) {
    const target = visitDayTimestamp(rawDate);
    const today = visitDayTimestamp(koreaDateKey(now));
    if (target === null || today === null) return '';
    const days = Math.round((target - today) / 86400000);
    return days > 0 ? `D-${days}` : days === 0 ? '오늘' : `D+${Math.abs(days)}`;
}

/** Hospital appointments are shown in Korean time, including undated-time visits for the whole day. */
export function getUpcomingVisit(items: readonly VisitScheduleItem[], now = new Date()): VisitScheduleItem | null {
    const candidates = items.flatMap((item) => {
        if (visitDayTimestamp(item.visitDate) === null) return [];
        if (item.visitTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(item.visitTime)) return [];
        const time = item.visitTime ? `${item.visitTime}:00` : '23:59:59';
        const timestamp = Date.parse(`${item.visitDate}T${time}+09:00`);
        return timestamp >= now.getTime() ? [{ item, timestamp }] : [];
    });
    candidates.sort((a, b) => a.timestamp - b.timestamp || a.item.id.localeCompare(b.item.id));
    return candidates[0]?.item ?? null;
}

/** Older appointments only have a free-text note, so read the kind from it. */
export function getVisitKind(item: Pick<VisitScheduleItem, 'kind' | 'treatmentNote'>): VisitKind {
    if (item.kind) return item.kind;
    if (/검사|촬영|채혈|초음파|내시경|엑스레이|CT|MRI|PET/i.test(item.treatmentNote)) return 'test';
    if (/항암|주사|방사선|수술|치료/.test(item.treatmentNote)) return 'treatment';
    if (/약국|약\s*(?:받|타)|처방/.test(item.treatmentNote)) return 'pharmacy';
    return 'clinic';
}

export function getVisitTitle(item: Pick<VisitScheduleItem, 'kind' | 'treatmentNote'>) {
    return item.treatmentNote || VISIT_KINDS.find((option) => option.value === getVisitKind(item))!.label;
}

/** An appointment stays upcoming for the whole visit day, even after its hour. */
export function splitVisits(items: readonly VisitScheduleItem[], todayKey: string) {
    const sorted = normalizeVisitScheduleList([...items]);
    return {
        upcoming: sorted.filter((item) => item.visitDate >= todayKey),
        past: sorted.filter((item) => item.visitDate < todayKey).reverse(),
    };
}

export function formatVisitCountdown(rawDate: string, now = new Date()) {
    const target = visitDayTimestamp(rawDate);
    const today = visitDayTimestamp(koreaDateKey(now));
    if (target === null || today === null) return '';
    const days = Math.round((target - today) / 86400000);
    if (days === 0) return '오늘이에요';
    if (days === 1) return '내일이에요';
    return days > 0 ? `${days}일 남았어요` : `${Math.abs(days)}일 지났어요`;
}

/** Quick date choices; a month later on the 31st stays inside the shorter month. */
export function shiftDateKey(dateKey: string, shift: { days?: number; months?: number }) {
    const timestamp = visitDayTimestamp(dateKey);
    if (timestamp === null) return dateKey;
    const date = new Date(timestamp);
    if (shift.months) {
        const day = date.getUTCDate();
        date.setUTCDate(1);
        date.setUTCMonth(date.getUTCMonth() + shift.months);
        const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
        date.setUTCDate(Math.min(day, lastDay));
    }
    date.setUTCDate(date.getUTCDate() + (shift.days ?? 0));
    return date.toISOString().slice(0, 10);
}

/** Weeks start on Sunday; null cells belong to the neighbouring months. */
export function buildMonthGrid(monthKey: string): Array<string | null> {
    const first = visitDayTimestamp(`${monthKey}-01`);
    if (first === null) return [];
    const date = new Date(first);
    const count = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const cells: Array<string | null> = Array.from({ length: date.getUTCDay() }, () => null);
    for (let day = 1; day <= count; day += 1) cells.push(`${monthKey}-${String(day).padStart(2, '0')}`);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
}

export function dateLeafParts(rawDate: string) {
    const timestamp = visitDayTimestamp(rawDate);
    if (timestamp === null) return { month: '', day: rawDate, weekday: '' };
    const date = new Date(timestamp);
    return {
        month: `${date.getUTCMonth() + 1}월`,
        day: String(date.getUTCDate()),
        weekday: `${['일', '월', '화', '수', '목', '금', '토'][date.getUTCDay()]}요일`,
    };
}

export function hasPreparation(text: string, option: string) {
    return text.split(',').some((part) => part.trim() === option);
}

/** Tapped options and typed words share one saved, comma-separated note. */
export function togglePreparation(text: string, option: string) {
    const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
    return (parts.includes(option) ? parts.filter((part) => part !== option) : [...parts, option]).join(', ');
}
