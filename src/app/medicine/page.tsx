'use client';

import Link from 'next/link';
import { Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDay, MedicineSheet, RefillSheet } from '@/components/MedicineSheets';
import { patchDietStore, readDietStore, useAccountMetadata } from '@/lib/accountMetadata';
import { applyChange, changedFields, forgetChanges, type SentChanges } from '@/lib/changedFields';
import {
    addMedication,
    cabinetToSavedFields,
    DEFAULT_PURPOSE,
    describeDoseTime,
    describeShortage,
    describeSupply,
    medicationSupply,
    readMedicationCabinet,
    refillMedication,
    WEEKDAY_LABELS,
    type CabinetMedication,
    type MedicationSupply,
} from '@/lib/medicationCabinet';
import { useKoreaToday } from '@/lib/useKoreaToday';
import { useSaveError } from '@/lib/useSaveError';
import { getUpcomingVisit, readIamfineVisitSchedules } from '@/lib/visitSchedules';
import styles from './medicine.module.css';

const WEEKS = [0, 1, 2, 3];
const DAYS = [0, 1, 2, 3, 4, 5, 6];

/** As the sheet was opened. left: the amount, which it keeps showing after midnight. listed: the medicines there were. */
type OpenSheet = { userId: string; kind: 'edit' | 'refill'; item: CabinetMedication | null; left: number | null; listed: CabinetMedication[] };

/** What was told as failed. Not part of the screen, which can be left and opened again before it arrives. */
const sentChanges: SentChanges<CabinetMedication> = new Map();
/** Also refills nobody was told about: opened again while a slow save is on its way, the list still shows the old amount. */
const sentRefills: SentChanges<CabinetMedication> = new Map();

function describeDose(item: CabinetMedication) {
    const amount = `${item.amount === 0.5 ? '반 ' : item.amount}${item.unit}`;
    if (item.frequency === 'as_needed') return `아플 때만 ${amount}`;
    const times = item.doses.map(({ slot }) => describeDoseTime(slot, item.meal)).join(', ');
    return `${item.frequency === 'weekly' ? `${WEEKDAY_LABELS[item.weekday]}요일마다 ` : ''}${times} ${amount}`;
}

/** One dose packet per day, four weeks at a glance. */
function PacketStrip({ supply }: { supply: MedicationSupply }) {
    return (
        <div className={styles.strip} data-status={supply.status} aria-hidden="true">
            {WEEKS.map((week) => (
                <div key={week}>{DAYS.map((day) => <span key={day} data-left={supply.status !== 'empty' && week * 7 + day < supply.daysLeft} />)}</div>
            ))}
        </div>
    );
}

export default function MedicinePage() {
    const { status, userId, metadata, save, reload } = useAccountMetadata();
    const todayKey = useKoreaToday();
    const [openSheet, setOpenSheet] = useState<OpenSheet | null>(null);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState('');
    const isOpenRef = useRef(false);

    useEffect(() => {
        isOpenRef.current = true;
        return () => { isOpenRef.current = false; };
    }, []);

    const listed = useMemo(() => userId ? readMedicationCabinet(metadata, readDietStore(userId)) : [], [metadata, userId]);
    const cabinet = useMemo(() => listed
        .map((item) => ({ item, supply: medicationSupply(item, todayKey) }))
        .sort((a, b) => (a.supply?.daysLeft ?? Number.MAX_SAFE_INTEGER) - (b.supply?.daysLeft ?? Number.MAX_SAFE_INTEGER)), [listed, todayKey]);
    const nextVisit = getUpcomingVisit(readIamfineVisitSchedules(metadata));
    const sheet = openSheet?.userId === userId ? openSheet : null;
    const [error, setError] = useSaveError(metadata, sheet !== null);

    const countToday = (item: CabinetMedication) => medicationSupply(item, todayKey)?.remaining ?? item.stock?.count ?? null;

    const open = (kind: 'edit' | 'refill', item: CabinetMedication | null) => {
        if (!userId || saving) return;
        setError('');
        setNotice('');
        setOpenSheet({ userId, kind, item, left: item && countToday(item), listed });
    };

    const persist = async (update: (items: CabinetMedication[]) => CabinetMedication[], text: string) => {
        if (!userId || saving) return;
        setSaving(true);
        setError('');
        let saved: ReturnType<typeof cabinetToSavedFields> | null = null;
        const ok = await save((scoped) => {
            saved = cabinetToSavedFields(update(readMedicationCabinet({ iamfine: scoped }, readDietStore(userId))));
            return saved;
        });
        if (sheet?.item && (ok || !isOpenRef.current)) forgetChanges(sheet.item, sentChanges);
        if (sheet?.item && ok && isOpenRef.current) forgetChanges(sheet.item, sentRefills);
        setSaving(false);
        if (!ok || !saved) {
            setError('저장하지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.');
            return;
        }
        const { medications, medicationSchedules } = saved as ReturnType<typeof cabinetToSavedFields>;
        patchDietStore(userId, { medications, medicationSchedules });
        setOpenSheet(null);
        setNotice(text);
    };

    /** One that is gone from the account, deleted on another device, is put there again. */
    const change = (sheet: OpenSheet, make: (before: CabinetMedication) => Partial<CabinetMedication>) => (items: CabinetMedication[]) => {
        const shown = sheet.item!;
        const saved = items.find((item) => item.id === shown.id);
        const next = applyChange(shown, saved ?? shown, make, sentChanges);
        return saved ? items.map((item) => item === saved ? next : item) : addMedication(items, next, sheet.listed);
    };

    /** What was left as the sheet showed it follows the account, which another device may have changed meanwhile. */
    const editItem = (next: CabinetMedication, sheet: OpenSheet) => {
        if (!sheet.item) return (items: CabinetMedication[]) => items.some((item) => item.id === next.id)
            ? items.map((item) => item.id === next.id ? next : item) : addMedication(items, next, sheet.listed);
        const { stock, ...changed } = changedFields({ ...next, stock: next.stock?.count ?? null }, { ...sheet.item, stock: sheet.left });
        return change(sheet, (before) => {
            const count = stock === undefined ? countToday(before) : stock;
            return { ...changed, stock: count === null ? null : { count, countedOn: todayKey } };
        });
    };

    /** Added to what the account holds now, but never twice when 저장 is pressed again after a lost answer. */
    const refillItem = (added: number, sheet: OpenSheet) => change(sheet, (before) => ({
        stock: applyChange(sheet.item!, before, (left) => ({ stock: refillMedication(left, added, todayKey).stock }), sentRefills).stock,
    }));

    return (
        <div className={styles.page}>
            <header className={`uiPageHeader ${styles.header}`}>
                <h1>내 약</h1>
                {status === 'ready' && (
                    <button type="button" className="uiButton uiButton--primary" disabled={saving} onClick={() => open('edit', null)}>
                        <Plus size={20} aria-hidden="true" /> 약 넣기
                    </button>
                )}
            </header>
            {notice && <p role="status" className={styles.notice}>{notice}</p>}
            {error && !sheet && <p role="alert" className={styles.error}>{error}</p>}

            {status !== 'ready' ? (
                <section className={`uiCard ${styles.state}`} role="status">
                    {status === 'loading' && <p>약을 불러오고 있어요…</p>}
                    {status === 'signed_out' && <><p>로그인하면 내 약을 볼 수 있어요.</p><Link href="/auth" className="uiButton uiButton--primary">로그인하기</Link></>}
                    {status === 'error' && <><p>약을 불러오지 못했어요.</p><button type="button" className="uiButton uiButton--primary" onClick={reload}>다시 불러오기</button></>}
                </section>
            ) : cabinet.length === 0 ? (
                <section className={`uiCard ${styles.state}`}>
                    <p><strong>드시는 약을 넣어 보세요.</strong></p>
                    <p>남은 수량을 넣으면 떨어지는 날을 알려 드려요.</p>
                </section>
            ) : (
                <ul className={styles.list}>
                    {cabinet.map(({ item, supply }) => {
                        const short = supply && nextVisit ? describeShortage(item, supply, nextVisit.visitDate, todayKey) : '';
                        return (
                            <li key={item.id} className="uiCard">
                                <div className={styles.title}>
                                    <h2>{item.name}</h2>
                                    {item.purpose !== DEFAULT_PURPOSE && <span>{item.purpose}</span>}
                                </div>
                                <p className={styles.dose}>{describeDose(item)}</p>
                                {supply ? (
                                    <>
                                        <PacketStrip supply={supply} />
                                        <p className={styles.supply} data-status={supply.status}>
                                            <strong>{describeSupply(item, supply)}</strong>
                                            {supply.status !== 'empty' && supply.lastDay && <span>{formatDay(supply.lastDay)}까지 ({supply.remaining}{item.unit})</span>}
                                        </p>
                                        {short && nextVisit && <p className={styles.short}>{formatDay(nextVisit.visitDate)} 진료 전에 {short}</p>}
                                    </>
                                ) : item.stock && <p className={styles.supply}><strong>{item.stock.count}{item.unit} 있어요</strong></p>}
                                <div className={styles.actions}>
                                    <button type="button" className={`uiButton ${supply && supply.status !== 'ok' ? 'uiButton--primary' : 'uiButton--secondary'}`} disabled={saving} onClick={() => open('refill', item)}>
                                        {item.stock ? '약 받았어요' : '수량 넣기'}<span className="sr-only">, {item.name}</span>
                                    </button>
                                    <button type="button" className="uiButton uiButton--ghost" disabled={saving} onClick={() => open('edit', item)}>바꾸기<span className="sr-only">, {item.name}</span></button>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            {sheet?.kind === 'edit' && (
                <MedicineSheet
                    initial={sheet.item} todayKey={todayKey} saving={saving} error={error}
                    onSave={(item) => { void persist(editItem(item, sheet), `${item.name}, 저장했어요.`); }}
                    onDelete={() => { void persist((items) => items.filter((item) => item.id !== sheet.item?.id), `${sheet.item?.name}, 지웠어요.`); }}
                    onClose={() => { if (!saving) setOpenSheet(null); }}
                />
            )}
            {sheet?.kind === 'refill' && sheet.item && (
                <RefillSheet
                    item={sheet.item} todayKey={todayKey} saving={saving} error={error}
                    onSave={(added) => { void persist(refillItem(added, sheet), `${sheet.item!.name}, 수량을 더했어요.`); }}
                    onClose={() => { if (!saving) setOpenSheet(null); }}
                />
            )}
        </div>
    );
}
