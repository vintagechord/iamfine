'use client';

import { useState } from 'react';
import Sheet from '@/components/Sheet';
import TapField from '@/components/TapField';
import {
    countForDays,
    DEFAULT_PURPOSE,
    DOSE_SLOTS,
    MEDICATION_PURPOSES,
    MEDICATION_UNITS,
    medicationSupply,
    refillMedication,
    WEEKDAY_LABELS,
    type CabinetMedication,
    type DoseFrequency,
    type DoseSlot,
    type MealRelation,
} from '@/lib/medicationCabinet';
import { ignoreRepeatedTap } from '@/lib/repeatedTap';
import { dateLeafParts } from '@/lib/visitSchedules';
import styles from '@/app/medicine/medicine.module.css';

const FREQUENCIES: Array<{ value: DoseFrequency; label: string }> = [
    { value: 'daily', label: '매일' },
    { value: 'weekly', label: '주 1번' },
    { value: 'as_needed', label: '아플 때만' },
];
const MEALS: Array<{ value: MealRelation; label: string }> = [
    { value: 'after', label: '식후' },
    { value: 'before', label: '식전' },
];
const AMOUNTS = ['0.5', '1', '2', '3'];
const SUPPLY_DAYS = [7, 14, 28, 30, 60, 90];

export function formatDay(dateKey: string) {
    const { month, day } = dateLeafParts(dateKey);
    return `${month} ${day}일`;
}

function readCount(value: string) {
    const count = Number(value);
    return value.trim() && Number.isFinite(count) && count >= 0 ? Math.min(9999, count) : null;
}

function untilText(item: CabinetMedication, todayKey: string) {
    const supply = medicationSupply(item, todayKey);
    if (!supply) return '';
    return supply.status !== 'empty' && supply.lastDay ? `${formatDay(supply.lastDay)}까지 드실 수 있어요` : '하루치가 안 돼요';
}

type SheetBaseProps = { todayKey: string; saving: boolean; error: string; onClose: () => void };

type MedicineSheetProps = SheetBaseProps & {
    initial: CabinetMedication | null;
    onSave: (item: CabinetMedication) => void;
    onDelete: () => void;
};

export function MedicineSheet({ initial, todayKey, saving, error, onSave, onDelete, onClose }: MedicineSheetProps) {
    const [id] = useState(() => initial?.id ?? `medicine-${crypto.randomUUID()}`);
    const [name, setName] = useState(initial?.name ?? '');
    const [purpose, setPurpose] = useState(initial && initial.purpose !== DEFAULT_PURPOSE ? initial.purpose : '');
    const [frequency, setFrequency] = useState<DoseFrequency>(initial?.frequency ?? 'daily');
    const [weekday, setWeekday] = useState(initial?.weekday ?? 1);
    const [slots, setSlots] = useState<DoseSlot[]>(() => initial?.doses.map((dose) => dose.slot) ?? []);
    const [meal, setMeal] = useState<MealRelation>(initial?.meal ?? 'after');
    const [amount, setAmount] = useState(String(initial?.amount ?? 1));
    const [unit, setUnit] = useState(initial?.unit ?? '알');
    const [count, setCount] = useState(() => {
        const left = initial && (medicationSupply(initial, todayKey)?.remaining ?? initial.stock?.count);
        return left === null || left === undefined ? '' : String(left);
    });
    const [confirmingDelete, setConfirmingDelete] = useState(false);

    const stockCount = readCount(count);
    const draft: CabinetMedication = {
        id,
        name: name.trim(),
        purpose: purpose.trim() || DEFAULT_PURPOSE,
        frequency,
        weekday,
        doses: DOSE_SLOTS.filter(({ value }) => slots.includes(value)).map(({ value }) => ({
            slot: value,
            scheduleId: initial?.doses.find((dose) => dose.slot === value)?.scheduleId ?? `${id}:${value}`,
        })),
        meal,
        amount: readCount(amount) || 1,
        unit,
        stock: stockCount === null ? null : { count: stockCount, countedOn: todayKey },
    };
    const needsTime = frequency !== 'as_needed' && draft.doses.length === 0;
    const supplyText = untilText(draft, todayKey);
    const footerText = !draft.name ? '약 이름을 적어 주세요' : needsTime ? '언제 드시는지 눌러 주세요' : supplyText || draft.name;

    return (
        <Sheet
            title={initial ? '약 바꾸기' : '약 넣기'}
            onClose={onClose}
            footer={
                <div className={styles.sheetFooter}>
                    {error && <p role="alert" className={styles.error}>{error}</p>}
                    <p className={styles.sheetSummary} aria-live="polite">{footerText}</p>
                    <button type="button" className="uiButton uiButton--primary" disabled={!draft.name || needsTime || saving} onClick={() => onSave(draft)}>
                        {saving ? '저장하는 중…' : '저장'}
                    </button>
                </div>
            }
        >
            <TapField legend="약 이름" options={[]} selected={[]} onTap={() => {}}>
                <input type="text" aria-label="약 이름" maxLength={60} enterKeyHint="done" autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} placeholder="약봉투에 적힌 이름" />
            </TapField>
            <TapField legend="무슨 약이에요?" columns={3} options={MEDICATION_PURPOSES.map((value) => ({ value, label: value }))} selected={MEDICATION_PURPOSES.filter((value) => value === purpose)} onTap={(value) => setPurpose(purpose === value ? '' : value)}>
                <input type="text" aria-label="약의 용도" maxLength={30} enterKeyHint="done" value={purpose} onChange={(event) => setPurpose(event.target.value)} placeholder="여기 없으면 적어 주세요" />
            </TapField>
            <TapField legend="얼마나 자주 드세요?" columns={3} options={FREQUENCIES} selected={[frequency]} onTap={setFrequency}>
                {frequency === 'weekly' && (
                    <div className={styles.weekdays} role="group" aria-label="드시는 요일">
                        {WEEKDAY_LABELS.map((label, value) => (
                            <button key={label} type="button" aria-label={`${label}요일`} aria-pressed={weekday === value} onClick={() => setWeekday(value)}>{label}</button>
                        ))}
                    </div>
                )}
            </TapField>
            {frequency !== 'as_needed' && (
                <TapField
                    legend="언제 드세요?" hint="여러 개 눌러도 돼요" columns={4} options={DOSE_SLOTS} selected={slots}
                    onTap={(value) => setSlots(slots.includes(value) ? slots.filter((slot) => slot !== value) : [...slots, value])}
                >
                    {slots.some((slot) => slot !== 'bedtime') && (
                        <div className={styles.pair} role="group" aria-label="식후 또는 식전">
                            {MEALS.map((option) => <button key={option.value} type="button" aria-pressed={meal === option.value} onClick={() => setMeal(option.value)}>{option.label}</button>)}
                        </div>
                    )}
                </TapField>
            )}
            <TapField legend="한 번에 얼마나 드세요?" columns={4} options={AMOUNTS.map((value) => ({ value, label: value === '0.5' ? `반 ${unit}` : `${value}${unit}` }))} selected={[amount]} onTap={setAmount}>
                <div className={styles.pair} role="group" aria-label="세는 단위">
                    {MEDICATION_UNITS.map((value) => <button key={value} type="button" aria-pressed={unit === value} onClick={() => setUnit(value)}>{value === '알' ? '알약(알)' : '봉지(포)'}</button>)}
                </div>
            </TapField>
            <TapField
                legend="지금 몇 개 남았어요?"
                columns={3}
                options={frequency === 'as_needed' || draft.doses.length === 0 ? [] : SUPPLY_DAYS.map((days) => ({ value: String(days), label: `${days}일치` }))}
                selected={SUPPLY_DAYS.filter((days) => stockCount !== null && countForDays(draft, days) === stockCount).map(String)}
                onTap={(value) => setCount(String(countForDays(draft, Number(value))))}
            >
                <label className={styles.countInput}>
                    <input type="number" inputMode="decimal" min={0} max={9999} step="any" aria-label={`남은 수량, ${unit}`} value={count} onChange={(event) => setCount(event.target.value)} placeholder="0" />
                    <span>{unit}</span>
                </label>
            </TapField>
            {initial && (
                <div className={styles.deleteArea}>
                    {confirmingDelete ? (
                        <>
                            <p>{initial.name}, 목록에서 지울까요?</p>
                            <button type="button" className="uiButton uiButton--danger" disabled={saving} onClick={onDelete}>지우기</button>
                            <button type="button" className="uiButton" disabled={saving} onClick={() => setConfirmingDelete(false)}>그대로 두기</button>
                        </>
                    ) : <button type="button" className="uiButton uiButton--ghost" disabled={saving} onClick={() => { ignoreRepeatedTap(); setConfirmingDelete(true); }}>이 약 지우기</button>}
                </div>
            )}
        </Sheet>
    );
}

export function RefillSheet({ item, todayKey, saving, error, onSave, onClose }: SheetBaseProps & { item: CabinetMedication; onSave: (addedCount: number) => void }) {
    const [count, setCount] = useState('');
    const added = readCount(count);
    const canUseDays = item.frequency !== 'as_needed' && item.doses.length > 0;
    return (
        <Sheet
            title={item.stock ? '약 받았어요' : '수량 넣기'}
            onClose={onClose}
            footer={
                <div className={styles.sheetFooter}>
                    {error && <p role="alert" className={styles.error}>{error}</p>}
                    <p className={styles.sheetSummary} aria-live="polite">
                        {added ? untilText(refillMedication(item, added, todayKey), todayKey) || `${added}${item.unit}` : '수량을 눌러 주세요'}
                    </p>
                    <button type="button" className="uiButton uiButton--primary" disabled={!added || saving} onClick={() => { if (added) onSave(added); }}>
                        {saving ? '저장하는 중…' : '저장'}
                    </button>
                </div>
            }
        >
            <p className={styles.refillName}>{item.name}</p>
            <TapField
                legend={item.stock ? '얼마나 받으셨어요?' : '지금 얼마나 있어요?'}
                columns={3}
                options={canUseDays ? SUPPLY_DAYS.map((days) => ({ value: String(days), label: `${days}일치` })) : []}
                selected={SUPPLY_DAYS.filter((days) => added !== null && canUseDays && countForDays(item, days) === added).map(String)}
                onTap={(value) => setCount(String(countForDays(item, Number(value))))}
            >
                <label className={styles.countInput}>
                    <input type="number" inputMode="decimal" min={0} max={9999} step="any" aria-label={`수량, ${item.unit}`} value={count} onChange={(event) => setCount(event.target.value)} placeholder="0" />
                    <span>{item.unit}</span>
                </label>
            </TapField>
        </Sheet>
    );
}
