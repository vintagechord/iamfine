import assert from 'node:assert/strict';
import test from 'node:test';

const { collectChanges, createSerialLogSaveQueue, isEditableMedicationDate, withMedicationTaken } = await import(new URL('./medicationLog.ts', import.meta.url).href) as typeof import('./medicationLog');

test('medication dates accept yesterday and today but reject future and invalid dates', () => {
    assert.equal(isEditableMedicationDate('2026-09-08', '2026-09-09'), true);
    assert.equal(isEditableMedicationDate('2026-09-09', '2026-09-09'), true);
    assert.equal(isEditableMedicationDate('2026-09-10', '2026-09-09'), false);
    assert.equal(isEditableMedicationDate('2026-02-30', '2026-09-09'), false);
    assert.equal(isEditableMedicationDate('2026-9-9', '2026-09-09'), false);
});

test('explicit medication values are idempotent, preserve other meals and distinguish same-name schedules', () => {
    const log = { meals: { breakfast: ['기록한 음식'] }, memo: '메모', medicationTakenIds: ['same-drug-evening'] };
    const checked = withMedicationTaken(log, 'same-drug-morning', true);
    assert.deepEqual(checked.medicationTakenIds, ['same-drug-evening', 'same-drug-morning']);
    assert.deepEqual(withMedicationTaken(checked, 'same-drug-morning', true), checked);
    const unchecked = withMedicationTaken(checked, 'same-drug-morning', false);
    assert.deepEqual(unchecked, log);
    assert.equal(checked.meals, log.meals);
    assert.deepEqual(log.medicationTakenIds, ['same-drug-evening']);
});

test('automatic, medication and manual saves run in order and read the latest state when their turn starts', async () => {
    const queue = createSerialLogSaveQueue();
    const order: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let latest = 'old';
    const automatic = queue.enqueue(async () => { order.push('auto-start'); await gate; order.push('auto-end'); });
    const medication = queue.enqueue(async () => { order.push(`med-${latest}`); latest = 'checked'; });
    const manual = queue.enqueue(async () => { order.push(`manual-${latest}`); });
    await Promise.resolve();
    assert.deepEqual(order, ['auto-start']);
    latest = 'new';
    release();
    await Promise.all([automatic, medication, manual]);
    assert.deepEqual(order, ['auto-start', 'auto-end', 'med-new', 'manual-checked']);
});

test('a failed save does not block a retry or let a queued stale-account task write', async () => {
    const queue = createSerialLogSaveQueue();
    let account = 'a';
    let writes = 0;
    const failure = queue.enqueue(async () => { throw new Error('offline'); });
    const oldAccount = queue.enqueue(async () => { if (account === 'a') writes += 1; });
    account = 'b';
    await assert.rejects(failure, /offline/);
    await oldAccount;
    await queue.enqueue(async () => { if (account === 'b') writes += 1; });
    assert.equal(writes, 1);
});

test('changes made while a save is running go together with the next one, each owner on its own', async () => {
    const queue = createSerialLogSaveQueue();
    const releases: Array<() => void> = [];
    const saves: string[] = [];
    const save = collectChanges(queue, async (owner: string, changes: string[]) => {
        saves.push(`${owner}:${changes.join('+')}`);
        await new Promise<void>((resolve) => { releases.push(resolve); });
        return changes.length;
    });
    const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
    const first = save('a', '1');
    await settle();
    const together = [save('a', '2'), save('a', '3')];
    const other = save('b', '4');
    await settle();
    assert.deepEqual(saves, ['a:1']);
    releases[0]();
    await settle();
    // The one that is being saved takes no more changes.
    const late = save('a', '5');
    assert.deepEqual(saves, ['a:1', 'a:2+3']);
    for (const index of [1, 2, 3]) { releases[index](); await settle(); }
    assert.deepEqual(saves, ['a:1', 'a:2+3', 'b:4', 'a:5']);
    assert.deepEqual(await Promise.all([first, ...together, other, late]), [1, 2, 2, 1, 1]);
});

test('a failed joint save is told to each change in it and does not block the next one', async () => {
    const queue = createSerialLogSaveQueue();
    let online = false;
    const save = collectChanges(queue, async (owner: string, changes: string[]) => {
        if (!online) throw new Error('offline');
        return `${owner}:${changes.join('+')}`;
    });
    const results = await Promise.allSettled([save('a', '1'), save('a', '2')]);
    assert.deepEqual(results.map(({ status }) => status), ['rejected', 'rejected']);
    online = true;
    assert.equal(await save('a', '3'), 'a:3');
});
