import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

const { changeActiveStage, forgetReleased, settleActiveStage, STAGE_GONE } = await import(new URL('./treatmentStages.ts', import.meta.url).href) as typeof import('./treatmentStages');

type Row = { id: string; user_id: string; status: string; stage_order: number };
type Failure = number | 'answer lost' | 'arrives late' | null;

/** The real query builder against a small in-memory stand-in for the treatment_stages table. */
function openTable(rows: Row[], failOn: (request: { method: string; body: Record<string, unknown> }) => Failure = () => null) {
    const sent: Array<Record<string, unknown>> = [];
    const client = createClient('http://localhost:1', 'test-key', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
            fetch: async (input, init) => {
                const url = new URL(String(input));
                const method = init?.method ?? 'GET';
                const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
                const failure = failOn({ method, body });
                if (method !== 'GET') sent.push(body);
                if (typeof failure === 'number') return Response.json({ code: failure === 409 ? '23505' : 'XX000', message: 'injected' }, { status: failure });
                const matches = rows.filter((row) => [...url.searchParams].every(([column, filter]) => {
                    const value = String(row[column as keyof Row] ?? '');
                    if (filter.startsWith('eq.')) return value === filter.slice(3);
                    if (filter.startsWith('in.(')) return filter.slice(4, -1).split(',').includes(value);
                    return true;
                }));
                const apply = () => {
                    if (method === 'POST') rows.push(body as Row);
                    else matches.forEach((row) => Object.assign(row, body));
                };
                if (failure === 'arrives late') setTimeout(apply, 5);
                else apply();
                if (failure) throw new TypeError('Failed to fetch');
                return Response.json(matches);
            },
        },
    });
    return { client, sent, active: () => rows.filter((row) => row.status === 'active').map((row) => row.id) };
}

const stages = (): Row[] => [
    { id: 'first', user_id: 'user-a', status: 'active', stage_order: 1 },
    { id: 'second', user_id: 'user-a', status: 'planned', stage_order: 2 },
    { id: 'other-person', user_id: 'user-b', status: 'active', stage_order: 1 },
];

test('새 단계가 진행중이 되면 이전 진행중 단계만 예정으로 바뀐다', async () => {
    const { client, active } = openTable(stages());
    const { error } = await changeActiveStage(client, 'user-a', () => client.from('treatment_stages').update({ status: 'active' }).eq('id', 'second'));
    assert.equal(error, null);
    assert.deepEqual(active(), ['second', 'other-person']);
});

test('새 단계를 저장하지 못하면 원래 진행중 단계를 되돌리고 오류를 알린다', async () => {
    const { client, active } = openTable(stages(), ({ method, body }) => method === 'PATCH' && body.stage_order === 1 ? 409 : null);
    const { error } = await changeActiveStage(client, 'user-a', () => client.from('treatment_stages').update({ status: 'active', stage_order: 1 }).eq('id', 'second'));
    assert.equal(error?.code, '23505');
    assert.deepEqual(active(), ['first', 'other-person']);
});

test('이전 단계를 바꾸지 못하면 새 단계는 저장하지 않는다', async () => {
    const { client, active } = openTable(stages(), ({ body }) => body.status === 'planned' ? 500 : null);
    let applied = false;
    const { error } = await changeActiveStage(client, 'user-a', () => { applied = true; return client.from('treatment_stages').update({ status: 'active' }).eq('id', 'second'); });
    assert.ok(error);
    assert.equal(applied, false);
    assert.deepEqual(active(), ['first', 'other-person']);
});

test('진행중 단계가 없던 사람도 새 단계를 진행중으로 만들 수 있다', async () => {
    const { client, active } = openTable([{ id: 'only', user_id: 'user-a', status: 'planned', stage_order: 1 }]);
    const { error } = await changeActiveStage(client, 'user-a', () => client.from('treatment_stages').update({ status: 'active' }).eq('id', 'only'));
    assert.equal(error, null);
    assert.deepEqual(active(), ['only']);
});

const pauses = [0, 1, 20];
const toActive = ({ method, body }: { method: string; body: Record<string, unknown> }) => method !== 'GET' && body.status === 'active';

test('저장은 됐는데 응답만 끊기거나 늦게 도착해도 진행중 단계는 하나다', async () => {
    for (const failure of ['answer lost', 'arrives late'] as const) {
        const { client, active } = openTable(stages(), (request) => toActive(request) ? failure : null);
        const save = () => client.from('treatment_stages').update({ status: 'active' }).eq('id', 'second');
        const { error } = await changeActiveStage(client, 'user-a', save, 'second', pauses);
        assert.equal(error, null, failure);
        assert.deepEqual(active(), ['second', 'other-person'], failure);
    }
});

test('끊긴 추가 요청을 브라우저가 다시 보내 이미 있다는 답을 받아도 진행중 단계는 하나다', async () => {
    const rows = stages();
    const { client, active } = openTable(rows);
    const insertTwice = async () => {
        rows.push({ id: 'new', user_id: 'user-a', status: 'active', stage_order: 3 });
        return { error: { code: '23505', message: 'duplicate key value' } };
    };
    // The caller finds the new stage in the list; this only must not bring the old one back.
    assert.equal((await changeActiveStage(client, 'user-a', insertTwice, undefined, pauses)).error?.code, '23505');
    assert.deepEqual(active(), ['other-person', 'new']);
});

test('이전 단계를 내린 응답이 끊겨도 진행중 단계가 사라지지 않는다', async () => {
    for (const failure of ['answer lost', 'arrives late'] as const) {
        const { client, active } = openTable(stages(), ({ body }) => body.status === 'planned' ? failure : null);
        const save = () => client.from('treatment_stages').update({ status: 'active' }).eq('id', 'second');
        const { error } = await changeActiveStage(client, 'user-a', save, 'second', pauses);
        assert.ok(error, failure);
        assert.deepEqual(active(), ['first', 'other-person'], failure);
    }
});

test('이미 진행중인 단계를 다시 저장할 때는 그 단계를 내리지 않는다', async () => {
    const { client, active, sent } = openTable(stages(), (request) => toActive(request) ? 500 : null);
    const save = () => client.from('treatment_stages').update({ status: 'active' }).eq('id', 'first');
    assert.ok((await changeActiveStage(client, 'user-a', save, 'first', pauses)).error);
    assert.deepEqual(active(), ['first', 'other-person']);
    assert.equal(sent.length, 1);
});

test('그사이 지워진 단계를 진행중으로 바꾸려 하면 원래 단계가 진행중으로 남는다', async () => {
    const { client, active } = openTable(stages());
    const { error } = await changeActiveStage(client, 'user-a', async () => ({ error: STAGE_GONE }), 'gone', pauses);
    assert.equal(error, STAGE_GONE);
    assert.deepEqual(active(), ['first', 'other-person']);
});

test('저장됐는지 끝내 알 수 없었어도 연결이 돌아오면 진행중 단계는 하나다', async () => {
    let reads = 0;
    const { client, active } = openTable(stages(), (request) => {
        if (toActive(request) && request.body.stage_order === 3) return 'answer lost';
        if (request.method !== 'GET') return null;
        reads += 1;
        return reads >= 2 && reads <= 4 ? 503 : null;
    });
    const insert = () => client.from('treatment_stages').insert({ id: 'new', user_id: 'user-a', status: 'active', stage_order: 3 });
    // The caller finds the new stage in the list and tells that it was added.
    assert.ok((await changeActiveStage(client, 'user-a', insert, undefined, pauses)).error);
    assert.deepEqual(active(), ['other-person', 'new']);
});

const device = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => device.get(key) ?? null,
    setItem: (key: string, value: string) => { device.set(key, value); },
    removeItem: (key: string) => { device.delete(key); },
} });

/** Release the active stage, then lose the connection before the new one is saved. */
async function cutOff() {
    let offline = false;
    const table = openTable(stages(), ({ body }) => {
        if (offline) return 503;
        offline = body.status === 'planned';
        return null;
    });
    const { error } = await changeActiveStage(table.client, 'user-a', () => table.client.from('treatment_stages').update({ status: 'active' }).eq('id', 'second'), 'second', [0]);
    assert.ok(error);
    assert.deepEqual(table.active(), ['other-person']);
    offline = false;
    return table;
}

test('바꾸던 중에 끊겨 진행중 단계가 없어졌으면 다음에 읽기 전에 되돌린다', async () => {
    const { client, sent, active } = await cutOff();
    await settleActiveStage(client, 'user-a', [0]);
    assert.deepEqual(active(), ['first', 'other-person']);
    const requests = sent.length;
    await settleActiveStage(client, 'user-a', [0]);
    assert.equal(sent.length, requests);
});

test('바꾸던 중에 앱을 닫아도 다시 열면 이전 단계가 진행중이다', async () => {
    const { client, active } = openTable(stages());
    void changeActiveStage(client, 'user-a', () => new Promise(() => {}), 'second');
    while (active().includes('first')) await new Promise((resolve) => setTimeout(resolve, 1));
    const reopened = await import(new URL('./treatmentStages.ts?reopened', import.meta.url).href) as typeof import('./treatmentStages');
    await reopened.settleActiveStage(client, 'user-a', [0]);
    assert.deepEqual(active(), ['first', 'other-person']);
});

test('앱을 다시 연 뒤에 새 단계가 늦게 저장돼도 진행중 단계는 하나다', async () => {
    const { client, active } = openTable(stages());
    void changeActiveStage(client, 'user-a', async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return client.from('treatment_stages').update({ status: 'active' }).eq('id', 'second');
    }, 'second');
    while (active().includes('first')) await new Promise((resolve) => setTimeout(resolve, 1));
    const reopened = await import(new URL('./treatmentStages.ts?late', import.meta.url).href) as typeof import('./treatmentStages');
    await reopened.settleActiveStage(client, 'user-a', pauses.map((pause) => pause * 2));
    assert.deepEqual(active(), ['second', 'other-person']);
});

test('끊긴 뒤 이전 단계를 직접 예정으로 바꿨으면 되돌리지 않는다', async () => {
    const { client, active } = await cutOff();
    forgetReleased('user-a', 'first');
    await settleActiveStage(client, 'user-a', [0]);
    assert.deepEqual(active(), ['other-person']);
});

test('그사이 다른 단계가 진행중이 됐거나 이전 단계를 끝냈으면 그대로 둔다', async () => {
    for (const [id, status, expected] of [['second', 'active', ['second', 'other-person']], ['first', 'completed', ['other-person']]] as const) {
        const { client, active } = await cutOff();
        await client.from('treatment_stages').update({ status }).eq('id', id);
        await settleActiveStage(client, 'user-a', [0]);
        assert.deepEqual(active(), expected);
    }
});

test('바꾸는 중에 다른 화면을 열면 끝난 뒤에 읽는다', async () => {
    const { client, active } = openTable(stages());
    void changeActiveStage(client, 'user-a', async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return client.from('treatment_stages').update({ status: 'active' }).eq('id', 'second');
    }, 'second');
    await settleActiveStage(client, 'user-a');
    assert.deepEqual(active(), ['second', 'other-person']);
});
