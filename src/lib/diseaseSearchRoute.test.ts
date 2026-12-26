import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import type { NextRequest as NextRequestType } from 'next/server';

const { NextRequest, NextResponse } = createRequire(import.meta.url)('next/server') as typeof import('next/server');
const compiledRoute = transpileModule(readFileSync(new URL('../app/api/diseases/search/route.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
}).outputText;
type Route = { GET: (request: NextRequestType) => Promise<Response> };

// Load the actual route with an isolated upstream; only the classification server is stood in for.
async function search(query: string, upstream: (key: string) => Response | Promise<Response>) {
    const route = {} as Route;
    runInNewContext(compiledRoute, {
        exports: route, URLSearchParams, AbortController, setTimeout, clearTimeout,
        fetch: async (_url: string, init: RequestInit) => upstream(new URLSearchParams(String(init.body)).get('SEARCH_KEY') ?? ''),
        require: (name: string) => {
            if (name === 'next/server') return { NextResponse };
            throw new Error(`Unexpected route dependency: ${name}`);
        },
    });
    const response = await route.GET(new NextRequest(`http://localhost/api/diseases/search?q=${encodeURIComponent(query)}`));
    return { status: response.status, items: (await response.json()).items as Array<{ name: string; aliases: string[] }> };
}

const rows = (...entries: Array<[string, string, string]>) => new Response(JSON.stringify(
    entries.map(([strCategoryCode, strCategoryCodeName, strCategoryCodeEnglishName]) => ({ strCategoryCode, strCategoryCodeName, strCategoryCodeEnglishName }))
));

test('disease search never lists the typed word as another name of a different disease', async () => {
    const { status, items } = await search('고혈압', () => rows(
        ['I67.4', '고혈압성 뇌병증', 'Hypertensive encephalopathy'], ['I10', '본태성(원발성) 고혈압', 'Essential(primary) hypertension']
    ));
    assert.equal(status, 200);
    assert.equal(items.length, 2);
    for (const item of items) assert.ok(!item.aliases.includes('고혈압'), `${item.name}: ${item.aliases.join(', ')}`);

    const hemorrhage = await search('뇌출혈', (key) => key === '뇌내출혈' ? rows(['I61', '뇌내출혈', 'Intracerebral haemorrhage']) : rows());
    assert.deepEqual(hemorrhage.items.map(({ name, aliases }) => [name, aliases]), [['뇌내출혈', ['Intracerebral haemorrhage']]]);
});

test('disease search tells an outage apart from a word that matches nothing', async () => {
    assert.deepEqual(await search('없는병이름', () => rows()), { status: 200, items: [] });
    for (const broken of [
        () => { throw new TypeError('fetch failed'); },
        () => new Response('busy', { status: 503 }),
        () => new Response('<html>점검 중</html>'),
        () => new Response('{"error":true}'),
    ]) {
        const { status, items } = await search('갑상선기능저하증', broken);
        assert.equal(status, 502);
        assert.equal(items.length, 0);
    }
});

test('disease search keeps what it found when only some of its lookups fail', async () => {
    const { status, items } = await search('뇌출혈', (key) => {
        if (key === '뇌출혈') throw new TypeError('fetch failed');
        return key === '뇌내출혈' ? rows(['I61', '뇌내출혈', 'Intracerebral haemorrhage']) : rows();
    });
    assert.equal(status, 200);
    assert.deepEqual(items.map(({ name }) => name), ['뇌내출혈']);
});

test('disease search also tries a name typed with a space or slash without it', async () => {
    const shingles = (key: string) => key === '대상포진' ? rows(['B02', '대상포진[대상헤르페스]', 'Zoster[herpes zoster]']) : rows();
    assert.deepEqual((await search('대상 포진', shingles)).items.map(({ name }) => name), ['대상포진[대상헤르페스]']);
    const either = (key: string) => key === '구토 설사' ? rows(['R11', '구역 및 구토', 'Nausea and vomiting']) : rows();
    assert.equal((await search('구토/설사', either)).items.length, 1);
});
