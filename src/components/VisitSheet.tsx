'use client';

import { Ellipsis, Microscope, Pill, Stethoscope, Syringe } from 'lucide-react';
import { useState } from 'react';
import Sheet from '@/components/Sheet';
import TapField from '@/components/TapField';
import { ignoreRepeatedTap } from '@/lib/repeatedTap';
import {
    dateLeafParts,
    formatVisitScheduleTime,
    getVisitKind,
    hasPreparation,
    PREPARATION_OPTIONS,
    shiftDateKey,
    togglePreparation,
    VISIT_KINDS,
    type VisitKind,
    type VisitScheduleItem,
} from '@/lib/visitSchedules';
import styles from '@/app/schedule/schedule.module.css';

export type VisitDraft = Pick<VisitScheduleItem, 'id' | 'visitDate' | 'visitTime' | 'hospitalName' | 'treatmentNote' | 'preparationNote'> & { kind: VisitKind };

const KIND_ICONS: Record<VisitKind, typeof Stethoscope> = {
    clinic: Stethoscope, test: Microscope, treatment: Syringe, pharmacy: Pill, other: Ellipsis,
};
const TIME_OPTIONS = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00'].map((value) => ({
    value, label: formatVisitScheduleTime(value).replace(':00', '시'),
}));

export function VisitKindIcon({ kind, size = 20 }: { kind: VisitKind; size?: number }) {
    const Icon = KIND_ICONS[kind];
    return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}

type VisitSheetProps = {
    /** Existing appointment to change, or starting values for a new one. */
    initial: Partial<VisitScheduleItem>;
    editing: boolean;
    todayKey: string;
    hospitals: string[];
    saving: boolean;
    error: string;
    onSave: (draft: VisitDraft) => void;
    onDelete: () => void;
    onClose: () => void;
};

export default function VisitSheet({ initial, editing, todayKey, hospitals, saving, error, onSave, onDelete, onClose }: VisitSheetProps) {
    // One id per opened sheet, so pressing 저장 again after a lost reply cannot add a second appointment.
    const [id] = useState(() => initial.id ?? `visit-${crypto.randomUUID()}`);
    const [kind, setKind] = useState<VisitKind>(() => getVisitKind({ kind: initial.kind, treatmentNote: initial.treatmentNote ?? '' }));
    const [note, setNote] = useState(() => VISIT_KINDS.some(({ label }) => label === initial.treatmentNote) ? '' : initial.treatmentNote ?? '');
    const [date, setDate] = useState(initial.visitDate ?? '');
    const [time, setTime] = useState(initial.visitTime ?? '');
    const [hospital, setHospital] = useState(initial.hospitalName ?? '');
    const [preparation, setPreparation] = useState(initial.preparationNote ?? '');
    const [confirmingDelete, setConfirmingDelete] = useState(false);

    const quickDates = [
        { value: shiftDateKey(todayKey, { days: 1 }), label: '내일' },
        { value: shiftDateKey(todayKey, { days: 7 }), label: '1주 뒤' },
        { value: shiftDateKey(todayKey, { days: 14 }), label: '2주 뒤' },
        { value: shiftDateKey(todayKey, { months: 1 }), label: '1달 뒤' },
        { value: shiftDateKey(todayKey, { months: 3 }), label: '3달 뒤' },
        { value: shiftDateKey(todayKey, { months: 6 }), label: '6달 뒤' },
    ];
    const leaf = date ? dateLeafParts(date) : null;
    const kindLabel = VISIT_KINDS.find((option) => option.value === kind)!.label;

    const save = () => {
        if (!date || saving) return;
        onSave({
            id, kind, visitDate: date, visitTime: time, hospitalName: hospital.trim(),
            treatmentNote: note.trim() || kindLabel, preparationNote: preparation.trim(),
        });
    };

    return (
        <Sheet
            title={editing ? '일정 바꾸기' : '일정 넣기'}
            onClose={onClose}
            footer={
                <div className={styles.sheetFooter}>
                    {error && <p role="alert" className={styles.error}>{error}</p>}
                    <p className={styles.sheetSummary} aria-live="polite">
                        {leaf ? `${leaf.month} ${leaf.day}일 ${leaf.weekday}${time ? ` ${formatVisitScheduleTime(time)}` : ''}` : '가는 날을 골라 주세요'}
                    </p>
                    <button type="button" className="uiButton uiButton--primary" disabled={!date || saving} onClick={save}>
                        {saving ? '저장하는 중…' : '저장'}
                    </button>
                </div>
            }
        >
            <TapField
                legend="무엇을 하러 가세요?"
                columns={3}
                options={VISIT_KINDS.map((option) => ({ ...option, icon: <VisitKindIcon kind={option.value} /> }))}
                selected={[kind]}
                onTap={setKind}
            >
                <input
                    type="text" aria-label="자세한 내용" maxLength={120} enterKeyHint="done" value={note}
                    onChange={(event) => setNote(event.target.value)} placeholder="자세히 적기 (예: 피검사)"
                />
            </TapField>
            <TapField legend="언제 가세요?" columns={3} options={quickDates} selected={[date]} onTap={setDate}>
                <input type="date" aria-label="가는 날" value={date} onChange={(event) => setDate(event.target.value)} />
            </TapField>
            <TapField legend="몇 시예요?" hint="모르면 비워 두세요" columns={3} options={TIME_OPTIONS} selected={[time]} onTap={(value) => setTime(time === value ? '' : value)}>
                <input type="time" aria-label="가는 시간" value={time} onChange={(event) => setTime(event.target.value)} />
            </TapField>
            <TapField legend="어느 병원이에요?" options={hospitals.map((name) => ({ value: name, label: name }))} selected={[hospital]} onTap={setHospital}>
                <input
                    type="text" aria-label="병원 이름" maxLength={60} autoComplete="organization" enterKeyHint="done" value={hospital}
                    onChange={(event) => setHospital(event.target.value)} placeholder="병원 이름"
                />
            </TapField>
            <TapField
                legend="챙길 것"
                options={PREPARATION_OPTIONS.map((option) => ({ value: option, label: option }))}
                selected={PREPARATION_OPTIONS.filter((option) => hasPreparation(preparation, option))}
                onTap={(option) => setPreparation(togglePreparation(preparation, option))}
            >
                <input
                    type="text" aria-label="챙길 것 적기" maxLength={300} enterKeyHint="done" value={preparation}
                    onChange={(event) => setPreparation(event.target.value)} placeholder="더 적을 것이 있으면 적어 주세요"
                />
            </TapField>
            {editing && (
                <div className={styles.deleteArea}>
                    {confirmingDelete ? (
                        <>
                            <p>이 일정을 지울까요?</p>
                            <button type="button" className="uiButton uiButton--danger" disabled={saving} onClick={onDelete}>지우기</button>
                            <button type="button" className="uiButton" disabled={saving} onClick={() => setConfirmingDelete(false)}>그대로 두기</button>
                        </>
                    ) : (
                        <button type="button" className="uiButton uiButton--ghost" disabled={saving} onClick={() => { ignoreRepeatedTap(); setConfirmingDelete(true); }}>이 일정 지우기</button>
                    )}
                </div>
            )}
        </Sheet>
    );
}
