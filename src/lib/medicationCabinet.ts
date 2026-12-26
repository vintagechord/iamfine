export type DoseSlot = 'breakfast' | 'lunch' | 'dinner' | 'bedtime';
export type DoseFrequency = 'daily' | 'weekly' | 'as_needed';
export type MealRelation = 'after' | 'before';
type MealTiming = 'breakfast' | 'lunch' | 'dinner';

export type CabinetMedication = {
    id: string;
    name: string;
    /** What the medicine is for, in the person's own words. */
    purpose: string;
    frequency: DoseFrequency;
    /** 0 (Sunday) to 6 (Saturday); only used for weekly medicine. */
    weekday: number;
    /** scheduleId keeps earlier "taken" records attached to the same dose. */
    doses: Array<{ slot: DoseSlot; scheduleId: string }>;
    meal: MealRelation;
    amount: number;
    unit: string;
    /** Count at the start of countedOn, before that day's doses. */
    stock: { count: number; countedOn: string } | null;
};

/** The shape every meal screen already reads. Optional fields refine the label. */
export type MedicationScheduleEntry = {
    id: string;
    name: string;
    category: string;
    timing: MealTiming;
    timingLabel?: string;
    weekday?: number;
};

export type MedicationSupply = {
    remaining: number;
    daysLeft: number;
    /** Last day fully covered by the remaining count; null when already short today. */
    lastDay: string | null;
    status: 'empty' | 'low' | 'ok';
};

export const DOSE_SLOTS: ReadonlyArray<{ value: DoseSlot; label: string }> = [
    { value: 'breakfast', label: '아침' },
    { value: 'lunch', label: '점심' },
    { value: 'dinner', label: '저녁' },
    { value: 'bedtime', label: '자기 전' },
];
export const MEDICATION_PURPOSES = ['뼈', '콜레스테롤', '혈압', '혈당', '항암', '호르몬', '위장', '통증', '영양제'] as const;
export const MEDICATION_UNITS = ['알', '포'] as const;
export const WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'] as const;
export const DEFAULT_PURPOSE = '미분류';
export const LOW_SUPPLY_DAYS = 7;

const MAX_COUNT = 9999;
const DAY_MS = 86400000;

function dayNumber(dateKey: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
    const timestamp = Date.parse(`${dateKey}T00:00:00Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === dateKey ? timestamp / DAY_MS : null;
}

function dateKeyOf(day: number) {
    return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** 1970-01-01 was a Thursday. */
function weekdayOf(day: number) {
    return (((day + 4) % 7) + 7) % 7;
}

function readText(value: unknown, fallback = '') {
    return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function clampCount(value: number) {
    return Math.min(MAX_COUNT, Math.max(0, Math.round(value * 100) / 100));
}

function parseMedication(raw: unknown, index: number): CabinetMedication | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const item = raw as Record<string, unknown>;
    const name = readText(item.name);
    if (!name) return null;
    const id = readText(item.id, `medicine-${index}-${name}`);
    const seenSlots = new Set<DoseSlot>();
    const doses = (Array.isArray(item.doses) ? item.doses : []).flatMap((entry) => {
        const dose = entry as { slot?: unknown; scheduleId?: unknown } | null;
        const slot = DOSE_SLOTS.find((option) => option.value === dose?.slot)?.value;
        if (!slot || seenSlots.has(slot)) return [];
        seenSlots.add(slot);
        return [{ slot, scheduleId: readText(dose?.scheduleId, `${id}:${slot}`) }];
    });
    const stock = item.stock as { count?: unknown; countedOn?: unknown } | null | undefined;
    const hasStock = typeof stock?.count === 'number' && Number.isFinite(stock.count)
        && typeof stock.countedOn === 'string' && dayNumber(stock.countedOn) !== null;
    return {
        id,
        name,
        purpose: readText(item.purpose, DEFAULT_PURPOSE),
        frequency: item.frequency === 'weekly' || item.frequency === 'as_needed' ? item.frequency : 'daily',
        weekday: Number.isInteger(item.weekday) && (item.weekday as number) >= 0 && (item.weekday as number) <= 6 ? item.weekday as number : 1,
        doses,
        meal: item.meal === 'before' ? 'before' : 'after',
        amount: typeof item.amount === 'number' && Number.isFinite(item.amount) && item.amount > 0 ? clampCount(item.amount) || 1 : 1,
        unit: readText(item.unit, '알'),
        stock: hasStock ? { count: clampCount(stock!.count as number), countedOn: stock!.countedOn as string } : null,
    };
}

function readScope(metadata: unknown): Record<string, unknown> {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
    const scoped = (metadata as Record<string, unknown>).iamfine;
    return scoped && typeof scoped === 'object' && !Array.isArray(scoped) ? scoped as Record<string, unknown> : {};
}

/** A saved list, even an empty one, is authoritative over any older device copy. */
export function hasMedicationCabinet(metadata: unknown) {
    return Array.isArray(readScope(metadata).medicationCabinet);
}

/** Group the earlier one-row-per-time list into one entry per medicine. */
export function cabinetFromSchedules(schedules: unknown, names: unknown): CabinetMedication[] {
    const cabinet: CabinetMedication[] = [];
    (Array.isArray(schedules) ? schedules : []).forEach((raw, index) => {
        if (!raw || typeof raw !== 'object') return;
        const entry = raw as Record<string, unknown>;
        const name = readText(entry.name);
        const slot = DOSE_SLOTS.find((option) => option.value === entry.timing)?.value;
        if (!name || !slot) return;
        const purpose = readText(entry.category, DEFAULT_PURPOSE);
        const scheduleId = readText(entry.id, `med-${name}-${slot}`);
        const existing = cabinet.find((item) => item.name.toLowerCase() === name.toLowerCase() && item.purpose === purpose);
        if (existing) {
            if (!existing.doses.some((dose) => dose.slot === slot)) existing.doses.push({ slot, scheduleId });
            return;
        }
        cabinet.push({
            id: `medicine-${index}-${scheduleId}`, name, purpose, frequency: 'daily', weekday: 1,
            doses: [{ slot, scheduleId }], meal: 'after', amount: 1, unit: '알', stock: null,
        });
    });
    (Array.isArray(names) ? names : []).forEach((raw, index) => {
        const name = readText(raw);
        if (!name || cabinet.some((item) => item.name.toLowerCase() === name.toLowerCase())) return;
        cabinet.push({
            id: `medicine-name-${index}-${name}`, name, purpose: DEFAULT_PURPOSE, frequency: 'daily', weekday: 1,
            doses: [{ slot: 'breakfast', scheduleId: `legacy-med-${index}` }], meal: 'after', amount: 1, unit: '알', stock: null,
        });
    });
    return cabinet;
}

export function readMedicationCabinet(metadata: unknown, deviceStore?: { medicationSchedules?: unknown; medications?: unknown } | null) {
    const scoped = readScope(metadata);
    if (Array.isArray(scoped.medicationCabinet)) {
        const seen = new Set<string>();
        return scoped.medicationCabinet.flatMap((raw, index) => {
            const item = parseMedication(raw, index);
            if (!item || seen.has(item.id)) return [];
            seen.add(item.id);
            return [item];
        });
    }
    const saved = cabinetFromSchedules(scoped.medicationSchedules, scoped.medications);
    return saved.length > 0 ? saved : cabinetFromSchedules(deviceStore?.medicationSchedules, deviceStore?.medications);
}

/** Before the meal, after it, then bedtime. Labels come from describeDoseTime. */
export function doseOrder(timingLabel?: string) {
    if (timingLabel === '자기 전') return 2;
    return timingLabel?.endsWith('식전') ? 0 : 1;
}

export function describeDoseTime(slot: DoseSlot, meal: MealRelation) {
    if (slot === 'bedtime') return '자기 전';
    const label = DOSE_SLOTS.find((option) => option.value === slot)!.label;
    return `${label} ${meal === 'before' ? '식전' : '식후'}`;
}

/** How a saved schedule row reads, in the same words as the medicine screen. */
export function describeSchedule({ timing, timingLabel, weekday }: Pick<MedicationScheduleEntry, 'timing' | 'timingLabel' | 'weekday'>) {
    const time = timingLabel ?? DOSE_SLOTS.find((option) => option.value === timing)!.label;
    return weekday === undefined ? time : `${WEEKDAY_LABELS[weekday]}요일마다 ${time}`;
}

/** Values derived for the meal screens; as-needed medicine has no daily check. */
export function cabinetToSavedFields(cabinet: readonly CabinetMedication[]) {
    const medicationSchedules: MedicationScheduleEntry[] = cabinet
        .filter((item) => item.frequency !== 'as_needed')
        .flatMap((item) => item.doses.map(({ slot, scheduleId }) => ({
            id: scheduleId,
            name: item.name,
            category: item.purpose || DEFAULT_PURPOSE,
            timing: slot === 'bedtime' ? 'dinner' as const : slot,
            timingLabel: describeDoseTime(slot, item.meal),
            ...(item.frequency === 'weekly' ? { weekday: item.weekday } : {}),
        })));
    return {
        medicationCabinet: cabinet.map((item) => ({ ...item })),
        medicationSchedules,
        medications: Array.from(new Set(cabinet.map((item) => item.name))),
    };
}

/** Optional details kept when another screen re-reads a saved schedule row. */
export function readScheduleDetails(raw: unknown): Pick<MedicationScheduleEntry, 'timingLabel' | 'weekday'> {
    const entry = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
        ...(readText(entry.timingLabel) ? { timingLabel: readText(entry.timingLabel) } : {}),
        ...(Number.isInteger(entry.weekday) && (entry.weekday as number) >= 0 && (entry.weekday as number) <= 6
            ? { weekday: entry.weekday as number } : {}),
    };
}

export function isMedicationDueOn(schedule: { weekday?: number }, dateKey: string) {
    if (schedule.weekday === undefined) return true;
    const day = dayNumber(dateKey);
    return day !== null && weekdayOf(day) === schedule.weekday;
}

function amountPerDoseDay(item: CabinetMedication) {
    return item.amount * item.doses.length;
}

function doseDaysLeft(item: CabinetMedication, remaining: number) {
    return Math.floor(remaining / amountPerDoseDay(item) + 1e-9);
}

/** How many units a prescription of this many days contains. */
export function countForDays(item: CabinetMedication, days: number) {
    if (item.frequency === 'as_needed') return 0;
    return clampCount(amountPerDoseDay(item) * (item.frequency === 'weekly' ? Math.ceil(days / 7) : days));
}

/**
 * Estimated from the schedule, not from taken-checks: an unchecked box may be a
 * forgotten tap. The count includes the counting day itself, so an evening count
 * can run out one day later than shown, never earlier.
 */
export function medicationSupply(item: CabinetMedication, todayKey: string): MedicationSupply | null {
    const today = dayNumber(todayKey);
    const perDay = amountPerDoseDay(item);
    if (!item.stock || item.frequency === 'as_needed' || !(perDay > 0) || today === null) return null;
    const counted = dayNumber(item.stock.countedOn);
    if (counted === null) return null;
    const coveredDoseDays = Math.floor(item.stock.count / perDay + 1e-9);
    const elapsed = Math.max(0, today - counted);
    let firstMissing: number;
    let usedDoseDays: number;
    if (item.frequency === 'weekly') {
        const firstDose = counted + (((item.weekday - weekdayOf(counted)) % 7) + 7) % 7;
        firstMissing = firstDose + coveredDoseDays * 7;
        usedDoseDays = today > firstDose ? Math.ceil((today - firstDose) / 7) : 0;
    } else {
        firstMissing = counted + coveredDoseDays;
        usedDoseDays = elapsed;
    }
    const remaining = clampCount(item.stock.count - usedDoseDays * perDay);
    const daysLeft = Math.max(0, firstMissing - today);
    return {
        remaining,
        daysLeft,
        lastDay: daysLeft > 0 ? dateKeyOf(firstMissing - 1) : null,
        status: doseDaysLeft(item, remaining) === 0 ? 'empty' : daysLeft <= LOW_SUPPLY_DAYS ? 'low' : 'ok',
    };
}

/** Add newly received medicine to what should still be left today. */
export function refillMedication(item: CabinetMedication, addedCount: number, todayKey: string): CabinetMedication {
    const left = medicationSupply(item, todayKey)?.remaining ?? item.stock?.count ?? 0;
    return { ...item, stock: { count: clampCount(left + Math.max(0, addedCount)), countedOn: todayKey } };
}

/**
 * The very same medicine is not added again: its first saving can have arrived although it was told as failed.
 * Next to one that the list already showed (`listed`) it is a second one.
 */
export function addMedication(items: CabinetMedication[], added: CabinetMedication, listed: CabinetMedication[]) {
    const content = (item: CabinetMedication) => JSON.stringify([
        item.name, item.purpose, item.frequency, item.weekday, item.doses.map(({ slot }) => slot),
        item.meal, item.amount, item.unit, item.stock?.count, item.stock?.countedOn,
    ]);
    const isListed = ({ id }: CabinetMedication) => listed.some((item) => item.id === id);
    return items.some((item) => !isListed(item) && content(item) === content(added)) ? items : [...items, added];
}

/** Days without medicine before the visit; 0 when it lasts until the visit day. */
export function daysShortBefore(supply: MedicationSupply, visitDate: string, todayKey: string) {
    const visit = dayNumber(visitDate);
    const today = dayNumber(todayKey);
    if (visit === null || today === null || visit <= today) return 0;
    return Math.max(0, visit - today - supply.daysLeft);
}

/** Weekly medicine is told in weeks: "6일치" would sound like six pills when none are left. */
export function describeSupply(item: CabinetMedication, supply: MedicationSupply) {
    if (supply.status === 'empty') return '다 떨어졌어요';
    return item.frequency === 'weekly' ? `${doseDaysLeft(item, supply.remaining)}주치 남았어요` : `${supply.daysLeft}일치 남았어요`;
}

/** What is missing before the visit; empty when it lasts. Weekly medicine is only missed on its own weekday. */
export function describeShortage(item: CabinetMedication, supply: MedicationSupply, visitDate: string, todayKey: string) {
    const days = daysShortBefore(supply, visitDate, todayKey);
    if (item.frequency !== 'weekly') return days > 0 ? `${days}일치 모자라요` : '';
    const weeks = Array.from({ length: days }, (_, index) => dayNumber(visitDate)! - 1 - index)
        .filter((day) => weekdayOf(day) === item.weekday).length;
    return weeks > 0 ? `${weeks}주치 모자라요` : '';
}

export function lowSupplies(cabinet: readonly CabinetMedication[], todayKey: string) {
    return cabinet
        .map((item) => ({ item, supply: medicationSupply(item, todayKey) }))
        .filter((entry): entry is { item: CabinetMedication; supply: MedicationSupply } => Boolean(entry.supply && entry.supply.status !== 'ok'))
        .sort((a, b) => a.supply.daysLeft - b.supply.daysLeft);
}
