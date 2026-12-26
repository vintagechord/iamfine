import { strict as assert } from 'node:assert';
import test from 'node:test';
import { buildMonthGrid, dateLeafParts, findMissingVisits, formatVisitCountdown, formatVisitScheduleDday, getVisitKind, getVisitTitle, hasPreparation, shiftDateKey, splitVisits, togglePreparation, getUpcomingVisit, mergeVisitScheduleLists, parseVisitScheduleCache, parseVisitScheduleList, readIamfineVisitSchedules, resolveVisitSchedules, type VisitScheduleItem } from './visitSchedules.ts';

const visit = (id: string, visitDate: string, visitTime = ''): VisitScheduleItem => ({
    id, visitDate, visitTime, hospitalName: '검수 병원', treatmentNote: '정기 진료', preparationNote: '', createdAt: '2026-09-01T00:00:00Z',
});

test('next visit selects the nearest future appointment in Korean time without mutating the list', () => {
    const items = [visit('later', '2026-09-08', '09:00'), visit('past', '2026-09-07', '12:00'), visit('next', '2026-09-07', '15:00')];
    const before = structuredClone(items);
    assert.equal(getUpcomingVisit(items, new Date('2026-09-07T04:00:00Z'))?.id, 'next');
    assert.deepEqual(items, before);
});

test('today without a time stays visible until the day ends; invalid and past visits are excluded', () => {
    const items = [visit('invalid-day', '2026-02-30', '15:00'), visit('invalid-time', '2026-09-09', '25:30'), visit('today', '2026-09-07')];
    assert.equal(getUpcomingVisit(items, new Date('2026-09-07T14:59:58Z'))?.id, 'today');
    assert.equal(getUpcomingVisit(items, new Date('2026-09-07T15:00:00Z')), null);
    assert.equal(getUpcomingVisit([], new Date('2026-09-07')), null);
});

test('D-day switches at midnight in Korea and supports month boundaries', () => {
    assert.equal(formatVisitScheduleDday('2026-10-01', new Date('2026-09-30T14:59:00Z')), 'D-1');
    assert.equal(formatVisitScheduleDday('2026-10-01', new Date('2026-09-30T15:00:00Z')), '오늘');
    assert.equal(formatVisitScheduleDday('2026-02-30'), '');
});

test('metadata and local legacy appointments keep compatible names and deduplicate by newest version', () => {
    const old = visit('same', '2026-09-08', '09:00');
    const updated = { ...old, hospitalName: '변경 병원', createdAt: '2026-09-02T00:00:00Z' };
    const metadata = readIamfineVisitSchedules({ iamfine: { visitSchedules: [old] } });
    const local = parseVisitScheduleList(JSON.stringify([updated, { date: '2026-09-10', time: '10:00', hospital: '검수 병원', note: '외래' }]));
    const merged = mergeVisitScheduleLists(metadata, local);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].hospitalName, '변경 병원');
    assert.equal(merged[1].treatmentNote, '외래');
    assert.deepEqual(parseVisitScheduleList('broken'), []);
    assert.deepEqual(readIamfineVisitSchedules(null), []);
});

test('saved account appointments prevent stale local edits and deletions from reappearing', () => {
    const stale = visit('same', '2026-09-08', '09:00');
    const updated = { ...stale, visitTime: '14:00', hospitalName: '변경 병원' };
    assert.deepEqual(resolveVisitSchedules({ iamfine: { visitSchedules: [] } }, [stale]), []);
    assert.deepEqual(resolveVisitSchedules({ iamfine: { visitSchedules: [updated] } }, [stale]), [updated]);
    assert.deepEqual(resolveVisitSchedules({ iamfine: {} }, [stale]), [stale]);
    assert.deepEqual(resolveVisitSchedules(null, [stale]), [stale]);
});

test('offline session snapshots preserve confirmed device edits and deletions until a fresh server read', () => {
    const old = visit('same', '2026-09-08', '09:00');
    const updated = { ...old, visitTime: '14:00', hospitalName: '변경 병원' };
    const oldMetadata = { iamfine: { visitSchedules: [old] } };
    const editedCache = parseVisitScheduleCache(JSON.stringify([updated]));
    const deletedCache = parseVisitScheduleCache('[]');
    assert.deepEqual(resolveVisitSchedules(oldMetadata, editedCache, 'session'), [updated]);
    assert.deepEqual(resolveVisitSchedules(oldMetadata, deletedCache, 'session'), []);
    assert.deepEqual(resolveVisitSchedules(oldMetadata, editedCache, 'server'), [old]);
    for (const raw of [null, 'broken', '{}', 'null']) {
        const unavailableCache = parseVisitScheduleCache(raw);
        assert.equal(unavailableCache, null);
        assert.deepEqual(resolveVisitSchedules(oldMetadata, unavailableCache, 'session'), [old]);
    }
});

test('a saved kind survives parsing while older appointments infer it for display only', () => {
    const [saved] = parseVisitScheduleList(JSON.stringify([{ ...visit('kind', '2026-12-28', '10:00'), kind: 'test' }]));
    assert.equal(saved.kind, 'test');
    const [legacy] = parseVisitScheduleList(JSON.stringify([{ ...visit('old', '2026-12-28', '10:00'), kind: 'unknown' }]));
    assert.equal('kind' in legacy, false);
    assert.equal(getVisitKind({ treatmentNote: '복부 CT' }), 'test');
    assert.equal(getVisitKind({ treatmentNote: '항암 주사' }), 'treatment');
    assert.equal(getVisitKind({ treatmentNote: '정기 진료' }), 'clinic');
    assert.equal(getVisitKind({ kind: 'pharmacy', treatmentNote: '검사' }), 'pharmacy');
    assert.equal(getVisitTitle({ kind: 'pharmacy', treatmentNote: '' }), '약 받기');
});

test('today stays upcoming all day and past visits come newest first', () => {
    const items = [visit('b', '2026-12-20'), visit('today', '2026-12-24', '08:00'), visit('a', '2026-12-01'), visit('next', '2027-01-08', '10:00')];
    const { upcoming, past } = splitVisits(items, '2026-12-24');
    assert.deepEqual(upcoming.map((item) => item.id), ['today', 'next']);
    assert.deepEqual(past.map((item) => item.id), ['b', 'a']);
    const now = new Date('2026-12-24T03:00:00Z');
    assert.deepEqual(['2026-12-24', '2026-12-25', '2027-01-08', '2026-12-20', 'x'].map((date) => formatVisitCountdown(date, now)), ['오늘이에요', '내일이에요', '15일 남았어요', '4일 지났어요', '']);
});

test('quick dates and the month grid respect short months, leap years and weekdays', () => {
    assert.equal(shiftDateKey('2026-12-24', { days: 8 }), '2027-01-01');
    assert.equal(shiftDateKey('2027-01-31', { months: 1 }), '2027-02-28');
    assert.equal(shiftDateKey('2027-11-30', { months: 3 }), '2028-02-29');
    assert.equal(shiftDateKey('broken', { days: 1 }), 'broken');
    const grid = buildMonthGrid('2027-01');
    assert.equal(grid.length % 7, 0);
    assert.equal(grid.indexOf('2027-01-01'), 5);
    assert.equal(grid.filter(Boolean).length, 31);
    assert.equal(buildMonthGrid('2028-02').filter(Boolean).length, 29);
    assert.deepEqual(buildMonthGrid('2027-13'), []);
    assert.deepEqual(dateLeafParts('2027-01-08'), { month: '1월', day: '8', weekday: '금요일' });
});

test('preparation taps keep typed notes and turn off cleanly', () => {
    const typed = '물 500ml';
    const on = togglePreparation(typed, '금식');
    assert.equal(on, '물 500ml, 금식');
    assert.equal(hasPreparation(on, '금식'), true);
    assert.equal(hasPreparation('금식 아님', '금식'), false);
    assert.equal(togglePreparation(on, '금식'), typed);
    assert.equal(togglePreparation('금식', '금식'), '');
});

test('appointments written before signing in are offered until the account has them', () => {
    const base = { visitTime: '10:00', hospitalName: '가나내과', treatmentNote: '진료', preparationNote: '', createdAt: '2027-01-01T00:00:00Z' };
    const account = [{ ...base, id: 'a', visitDate: '2027-01-08' }];
    const offered = (guest: VisitScheduleItem[]) => findMissingVisits(account, guest).map(({ id }) => id);
    assert.deepEqual(offered([{ ...base, id: 'g', visitDate: '2027-01-20' }]), ['g']);
    // Already added, or typed again after signing in.
    assert.deepEqual(offered([account[0], { ...account[0], id: 'again', createdAt: '2027-01-02T00:00:00Z' }]), []);
    // Another hospital at the same time, and something to prepare that the account does not say.
    assert.deepEqual(offered([{ ...account[0], id: 'other', hospitalName: '다라안과' }, { ...account[0], id: 'fasting', preparationNote: '금식' }]), ['other', 'fasting']);
});

test('검사 and 진료 with the same words are two appointments, and older ones that do not name the kind match either', () => {
    const unnamed = visit('unnamed', '2027-01-08');
    const [test, other] = [{ ...unnamed, id: 'test', kind: 'test' as const }, { ...unnamed, id: 'other', kind: 'other' as const }];
    assert.deepEqual(findMissingVisits([test], [other]), [other]);
    assert.deepEqual(findMissingVisits([other], [unnamed]), []);
    assert.deepEqual(findMissingVisits([unnamed], [other]), []);
});

test('a second appointment just like the one on the list is added, one the list does not show yet is not', () => {
    const first = visit('first', '2027-01-08');
    const second = { ...first, id: 'second' };
    assert.deepEqual(findMissingVisits([first], [second], [first]), [second]);
    // Entered again because the first saving was told as failed, although it had arrived.
    assert.deepEqual(findMissingVisits([first], [second], []), []);
    // The same entry is never there twice.
    assert.deepEqual(findMissingVisits([first], [first], [first]), []);
});
