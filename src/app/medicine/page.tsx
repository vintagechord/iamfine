'use client';

import Link from 'next/link';
import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatDay, MedicineSheet, RefillSheet } from '@/components/MedicineSheets';
import { patchDietStore, readDietStore, useAccountMetadata } from '@/lib/accountMetadata';
import {
    cabinetToSavedFields,
    daysShortBefore,
    DEFAULT_PURPOSE,
    describeDoseTime,
    medicationSupply,
    readMedicationCabinet,
    refillMedication,
    WEEKDAY_LABELS,
    type CabinetMedication,
    type MedicationSupply,
} from '@/lib/medicationCabinet';
import { useKoreaToday } from '@/lib/useKoreaToday';
import { getUpcomingVisit, readIamfineVisitSchedules } from '@/lib/visitSchedules';
import styles from './medicine.module.css';

const WEEKS = [0, 1, 2, 3];
const DAYS = [0, 1, 2, 3, 4, 5, 6];

type OpenSheet = { userId: string; kind: 'edit' | 'refill'; item: CabinetMedication | null } | null;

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
                <div key={week}>{DAYS.map((day) => <span key={day} data-left={week * 7 + day < supply.daysLeft} />)}</div>
            ))}
        </div>
    );
}

export default function MedicinePage() {
    const { status, userId, metadata, save, reload } = useAccountMetadata();
    const todayKey = useKoreaToday();
    const [openSheet, setOpenSheet] = useState<OpenSheet>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const cabinet = useMemo(() => {
        const items = userId ? readMedicationCabinet(metadata, readDietStore(userId)) : [];
        return items
            .map((item) => ({ item, supply: medicationSupply(item, todayKey) }))
            .sort((a, b) => (a.supply?.daysLeft ?? Number.MAX_SAFE_INTEGER) - (b.supply?.daysLeft ?? Number.MAX_SAFE_INTEGER));
    }, [metadata, userId, todayKey]);
    const nextVisit = getUpcomingVisit(readIamfineVisitSchedules(metadata));
    const sheet = openSheet?.userId === userId ? openSheet : null;

    const open = (kind: 'edit' | 'refill', item: CabinetMedication | null) => {
        if (!userId || saving) return;
        setError('');
        setNotice('');
        setOpenSheet({ userId, kind, item });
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

    const replaceItem = (next: CabinetMedication) => (items: CabinetMedication[]) =>
        items.some((item) => item.id === next.id) ? items.map((item) => item.id === next.id ? next : item) : [...items, next];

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
                        const short = supply && nextVisit ? daysShortBefore(supply, nextVisit.visitDate, todayKey) : 0;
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
                                            <strong>{supply.status === 'empty' ? '다 떨어졌어요' : `${supply.daysLeft}일치 남았어요`}</strong>
                                            {supply.lastDay && <span>{formatDay(supply.lastDay)}까지 ({supply.remaining}{item.unit})</span>}
                                        </p>
                                        {short > 0 && nextVisit && <p className={styles.short}>{formatDay(nextVisit.visitDate)} 진료 전에 {short}일치 모자라요</p>}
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
                    onSave={(item) => { void persist(replaceItem(item), `${item.name}, 저장했어요.`); }}
                    onDelete={() => { void persist((items) => items.filter((item) => item.id !== sheet.item?.id), `${sheet.item?.name}, 지웠어요.`); }}
                    onClose={() => { if (!saving) setOpenSheet(null); }}
                />
            )}
            {sheet?.kind === 'refill' && sheet.item && (
                <RefillSheet
                    item={sheet.item} todayKey={todayKey} saving={saving} error={error}
                    onSave={(added) => { void persist((items) => items.map((item) => item.id === sheet.item?.id ? refillMedication(item, added, todayKey) : item), `${sheet.item?.name}, 수량을 더했어요.`); }}
                    onClose={() => { if (!saving) setOpenSheet(null); }}
                />
            )}
        </div>
    );
}
