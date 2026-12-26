import assert from 'node:assert/strict';
import test from 'node:test';

const { applyChange, changedFields, forgetChanges } = await import(new URL('./changedFields.ts', import.meta.url).href) as typeof import('./changedFields');

const shown = { time: '10:00', place: '가나내과', slots: ['아침'], note: undefined };

test('화면에서 바꾼 항목만 고른다', () => {
    assert.deepEqual(changedFields({ time: '14:00', place: '가나내과', slots: ['아침'], note: null }, shown, new Set()), { time: '14:00' });
    assert.deepEqual(changedFields({ ...shown, slots: ['아침', '저녁'] }, shown, new Set()), { slots: ['아침', '저녁'] });
    assert.deepEqual(changedFields({ ...shown }, shown, new Set()), {});
});

test('한 번 보낸 항목은 처음 값으로 되돌려도 다시 보낸다', () => {
    const sent = new Set<string>();
    changedFields({ ...shown, time: '14:00' }, shown, sent);
    assert.deepEqual(changedFields({ ...shown, place: '다라내과' }, shown, sent), { time: '10:00', place: '다라내과' });
    assert.deepEqual(changedFields({ ...shown }, shown, sent), { time: '10:00', place: '가나내과' });
});

type Entry = { count: number; time: string; place: string };
const listed: Entry = { count: 5, time: '10:00', place: '가나내과' };
const add = (added: number) => (before: Entry) => ({ count: before.count + added });

test('실패했다고 알린 저장이 계정에 들어가 있어도 두 번 더하지 않는다', () => {
    const sent = new Map();
    const arrived = applyChange(listed, listed, add(30), sent);
    assert.equal(arrived.count, 35);
    // The second try does not arrive, so the account still holds the first one at the third.
    assert.equal(applyChange(listed, arrived, add(28), sent).count, 33);
    assert.equal(applyChange(listed, arrived, add(28), sent).count, 33);
});

test('실패했다고 알린 값은 바꾸지 않은 항목에 남지 않는다', () => {
    const sent = new Map();
    const arrived = applyChange(listed, listed, () => ({ time: '14:00' }), sent);
    assert.deepEqual(applyChange(listed, arrived, () => ({ place: '다라내과' }), sent), { ...listed, place: '다라내과' });
});

test('그사이 다른 기기가 바꾼 값은 그대로 둔다', () => {
    const sent = new Map();
    const arrived = applyChange(listed, listed, add(30), sent);
    const byOthers = { ...arrived, time: '15:30' };
    assert.deepEqual(applyChange(listed, byOthers, add(30), sent), { ...listed, count: 35, time: '15:30' });
    assert.equal(applyChange(listed, { ...byOthers, count: 20 }, add(30), sent).count, 50);
});

test('목록이 예전 값을 보여 주는 동안에는 다시 읽은 목록이어도 두 번 더하지 않는다', () => {
    const sent = new Map();
    const arrived = applyChange(listed, listed, add(30), sent);
    // The same entry read again, or shown in another list, is another object.
    const { place, ...rest } = listed;
    assert.equal(applyChange({ place, ...rest }, arrived, add(30), sent).count, 35);
});

test('다시 읽은 목록이 새 값을 보여 주면 그 값에서 센다', () => {
    const sent = new Map();
    const arrived = applyChange(listed, listed, add(30), sent);
    assert.equal(applyChange({ ...arrived }, arrived, add(30), sent).count, 65);
});

test('바꾸지 않고 읽으면 실패했다고 알린 값만 빠진다', () => {
    const sent = new Map();
    const arrived = applyChange(listed, listed, () => ({ time: '14:00' }), sent);
    assert.deepEqual(applyChange(listed, { ...arrived, place: '다라내과' }, () => ({}), sent), { ...listed, place: '다라내과' });
});

test('저장됐다고 알린 변경은 잊어서, 다음 변경이 그 값을 되돌리지 않는다', () => {
    const sent = new Map();
    const saved = applyChange(listed, listed, add(30), sent);
    forgetChanges({ ...listed }, sent);
    assert.deepEqual(applyChange(listed, saved, () => ({ place: '다라내과' }), sent), { ...saved, place: '다라내과' });
    assert.equal(applyChange(listed, saved, add(30), new Map()).count, 65);
});
