import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

const { fetchWithLimit } = await import(new URL('./limitedFetch.ts', import.meta.url).href) as typeof import('./limitedFetch');

const KEY = 'login';
const REFRESH_URL = 'http://localhost:1/auth/v1/token?grant_type=refresh_token';

test('a login that ran out survives a server fault while it is being renewed', async (context) => {
    for (const [status, isKept] of [[500, true], [429, true], [521, true], [400, false]] as const) {
        const stored = new Map([[KEY, JSON.stringify({ access_token: 'old', refresh_token: 'renew-me', expires_at: 1, expires_in: 3600, token_type: 'bearer', user: { id: 'user-a' } })]]);
        context.mock.method(globalThis, 'fetch', async () => Response.json({ msg: 'injected' }, { status }));
        context.mock.method(console, 'error', () => {});
        // The auth client waits longer and longer before it asks again.
        context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
        const client = createClient('http://localhost:1', 'test-key', {
            global: { fetch: fetchWithLimit },
            auth: {
                storageKey: KEY, autoRefreshToken: false, detectSessionInUrl: false,
                storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: (key) => { stored.delete(key); } },
            },
        });
        let isDone = false;
        const answer = client.auth.getSession().finally(() => { isDone = true; });
        while (!isDone) {
            context.mock.timers.tick(1000);
            await new Promise((resolve) => setImmediate(resolve));
        }
        const { data, error } = await answer;
        assert.equal(data.session, null, String(status));
        assert.ok(error, String(status));
        assert.equal(stored.has(KEY), isKept, String(status));
        context.mock.timers.reset();
        context.mock.restoreAll();
    }
});

test('other answers arrive unchanged, also on phones without AbortSignal.timeout', async (context) => {
    context.mock.method(globalThis, 'fetch', async (_input: unknown, init: RequestInit) => Response.json({ hasLimit: Boolean(init.signal) }, { status: 500 }));
    const answer = await fetchWithLimit('http://localhost:1/auth/v1/user');
    assert.equal(answer.status, 500);
    assert.deepEqual(await answer.json(), { hasLimit: true });

    const timeout = AbortSignal.timeout;
    context.after(() => { AbortSignal.timeout = timeout; });
    Reflect.deleteProperty(AbortSignal, 'timeout');
    assert.deepEqual(await (await fetchWithLimit('http://localhost:1/rest/v1/profiles')).json(), { hasLimit: false });
    assert.equal((await fetchWithLimit(REFRESH_URL)).status, 503);
});
