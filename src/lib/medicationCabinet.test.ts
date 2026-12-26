import assert from 'node:assert/strict';
import test from 'node:test';
import type { CabinetMedication } from './medicationCabinet';

const {
    addMedication, cabinetFromSchedules, cabinetToSavedFields, countForDays, daysShortBefore, describeSchedule, describeShortage, describeSupply, doseOrder, hasMedicationCabinet, isMedicationDueOn,
    lowSupplies, medicationSupply, readMedicationCabinet, readScheduleDetails, refillMedication,
} = await import(new URL('./medicationCabinet.ts', import.meta.url).href) as typeof import('./medicationCabinet');

const medicine = (patch: Partial<CabinetMedication> = {}): CabinetMedication => ({
    id: 'm1', name: '검수약', purpose: '혈압', frequency: 'daily', weekday: 1,
    doses: [{ slot: 'breakfast', scheduleId: 'm1:breakfast' }], meal: 'after', amount: 1, unit: '알',
    stock: { count: 30, countedOn: '2026-12-01' }, ...patch,
});

test('daily supply counts down across a month and year boundary', () => {
    assert.deepEqual(medicationSupply(medicine(), '2026-12-01'), { remaining: 30, daysLeft: 30, lastDay: '2026-12-30', status: 'ok' });
    assert.deepEqual(medicationSupply(medicine({ stock: { count: 40, countedOn: '2026-12-01' } }), '2026-12-31'), { remaining: 10, daysLeft: 10, lastDay: '2027-01-09', status: 'ok' });
    assert.deepEqual(medicationSupply(medicine(), '2026-12-24'), { remaining: 7, daysLeft: 7, lastDay: '2026-12-30', status: 'low' });
    assert.deepEqual(medicationSupply(medicine(), '2026-12-30'), { remaining: 1, daysLeft: 1, lastDay: '2026-12-30', status: 'low' });
    for (const today of ['2026-12-31', '2027-03-01']) {
        assert.deepEqual(medicationSupply(medicine(), today), { remaining: 0, daysLeft: 0, lastDay: null, status: 'empty' });
    }
});

test('several times a day, half tablets and leftovers only count full days', () => {
    const twice = medicine({ amount: 1, doses: [{ slot: 'breakfast', scheduleId: 'a' }, { slot: 'bedtime', scheduleId: 'b' }], stock: { count: 15, countedOn: '2026-12-01' } });
    assert.equal(medicationSupply(twice, '2026-12-01')?.daysLeft, 7);
    assert.equal(countForDays(twice, 30), 60);
    const half = medicine({ amount: 0.5, stock: { count: 15, countedOn: '2026-12-01' } });
    assert.equal(medicationSupply(half, '2026-12-01')?.daysLeft, 30);
    assert.equal(medicationSupply(half, '2026-12-04')?.remaining, 13.5);
});

test('weekly medicine follows its weekday instead of daily use', () => {
    // 2026-12-01 is a Tuesday; Monday doses fall on 12-07, 12-14, 12-21 and 12-28.
    const weekly = medicine({ frequency: 'weekly', weekday: 1, stock: { count: 4, countedOn: '2026-12-01' } });
    assert.deepEqual(medicationSupply(weekly, '2026-12-01'), { remaining: 4, daysLeft: 34, lastDay: '2027-01-03', status: 'ok' });
    assert.equal(medicationSupply(weekly, '2026-12-07')?.remaining, 4);
    assert.equal(medicationSupply(weekly, '2026-12-08')?.remaining, 3);
    assert.equal(medicationSupply(weekly, '2026-12-28')?.remaining, 1);
    assert.equal(medicationSupply(weekly, '2027-01-04')?.status, 'empty');
    assert.equal(countForDays(weekly, 28), 4);
    const [schedule] = cabinetToSavedFields([weekly]).medicationSchedules;
    assert.equal(isMedicationDueOn(schedule, '2026-12-07'), true);
    assert.equal(isMedicationDueOn(schedule, '2026-12-08'), false);
    assert.equal(isMedicationDueOn({}, '2026-12-08'), true);
});

test('no count, no times or as-needed medicine never claims a run-out date', () => {
    assert.equal(medicationSupply(medicine({ stock: null }), '2026-12-01'), null);
    assert.equal(medicationSupply(medicine({ doses: [] }), '2026-12-01'), null);
    assert.equal(medicationSupply(medicine({ frequency: 'as_needed' }), '2026-12-01'), null);
    assert.equal(medicationSupply(medicine(), 'invalid'), null);
});

test('a refill adds to what is left, including after running out', () => {
    const refilled = refillMedication(medicine(), 30, '2026-12-24');
    assert.deepEqual(refilled.stock, { count: 37, countedOn: '2026-12-24' });
    assert.equal(medicationSupply(refilled, '2026-12-24')?.lastDay, '2027-01-29');
    assert.deepEqual(refillMedication(medicine(), 30, '2027-02-01').stock, { count: 30, countedOn: '2027-02-01' });
    assert.deepEqual(refillMedication(medicine({ stock: null }), 14, '2026-12-24').stock, { count: 14, countedOn: '2026-12-24' });
});

test('shortage before the next visit is reported only when medicine really runs out first', () => {
    const supply = medicationSupply(medicine(), '2026-12-24')!;
    assert.equal(daysShortBefore(supply, '2026-12-31', '2026-12-24'), 0);
    assert.equal(daysShortBefore(supply, '2027-01-03', '2026-12-24'), 3);
    assert.equal(daysShortBefore(supply, '2026-12-20', '2026-12-24'), 0);
    assert.deepEqual(lowSupplies([medicine({ id: 'ok', stock: { count: 90, countedOn: '2026-12-01' } }), medicine()], '2026-12-24').map(({ item }) => item.id), ['m1']);
});

test('earlier per-time rows become one medicine and keep their check ids', () => {
    const schedules = [
        { id: 's1', name: '검수약', category: '호르몬', timing: 'breakfast' },
        { id: 's2', name: '검수약', category: '호르몬', timing: 'dinner' },
        { id: 's3', name: '다른약', category: '미분류', timing: 'lunch' },
        { id: 'bad', name: '', category: '미분류', timing: 'lunch' },
    ];
    const cabinet = readMedicationCabinet({ iamfine: { medicationSchedules: schedules, medications: ['검수약', '이름만'] } });
    assert.deepEqual(cabinet.map((item) => [item.name, item.doses.map((dose) => dose.scheduleId)]), [['검수약', ['s1', 's2']], ['다른약', ['s3']], ['이름만', ['legacy-med-1']]]);
    const saved = cabinetToSavedFields(cabinet);
    assert.deepEqual(saved.medicationSchedules.map(({ id, timing, timingLabel }) => [id, timing, timingLabel]), [
        ['s1', 'breakfast', '아침 식후'], ['s2', 'dinner', '저녁 식후'], ['s3', 'lunch', '점심 식후'], ['legacy-med-1', 'breakfast', '아침 식후'],
    ]);
    assert.deepEqual(readMedicationCabinet({ iamfine: JSON.parse(JSON.stringify(saved)) }), cabinet);
});

test('an emptied list stays empty instead of returning from an old device copy', () => {
    const device = { medicationSchedules: [{ id: 'old', name: '예전약', category: '미분류', timing: 'breakfast' }], medications: ['예전약'] };
    assert.equal(readMedicationCabinet({ iamfine: {} }, device).length, 1);
    assert.deepEqual(readMedicationCabinet({ iamfine: { medicationCabinet: [] } }, device), []);
    assert.equal(hasMedicationCabinet({ iamfine: { medicationCabinet: [] } }), true);
    assert.equal(hasMedicationCabinet({ iamfine: { medicationSchedules: [] } }), false);
    assert.deepEqual(cabinetFromSchedules(null, 'x'), []);
});

test('bedtime uses the evening check with its own label; as-needed medicine has no check', () => {
    const saved = cabinetToSavedFields([
        medicine({ doses: [{ slot: 'dinner', scheduleId: 'd' }, { slot: 'bedtime', scheduleId: 'b' }], meal: 'before' }),
        medicine({ id: 'm2', name: '필요약', frequency: 'as_needed' }),
    ]);
    assert.deepEqual(saved.medicationSchedules.map(({ timing, timingLabel }) => [timing, timingLabel]), [['dinner', '저녁 식전'], ['dinner', '자기 전']]);
    assert.deepEqual(saved.medications, ['검수약', '필요약']);
    assert.deepEqual(readScheduleDetails(saved.medicationSchedules[1]), { timingLabel: '자기 전' });
    assert.deepEqual(readScheduleDetails({ timingLabel: 3, weekday: 9 }), {});
});

test('damaged saved values are repaired without inventing a supply', () => {
    const [item] = readMedicationCabinet({ iamfine: { medicationCabinet: [
        { id: 'x', name: ' 검수약 ', amount: -1, unit: '', weekday: 12, doses: [{ slot: 'noon' }, { slot: 'lunch' }, { slot: 'lunch' }], stock: { count: 'many', countedOn: '2026-02-30' } },
        { id: 'x', name: '중복' }, null, { name: '' },
    ] } });
    assert.deepEqual(item, { id: 'x', name: '검수약', purpose: '미분류', frequency: 'daily', weekday: 1, doses: [{ slot: 'lunch', scheduleId: 'x:lunch' }], meal: 'after', amount: 1, unit: '알', stock: null });
});

test('checks within one meal run before food, after food, then bedtime', () => {
    const labels = ['자기 전', '저녁 식후', undefined, '저녁 식전'];
    assert.deepEqual([...labels].sort((a, b) => doseOrder(a) - doseOrder(b)), ['저녁 식전', '저녁 식후', '자기 전', undefined]);
});

test('a saved schedule row reads the same as the medicine screen', () => {
    assert.equal(describeSchedule({ timing: 'dinner', timingLabel: '자기 전' }), '자기 전');
    assert.equal(describeSchedule({ timing: 'breakfast', timingLabel: '아침 식전', weekday: 1 }), '월요일마다 아침 식전');
    // Rows saved before meal relations existed only have the slot.
    assert.equal(describeSchedule({ timing: 'dinner' }), '저녁');
});

test('weekly medicine is counted in weeks, because the days until the next gap are not pills', () => {
    const weekly = medicine({ frequency: 'weekly', weekday: 1, stock: { count: 4, countedOn: '2026-12-07' } });
    const left = (today: string) => describeSupply(weekly, medicationSupply(weekly, today)!);
    assert.equal(left('2026-12-07'), '4주치 남았어요');
    assert.equal(left('2026-12-28'), '1주치 남았어요');
    assert.equal(left('2026-12-29'), '다 떨어졌어요');
    assert.equal(medicationSupply(weekly, '2026-12-29')?.status, 'empty');
    const two = medicine({ frequency: 'weekly', weekday: 1, amount: 2, stock: { count: 3, countedOn: '2026-12-07' } });
    assert.equal(describeSupply(two, medicationSupply(two, '2026-12-08')!), '다 떨어졌어요');
    const twiceThatDay = medicine({ frequency: 'weekly', weekday: 1, doses: [{ slot: 'breakfast', scheduleId: 'a' }, { slot: 'dinner', scheduleId: 'b' }], stock: { count: 4, countedOn: '2026-12-07' } });
    assert.equal(describeSupply(twiceThatDay, medicationSupply(twiceThatDay, '2026-12-07')!), '2주치 남았어요');

    assert.equal(describeSupply(medicine(), medicationSupply(medicine(), '2026-12-24')!), '7일치 남았어요');
    assert.equal(describeSupply(medicine(), medicationSupply(medicine(), '2027-01-10')!), '다 떨어졌어요');
});

test('only the doses due before the visit are missing', () => {
    const short = (item: CabinetMedication, today: string, visit: string) => describeShortage(item, medicationSupply(item, today)!, visit, today);
    const monday = medicine({ frequency: 'weekly', weekday: 1, stock: { count: 4, countedOn: '2026-12-07' } });
    assert.equal(short(monday, '2026-12-29', '2027-01-04'), '');
    assert.equal(short(monday, '2026-12-29', '2027-01-05'), '1주치 모자라요');
    assert.equal(short(monday, '2026-12-29', '2027-01-08'), '1주치 모자라요');
    assert.equal(short(monday, '2026-12-29', '2027-01-20'), '3주치 모자라요');
    // This one ran out a week ago; the next dose is due on Friday, January 1.
    const friday = medicine({ frequency: 'weekly', weekday: 5, stock: { count: 1, countedOn: '2026-12-11' } });
    assert.equal(short(friday, '2026-12-26', '2026-12-31'), '');
    assert.equal(short(friday, '2026-12-26', '2027-01-04'), '1주치 모자라요');
    assert.equal(short(friday, '2026-12-25', '2026-12-31'), '1주치 모자라요');

    assert.equal(short(medicine(), '2026-12-24', '2026-12-31'), '');
    assert.equal(short(medicine(), '2026-12-24', '2027-01-03'), '3일치 모자라요');
});

test('a medicine entered again after a lost answer is there once', () => {
    const arrived = medicine({ id: 'first', doses: [{ slot: 'breakfast', scheduleId: 'first:breakfast' }] });
    const again = medicine({ id: 'second', doses: [{ slot: 'breakfast', scheduleId: 'second:breakfast' }] });
    assert.deepEqual(addMedication([arrived], again, []), [arrived]);
    assert.deepEqual(addMedication([], again, []), [again]);
    const evening = { ...again, doses: [{ slot: 'dinner' as const, scheduleId: 'second:dinner' }] };
    assert.deepEqual(addMedication([arrived], evening, []), [arrived, evening]);
    // The list already shows the first one, so this is meant as a second.
    assert.deepEqual(addMedication([arrived], again, [arrived]), [arrived, again]);
});
