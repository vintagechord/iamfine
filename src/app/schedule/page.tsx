'use client';

import Link from 'next/link';
import { ChevronLeft, ChevronRight, Pill, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import VisitSheet, { VisitKindIcon, type VisitDraft } from '@/components/VisitSheet';
import { daysShortBefore, medicationSupply, readMedicationCabinet } from '@/lib/medicationCabinet';
import { useKoreaToday } from '@/lib/useKoreaToday';
import { useVisitSchedules } from '@/lib/useVisitSchedules';
import {
    buildMonthGrid,
    dateLeafParts,
    formatVisitCountdown,
    formatVisitScheduleTime,
    getUpcomingVisit,
    getVisitKind,
    getVisitTitle,
    shiftDateKey,
    splitVisits,
    type VisitKind,
    type VisitScheduleItem,
} from '@/lib/visitSchedules';
import styles from './schedule.module.css';

type EditorState = { revision: number; initial: Partial<VisitScheduleItem>; editing: boolean } | null;
type Notice = { revision: number; text: string; deleted?: VisitScheduleItem } | null;

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const SHORT_KIND: Record<VisitKind, string> = { clinic: '진료', test: '검사', treatment: '치료', pharmacy: '약', other: '일정' };

function DateLeaf({ date, size }: { date: string; size: 'large' | 'small' }) {
    const { month, day, weekday } = dateLeafParts(date);
    return (
        <span className={styles.leaf} data-size={size} data-sunday={weekday === '일요일'}>
            <span>{month}</span>
            <strong>{day}</strong>
            <span>{weekday}</span>
        </span>
    );
}

export default function SchedulePage() {
    const { ready, failed, visits, metadata, accountRevision, save, reload } = useVisitSchedules();
    const todayKey = useKoreaToday();
    const [pickedMonth, setPickedMonth] = useState<string | null>(null);
    const [editorState, setEditor] = useState<EditorState>(null);
    const [noticeState, setNotice] = useState<Notice>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    // Anything opened for a previous account is dropped with that account.
    const editor = editorState?.revision === accountRevision ? editorState : null;
    const notice = noticeState?.revision === accountRevision ? noticeState : null;

    const { upcoming, past } = useMemo(() => splitVisits(visits, todayKey), [visits, todayKey]);
    const next = getUpcomingVisit(visits) ?? upcoming[0] ?? null;
    const monthKey = pickedMonth ?? todayKey.slice(0, 7);
    const laterVisits = upcoming.filter((item) => item.id !== next?.id);
    const visitsByDate = useMemo(() => visits.reduce(
        (map, item) => map.set(item.visitDate, [...(map.get(item.visitDate) ?? []), item]),
        new Map<string, VisitScheduleItem[]>()
    ), [visits]);
    const hospitals = useMemo(() => Array.from(new Set([...visits].reverse().map((item) => item.hospitalName).filter(Boolean))).slice(0, 3), [visits]);
    const supplies = useMemo(() => readMedicationCabinet(metadata).flatMap((item) => {
        const supply = medicationSupply(item, todayKey);
        return supply ? [{ item, supply }] : [];
    }), [metadata, todayKey]);
    const runOutDates = new Set(supplies.flatMap(({ supply }) => supply.lastDay ? [supply.lastDay] : []));
    const shortages = next ? supplies
        .map(({ item, supply }) => ({ name: item.name, days: daysShortBefore(supply, next.visitDate, todayKey) }))
        .filter(({ days }) => days > 0)
        .sort((a, b) => b.days - a.days) : [];

    const open = (initial: Partial<VisitScheduleItem>, editing: boolean) => {
        if (!ready || saving) return;
        setError('');
        setNotice(null);
        setEditor({ revision: accountRevision, initial, editing });
    };

    const run = async (update: (current: VisitScheduleItem[]) => VisitScheduleItem[], done: Omit<NonNullable<Notice>, 'revision'>) => {
        if (saving) return;
        const revision = accountRevision;
        setSaving(true);
        setError('');
        const result = await save(update);
        setSaving(false);
        if (result === null) return;
        if (!result) {
            setError('저장하지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.');
            return;
        }
        setEditor(null);
        setNotice({ revision, ...done });
    };

    const saveDraft = (draft: VisitDraft) => {
        const target = editor?.editing ? editor.initial.id : undefined;
        const createdAt = new Date().toISOString();
        setPickedMonth(draft.visitDate.slice(0, 7));
        void run((current) => target && current.some((item) => item.id === target)
            ? current.map((item) => item.id === target ? { ...item, ...draft, createdAt } : item)
            : [...current, { id: target ?? `visit-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`, ...draft, createdAt }],
        { text: target ? '일정을 바꿨어요.' : '일정을 넣었어요.' });
    };

    const deleteVisit = () => {
        const target = visits.find((item) => item.id === editor?.initial.id);
        if (!target) return;
        void run((current) => current.filter((item) => item.id !== target.id), { text: '일정을 지웠어요.', deleted: target });
    };

    const renderRow = (item: VisitScheduleItem, isPast = false) => (
        <li key={item.id} className={styles.row}>
            <button type="button" className={styles.rowMain} onClick={() => open(item, true)} disabled={saving}>
                <DateLeaf date={item.visitDate} size="small" />
                <span className={styles.rowText}>
                    <strong><VisitKindIcon kind={getVisitKind(item)} size={18} /> {getVisitTitle(item)}</strong>
                    <span>{[item.visitTime && formatVisitScheduleTime(item.visitTime), item.hospitalName].filter(Boolean).join(', ') || '시간 미정'}</span>
                </span>
                {isPast ? null : <span className={styles.rowCountdown}>{formatVisitCountdown(item.visitDate).replace(' 남았어요', '').replace('이에요', '')}</span>}
                <span className="sr-only">바꾸기</span>
            </button>
            {isPast && (
                <button
                    type="button" className="uiButton uiButton--secondary uiButton--small" disabled={saving}
                    onClick={() => open({ kind: getVisitKind(item), treatmentNote: item.treatmentNote, hospitalName: item.hospitalName, visitTime: item.visitTime, preparationNote: item.preparationNote }, false)}
                >
                    다음 예약
                </button>
            )}
        </li>
    );

    return (
        <div className={styles.page}>
            <header className={`uiPageHeader ${styles.header}`}>
                <h1>진료 일정</h1>
                <button type="button" className="uiButton uiButton--primary" disabled={!ready} onClick={() => open({}, false)}>
                    <Plus size={20} aria-hidden="true" /> 일정 넣기
                </button>
            </header>

            {notice && (
                <div className={styles.notice} role="status">
                    <p>{notice.text}</p>
                    {notice.deleted && (
                        <button type="button" disabled={saving} onClick={() => {
                            const { deleted } = notice;
                            void run((current) => current.some((item) => item.id === deleted!.id) ? current : [...current, deleted!], { text: '지운 일정을 되돌렸어요.' });
                        }}>되돌리기</button>
                    )}
                </div>
            )}
            {error && !editor && <p role="alert" className={styles.error}>{error}</p>}

            {!ready ? (
                <section className={`uiCard ${styles.state}`} role="status">
                    {failed ? (
                        <>
                            <p>일정을 불러오지 못했어요.</p>
                            <button type="button" className="uiButton uiButton--primary" onClick={reload}>다시 불러오기</button>
                        </>
                    ) : <p>일정을 불러오고 있어요…</p>}
                </section>
            ) : (
                <>
                    <section className={styles.next} aria-label="다음 진료">
                        {next ? (
                            <>
                                <button type="button" className={styles.nextMain} onClick={() => open(next, true)} disabled={saving}>
                                    <DateLeaf date={next.visitDate} size="large" />
                                    <span className={styles.nextText}>
                                        <span className={styles.countdown}>{formatVisitCountdown(next.visitDate)}</span>
                                        <strong>{getVisitTitle(next)}</strong>
                                        <span>{formatVisitScheduleTime(next.visitTime)}</span>
                                        {next.hospitalName && <span>{next.hospitalName}</span>}
                                        <span className="sr-only">바꾸기</span>
                                    </span>
                                </button>
                                {next.preparationNote && (
                                    <div className={styles.prepare}>
                                        <h2>챙길 것</h2>
                                        <ul>{next.preparationNote.split(',').map((part) => part.trim()).filter(Boolean).map((part) => <li key={part}>{part}</li>)}</ul>
                                    </div>
                                )}
                                {shortages.length > 0 && (
                                    <Link href="/medicine" className={styles.shortage}>
                                        <Pill size={20} aria-hidden="true" />
                                        <span>진료 전에 {shortages[0].name}{shortages.length > 1 ? ` 외 ${shortages.length - 1}개` : ''}, <strong>{shortages[0].days}일치 모자라요</strong></span>
                                        <ChevronRight size={18} aria-hidden="true" />
                                    </Link>
                                )}
                            </>
                        ) : (
                            <div className={styles.empty}>
                                <p>다음 진료가 아직 없어요.</p>
                                <span>예약표를 보고 날짜를 눌러 보세요.</span>
                            </div>
                        )}
                    </section>

                    <section className={`uiCard ${styles.calendar}`} aria-label="달력">
                        <div className={styles.monthBar}>
                            <button type="button" className="uiIconButton" aria-label="지난달" onClick={() => setPickedMonth(shiftDateKey(`${monthKey}-01`, { months: -1 }).slice(0, 7))}><ChevronLeft size={24} /></button>
                            <h2 aria-live="polite">{Number(monthKey.slice(0, 4))}년 {Number(monthKey.slice(5))}월</h2>
                            <button type="button" className="uiIconButton" aria-label="다음 달" onClick={() => setPickedMonth(shiftDateKey(`${monthKey}-01`, { months: 1 }).slice(0, 7))}><ChevronRight size={24} /></button>
                        </div>
                        <div className={styles.weekdays} aria-hidden="true">{WEEKDAYS.map((day) => <span key={day}>{day}</span>)}</div>
                        <div className={styles.days}>
                            {buildMonthGrid(monthKey).map((date, index) => {
                                if (!date) return <span key={`blank-${index}`} />;
                                const items = visitsByDate.get(date) ?? [];
                                const { month, day, weekday } = dateLeafParts(date);
                                const runsOut = runOutDates.has(date);
                                const label = items.length > 0 ? SHORT_KIND[getVisitKind(items[0])] : runsOut ? '약 끝' : '';
                                return (
                                    <button
                                        key={date}
                                        type="button"
                                        data-visit={items.length > 0}
                                        data-runout={items.length === 0 && runsOut}
                                        data-today={date === todayKey}
                                        disabled={saving || (items.length === 0 && date < todayKey)}
                                        aria-label={[`${month} ${day}일 ${weekday}`, date === todayKey && '오늘', ...items.map(getVisitTitle), runsOut && '약이 떨어지는 날', items.length === 0 && date >= todayKey && '일정 넣기'].filter(Boolean).join(', ')}
                                        onClick={() => items.length > 0 ? open(items[0], true) : open({ visitDate: date }, false)}
                                    >
                                        <span>{day}</span>
                                        <small>{items.length > 1 ? `${label} ${items.length}` : label}</small>
                                    </button>
                                );
                            })}
                        </div>
                    </section>

                    {laterVisits.length > 0 && (
                        <section aria-labelledby="later-heading">
                            <h2 id="later-heading" className={styles.listTitle}>그다음 일정</h2>
                            <ul className={`uiCard ${styles.list}`}>{laterVisits.map((item) => renderRow(item))}</ul>
                        </section>
                    )}
                    {past.length > 0 && (
                        <details className={styles.past}>
                            <summary>지난 일정 {past.length}개</summary>
                            <ul className={`uiCard ${styles.list}`}>{past.map((item) => renderRow(item, true))}</ul>
                        </details>
                    )}
                </>
            )}

            {editor && (
                <VisitSheet
                    key={editor.initial.id ?? editor.initial.visitDate ?? 'new'}
                    initial={editor.initial}
                    editing={editor.editing}
                    todayKey={todayKey}
                    hospitals={hospitals}
                    saving={saving}
                    error={error}
                    onSave={saveDraft}
                    onDelete={deleteVisit}
                    onClose={() => { if (!saving) setEditor(null); }}
                />
            )}
        </div>
    );
}
