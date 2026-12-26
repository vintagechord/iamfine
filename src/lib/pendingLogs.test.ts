import assert from 'node:assert/strict';
import test from 'node:test';
import type { PendingLog } from './pendingLogs';

const { clearPendingLogs, getPendingLogsKey, isNewerThanServer, joinPendingLog, keepPendingLogs, lastChangedAt, readPendingLogs, sendPendingLogs } = await import(new URL('./pendingLogs.ts', import.meta.url).href) as typeof import('./pendingLogs');

function memoryStorage(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
        removeItem: (key: string) => { values.delete(key); },
    };
}

const fullStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {},
};

test('올리지 못한 기록은 날짜별로 남아 다시 읽을 수 있다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '점심' } } }, [], '2026-12-25T03:00:00.000Z');
    assert.deepEqual(readPendingLogs(storage, 'user-a'), {
        '2026-12-25': { log: { memo: '점심' }, editedAt: '2026-12-25T03:00:00.000Z' },
    });
});

test('다른 계정의 기록과 섞이지 않는다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: 'A' } } }, [], '2026-12-25T03:00:00.000Z');
    assert.deepEqual(readPendingLogs(storage, 'user-b'), {});
});

test('같은 내용을 다시 보관해도 처음 고친 시각을 지킨다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '점심' } } }, [], '2026-12-25T03:00:00.000Z');
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '점심' } } }, [], '2026-12-26T09:00:00.000Z');
    assert.equal(readPendingLogs(storage, 'user-a')['2026-12-25'].editedAt, '2026-12-25T03:00:00.000Z');
});

test('내용이 바뀌면 고친 시각도 새로 적는다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '점심' } } }, [], '2026-12-25T03:00:00.000Z');
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '저녁' } } }, [], '2026-12-25T09:00:00.000Z');
    assert.deepEqual(readPendingLogs(storage, 'user-a')['2026-12-25'], { log: { memo: '저녁' }, editedAt: '2026-12-25T09:00:00.000Z' });
});

test('체크를 되돌려 서버와 같아진 날짜는 남기지 않고 다른 날짜는 지킨다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-24': { log: { memo: '어제' } }, '2026-12-25': { log: { memo: '오늘' } } }, [], '2026-12-25T03:00:00.000Z');
    keepPendingLogs(storage, 'user-a', {}, ['2026-12-25'], '2026-12-25T03:00:01.000Z');
    assert.deepEqual(Object.keys(readPendingLogs(storage, 'user-a')), ['2026-12-24']);
});

test('저장이 확인된 내용만 지우고, 저장하는 동안 더 고친 내용은 남긴다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-24': { log: { memo: '어제' } }, '2026-12-25': { log: { memo: '저장 뒤 더 고침' } } }, [], '2026-12-25T03:00:00.000Z');
    clearPendingLogs(storage, 'user-a', { '2026-12-24': { memo: '어제' }, '2026-12-25': { memo: '저장한 내용' } });
    assert.deepEqual(Object.keys(readPendingLogs(storage, 'user-a')), ['2026-12-25']);
});

test('남은 기록이 없으면 저장 공간을 비운다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '오늘' } } }, [], '2026-12-25T03:00:00.000Z');
    clearPendingLogs(storage, 'user-a', { '2026-12-25': { memo: '오늘' } });
    assert.equal(storage.getItem(getPendingLogsKey('user-a')), null);
});

test('깨진 값과 잘못된 날짜는 건너뛴다', () => {
    const key = getPendingLogsKey('user-a');
    assert.deepEqual(readPendingLogs(memoryStorage({ [key]: '{잘못된' }), 'user-a'), {});
    assert.deepEqual(readPendingLogs(memoryStorage({ [key]: JSON.stringify([1, 2]) }), 'user-a'), {});
    const mixed = JSON.stringify({
        '2026-12-25': { log: { memo: '오늘' }, editedAt: '2026-12-25T03:00:00.000Z' },
        '12월 25일': { log: { memo: '날짜 아님' }, editedAt: '2026-12-25T03:00:00.000Z' },
        '2026-12-24': { log: null, editedAt: '2026-12-25T03:00:00.000Z' },
        '2026-12-23': { log: { memo: '시각 없음' } },
    });
    assert.deepEqual(Object.keys(readPendingLogs(memoryStorage({ [key]: mixed }), 'user-a')), ['2026-12-25']);
});

test('저장 공간이 가득 차면 보관하지 못했다고 알린다', () => {
    assert.equal(keepPendingLogs(fullStorage, 'user-a', { '2026-12-25': { log: { memo: '오늘' } } }, [], '2026-12-25T03:00:00.000Z'), false);
    assert.equal(keepPendingLogs(memoryStorage(), 'user-a', { '2026-12-25': { log: { memo: '오늘' } } }, [], '2026-12-25T03:00:00.000Z'), true);
});

test('서버 기록이 없거나 더 오래됐으면 기기에 남은 기록을 쓴다', () => {
    const pending = { log: { memo: '기기' }, editedAt: '2026-12-25T03:00:00.000Z' };
    assert.equal(isNewerThanServer(pending, undefined), true);
    assert.equal(isNewerThanServer(pending, '알 수 없음'), true);
    assert.equal(isNewerThanServer(pending, '2026-12-25T02:59:59.000+00:00'), true);
    assert.equal(isNewerThanServer(pending, '2026-12-25T03:00:00+00:00'), true);
});

test('다른 기기에서 나중에 저장한 기록은 덮어쓰지 않는다', () => {
    const pending = { log: { memo: '기기' }, editedAt: '2026-12-25T03:00:00.000Z' };
    assert.equal(isNewerThanServer(pending, '2026-12-25T03:00:01+00:00'), false);
    assert.equal(isNewerThanServer(pending, '2026-12-25T12:00:01+09:00'), false);
});

test('화면을 떠날 때 남은 기록을 모두 보내고, 확인되면 기기에서 지운다', async () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-24': { log: { memo: '어제' } }, '2026-12-25': { log: { memo: '오늘' } } }, [], '2026-12-25T03:00:00.000Z');
    const requests: unknown[] = [];
    await sendPendingLogs(storage, 'user-a', async (pending) => { requests.push(pending); return true; });
    assert.deepEqual(requests, [{
        '2026-12-24': { log: { memo: '어제' }, editedAt: '2026-12-25T03:00:00.000Z' },
        '2026-12-25': { log: { memo: '오늘' }, editedAt: '2026-12-25T03:00:00.000Z' },
    }]);
    assert.deepEqual(readPendingLogs(storage, 'user-a'), {});
});

test('고치기 시작할 때 서버에 있던 내용을 함께 보관한다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-24': { log: { memo: '첫 기록' } }, '2026-12-25': { log: { memo: '고침' }, before: { memo: '서버' } } }, [], '2026-12-25T03:00:00.000Z');
    assert.deepEqual(readPendingLogs(storage, 'user-a'), {
        '2026-12-24': { log: { memo: '첫 기록' }, editedAt: '2026-12-25T03:00:00.000Z' },
        '2026-12-25': { log: { memo: '고침' }, before: { memo: '서버' }, editedAt: '2026-12-25T03:00:00.000Z' },
    });
});

test('못 보낸 기록과 그사이 다른 기기에서 저장한 기록을 끼니별로 합친다', () => {
    const day = (breakfast: boolean, dinner: boolean, memo = '') => ({
        meals: { breakfast: [{ name: '죽', eaten: breakfast }], lunch: [], dinner: [{ name: '국', eaten: dinner }], snack: [] }, memo, medicationTakenIds: [] as string[],
    });
    const editedAt = '2026-12-25T03:00:00.000Z';
    const [earlier, later] = ['2026-12-25T02:00:00+00:00', '2026-12-25T04:00:00+00:00'];
    for (const savedAt of [earlier, later]) {
        for (const before of [day(false, false), undefined]) {
            assert.deepEqual(joinPendingLog({ log: day(true, false), before, editedAt }, day(false, true, '산책'), savedAt), day(true, true, '산책'), `${savedAt} ${Boolean(before)}`);
        }
    }
    // Both changed breakfast: the later one stays.
    const here = { ...day(true, false), meals: { ...day(true, false).meals, breakfast: [{ name: '죽', eaten: false, notEaten: true }] } };
    const there = day(true, false);
    assert.deepEqual(joinPendingLog({ log: here, before: day(false, false), editedAt }, there, earlier).meals.breakfast, here.meals.breakfast);
    assert.deepEqual(joinPendingLog({ log: here, before: day(false, false), editedAt }, there, later).meals.breakfast, there.meals.breakfast);
});

test('보냈지만 답을 받지 못한 기록이 서버에 있으면, 그 뒤에 취소한 것이 이긴다', () => {
    const day = (breakfast: boolean, dinner = false) => ({
        meals: { breakfast: [{ name: '죽', eaten: breakfast }], lunch: [], dinner: [{ name: '국', eaten: dinner }], snack: [] }, memo: '', medicationTakenIds: [] as string[],
    });
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: day(false), sent: day(true) } }, [], '2026-12-25T03:00:00.000Z');
    const pending = readPendingLogs(storage, 'user-a')['2026-12-25'] as PendingLog<ReturnType<typeof day>>;
    assert.deepEqual(pending, { log: day(false), sent: day(true), editedAt: '2026-12-25T03:00:00.000Z' });
    assert.deepEqual(joinPendingLog(pending, day(true), '2026-12-25T02:59:00+00:00'), day(false), 'it had arrived');
    assert.deepEqual(joinPendingLog(pending, day(false, true), '2026-12-25T02:59:00+00:00'), day(false, true), 'it had not, and dinner came from another device');
    const more = { ...pending, log: day(true, true) };
    assert.deepEqual(joinPendingLog(more, day(false), '2026-12-25T02:00:00+00:00'), day(true, true), 'what did not arrive is still sent');
});

test('보냈지만 답을 받지 못한 끼니는, 그사이 다른 기기가 다른 끼니를 고쳤어도 그 뒤에 여기서 고친 것이 이긴다', () => {
    const day = (breakfast: string[], dinner: string[], ...medicationTakenIds: string[]) => ({
        meals: { breakfast: breakfast.map((name) => ({ name, eaten: true })), lunch: [], dinner: dinner.map((name) => ({ name, eaten: true })), snack: [] }, memo: '', medicationTakenIds,
    });
    const editedAt = '2026-12-25T03:00:00.000Z';
    for (const before of [undefined, day([], [])]) {
        for (const savedAt of ['2026-12-25T02:00:00+00:00', '2026-12-25T04:00:00+00:00']) {
            const pending = { before, sent: day(['죽'], []), editedAt };
            assert.deepEqual(joinPendingLog({ ...pending, log: day(['국'], []) }, day(['죽'], ['나물']), savedAt), day(['국'], ['나물']), `${Boolean(before)} ${savedAt}`);
            assert.deepEqual(joinPendingLog({ ...pending, log: day([], []) }, day(['죽'], ['나물']), savedAt), day([], ['나물']), 'taken back');
        }
    }
    // Another device changed the same meal after all: the later one stays.
    const both = { before: day([], []), sent: day(['죽'], []), log: day(['국'], []), editedAt };
    assert.deepEqual(joinPendingLog(both, day(['빵'], []), '2026-12-25T02:00:00+00:00'), day(['국'], []));
    assert.deepEqual(joinPendingLog(both, day(['빵'], []), '2026-12-25T04:00:00+00:00'), day(['빵'], []));
});

test('보냈지만 답을 받지 못한 약 체크도 약마다 따로 본다', () => {
    const day = (...medicationTakenIds: string[]) => ({ meals: { breakfast: [], lunch: [], dinner: [], snack: [] }, memo: '', medicationTakenIds });
    const join = (pending: Omit<PendingLog<ReturnType<typeof day>>, 'editedAt'>, server: ReturnType<typeof day>) =>
        joinPendingLog({ ...pending, editedAt: '2026-12-25T03:00:00.000Z' }, server, '2026-12-25T04:00:00+00:00').medicationTakenIds;
    assert.deepEqual(join({ log: day('m1'), sent: day('m1') }, day('m1')), ['m1'], 'the first check of a day arrived');
    assert.deepEqual(join({ log: day('m1', 'm2'), before: day(), sent: day('m1') }, day('m1')), ['m1', 'm2'], 'one arrived, the other did not');
    assert.deepEqual(join({ log: day(), before: day(), sent: day('m1') }, day('m1', 'm2')), ['m2'], 'taken back here, another medicine checked elsewhere');
    assert.deepEqual(join({ log: day(), before: day('m1'), sent: day() }, day('m1', 'm2')), ['m2'], 'taking it back did not arrive');
});

test('보낼 기록이 없으면 요청하지 않는다', async () => {
    let requests = 0;
    await sendPendingLogs(memoryStorage(), 'user-a', async () => { requests += 1; return true; });
    assert.equal(requests, 0);
});

test('보내지 못했거나 보내는 중에 더 고친 기록은 기기에 남긴다', async () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '오늘' } } }, [], '2026-12-25T03:00:00.000Z');
    await sendPendingLogs(storage, 'user-a', async () => false);
    assert.deepEqual(readPendingLogs(storage, 'user-a')['2026-12-25'].log, { memo: '오늘' });
    await sendPendingLogs(storage, 'user-a', async () => {
        keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '더 고침' } } }, [], '2026-12-25T03:00:05.000Z');
        return true;
    });
    assert.deepEqual(readPendingLogs(storage, 'user-a')['2026-12-25'].log, { memo: '더 고침' });
});

test('늦게 올린 기록에는 올린 시각이 아니라 고친 시각을 적는다', () => {
    assert.equal(lastChangedAt('2026-12-25T09:01:00.000Z', '2026-12-25T08:00:00+00:00'), '2026-12-25T09:01:00.000Z');
    assert.equal(lastChangedAt('2026-12-25T09:01:00.000Z', undefined), '2026-12-25T09:01:00.000Z');
});

test('계정의 기록이 더 나중 것이면 그 시각을 앞당기지 않는다', () => {
    assert.equal(lastChangedAt('2026-12-25T09:01:00.000Z', '2026-12-25T09:11:00+00:00'), '2026-12-25T09:11:00+00:00');
});

test('내용이 그대로여도 계정이 가진 내용이 바뀌면 그것을 기준으로 삼는다', () => {
    const storage = memoryStorage();
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '점심' } } }, [], '2026-12-25T03:00:00.000Z');
    keepPendingLogs(storage, 'user-a', { '2026-12-25': { log: { memo: '점심' }, before: { memo: '아침' } } }, [], '2026-12-25T09:00:00.000Z');
    assert.deepEqual(readPendingLogs(storage, 'user-a')['2026-12-25'], {
        log: { memo: '점심' }, before: { memo: '아침' }, editedAt: '2026-12-25T03:00:00.000Z',
    });
});
