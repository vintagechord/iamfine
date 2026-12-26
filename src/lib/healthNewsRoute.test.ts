import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import type { NextRequest as NextRequestType } from 'next/server';

const { NextRequest, NextResponse } = createRequire(import.meta.url)('next/server') as typeof import('next/server');
const articles = await import(new URL('./alertArticles.ts', import.meta.url).href) as typeof import('./alertArticles');
const compiledRoute = transpileModule(readFileSync(new URL('../app/api/custom-alerts/route.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
}).outputText;
type FetchSource = (url: string, init: RequestInit & { next?: { revalidate: number } }) => Promise<Response>;
type Route = { GET: (request: NextRequestType) => Promise<Response> };

// Load the actual route with isolated upstream transport; Next responses and parsers stay real.
function loadRoute(fetcher: FetchSource, limits: Pick<typeof AbortSignal, 'any' | 'timeout'> = AbortSignal): Route {
    const route = {} as Route;
    runInNewContext(compiledRoute, {
        exports: route, fetch: fetcher, AbortSignal: limits, URL,
        require: (name: string) => {
            if (name === 'next/server') return { NextResponse };
            if (name === '@/lib/alertArticles') return articles;
            throw new Error(`Unexpected route dependency: ${name}`);
        },
    });
    return route;
}

/** Time limits that run out only when the test lets that much time pass. */
function handClock() {
    let now = 0;
    const running: Array<{ endsAt: number; stop: () => void }> = [];
    const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };
    return {
        limits: {
            any: (signals: AbortSignal[]) => AbortSignal.any(signals),
            timeout: (ms: number) => {
                const controller = new AbortController();
                running.push({ endsAt: now + ms, stop: () => controller.abort(new DOMException('Too slow', 'TimeoutError')) });
                return controller.signal;
            },
        },
        pass: async (ms: number) => {
            await settle();
            now += ms;
            running.filter((limit) => limit.endsAt <= now).forEach((limit) => limit.stop());
            await settle();
        },
    };
}

/** Like a server that never answers: the request only ends when it is given up. */
const noAnswer = (init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    if (init.signal?.aborted) return reject(init.signal.reason);
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
});

const publishedAt = new Date(Date.now() - 60_000).toISOString();
const publicationDay = publishedAt.slice(0, 10);
const rss = (title: string, url = 'https://ncc.re.kr/test-news') => `<rss><channel><item><title>${title}</title><link>${url}</link><pubDate>${publishedAt}</pubDate><source url="https://ncc.re.kr">국립암센터</source></item></channel></rss>`;

function sourceBody(url: string, title: string): string {
    if (url === 'https://www.cancer.go.kr/') {
        return `<div class="slide__wrap"><a href="/test-news" class="txt">${title}</a><span class="date">${publicationDay}</span></div>`;
    }
    if (url === 'https://www.nhis.or.kr/nhis/index.do') {
        return `<section id="newsTabpanel01"><li><a href="/test-news" class="tit">${title}</a><span class="date">${publicationDay}</span></li></section>`;
    }
    if (url.includes('wbhaea01600m01.do')) {
        return `<tr><td>${publicationDay.replaceAll('-', '.')}</td><a href="?mode=view&amp;articleNo=42" class="a-link">${title}</a></tr>`;
    }
    if (url.includes('www.ncc.re.kr')) {
        return `<tr><td>${publicationDay.replaceAll('-', '.')}</td><a onclick="fncView(42)">${title}</a></tr>`;
    }
    return rss(title);
}

test('health news route preserves personalized selection and returns a private, current successful snapshot', async () => {
    let sourceCount = 0;
    const route = loadRoute(async (url, init) => {
        sourceCount += 1;
        // The answer is labelled with the time it was made, so it must not contain an older cached page.
        assert.equal(init.cache, 'no-store');
        assert.equal(init.next, undefined);
        assert.equal(init.signal?.aborted, false);
        let body = sourceBody(url, '유방암 환자 교육 일정');
        if (url.includes('news.google.com')) {
            body = body.replace('</channel>', `<item><title>폐암 환자 교육 일정</title><link>https://ncc.re.kr/other-profile</link><pubDate>${publishedAt}</pubDate><source url="https://ncc.re.kr">국립암센터</source></item></channel>`);
        }
        return new Response(body);
    });
    const response = await route.GET(new NextRequest('http://localhost/api/custom-alerts?cancerType=유방암'));
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(payload.keyword, '유방암');
    assert.equal(payload.partial, false);
    assert.ok(payload.items.length > 0);
    assert.ok(payload.items.every((item: { title: string }) => item.title.includes('유방암')));
    assert.ok(Number.isFinite(Date.parse(payload.updatedAt)));
    assert.equal(sourceCount, 12);
});

test('health news partial-source failure keeps confirmed items and explicitly reports partial status', async () => {
    const route = loadRoute(async (url) => {
        if (!url.includes('news.google.com')) throw new Error('Source unavailable');
        return new Response(rss('암환자 교육 일정 안내'));
    });
    const response = await route.GET(new NextRequest('http://localhost/api/custom-alerts?mode=general'));
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.partial, true);
    assert.equal(payload.items.length, 1);
});

test('health news verified empty results remain distinct from an all-source outage', async () => {
    const emptyRoute = loadRoute(async (url) => new Response(sourceBody(url, '도서관 행사 일정 안내')));
    const empty = await emptyRoute.GET(new NextRequest('http://localhost/api/custom-alerts?mode=general'));
    const emptyPayload = await empty.json();
    assert.equal(empty.status, 200);
    assert.equal(emptyPayload.partial, false);
    assert.deepEqual(emptyPayload.items, []);
    assert.ok(emptyPayload.updatedAt);

    const unavailableRoute = loadRoute(async () => new Response('Service unavailable', { status: 503 }));
    const unavailable = await unavailableRoute.GET(new NextRequest('http://localhost/api/custom-alerts?mode=general'));
    const unavailablePayload = await unavailable.json();
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get('cache-control'), 'private, no-store');
    assert.ok(unavailablePayload.error);
    assert.equal(unavailablePayload.updatedAt, undefined);
});

test('health news cancellation propagates to every upstream and never returns a successful partial snapshot', async () => {
    const signals: AbortSignal[] = [];
    const controller = new AbortController();
    const route = loadRoute(async (_url, init) => new Promise<Response>((_resolve, reject) => {
        assert.ok(init.signal);
        // Like the real fetch, a request that is already cancelled is never sent.
        if (init.signal.aborted) return reject(init.signal.reason);
        signals.push(init.signal);
        init.signal.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    }));
    const pending = route.GET(new NextRequest('http://localhost/api/custom-alerts?mode=general', { signal: controller.signal }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(signals.length, 10, 'the second press list waits for its turn');
    controller.abort();
    const response = await pending;
    assert.equal(response.status, 503);
    assert.ok(signals.every((signal) => signal.aborted));
    assert.equal(signals.length, 10, 'nothing is sent after it was cancelled');
    assert.equal((await response.json()).updatedAt, undefined);
});

test('press lists are read in turn, because the site mixes up lists that are asked for at the same moment', async () => {
    let asked = 0;
    let answered = 0;
    const route = loadRoute(async (url) => {
        if (!url.includes('/pr_list1.ncc')) return new Response(sourceBody(url, '도서관 행사 일정 안내'));
        const number = ++asked;
        const isAlone = answered === number - 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        const isMixedUp = !isAlone || asked !== number;
        answered += 1;
        return new Response(isMixedUp ? '<table><tbody></tbody></table>'
            : `<tr><td>${publicationDay.replaceAll('-', '.')}</td><a onclick="fncView(${number})">유방암 환자 교육 ${number}</a></tr>`);
    });
    const payload = await (await route.GET(new NextRequest('http://localhost/api/custom-alerts?cancerType=유방암'))).json();
    assert.equal(asked, 3, 'two pages and the search for this illness');
    assert.equal(payload.partial, false);
    assert.deepEqual(payload.items.map((item: { title: string }) => item.title).sort(), ['유방암 환자 교육 1', '유방암 환자 교육 2', '유방암 환자 교육 3']);
});

test('a press list that never answers or fails does not keep the next one from being read', async () => {
    const asked: string[] = [];
    const clock = handClock();
    const route = loadRoute(async (url, init) => {
        if (!url.includes('/pr_list1.ncc')) return new Response(sourceBody(url, '도서관 행사 일정 안내'));
        const list = url.includes('pageNum=2') ? 'second page' : url.endsWith('searchValue=') ? 'first page' : 'this illness';
        asked.push(list);
        if (list === 'this illness') return noAnswer(init);
        if (list === 'first page') return new Response('Service unavailable', { status: 503 });
        return new Response(sourceBody(url, '유방암 환자 교육 일정'));
    }, clock.limits);
    const pending = route.GET(new NextRequest('http://localhost/api/custom-alerts?cancerType=유방암'));
    await clock.pass(3900);
    assert.deepEqual(asked, ['this illness'], 'the most useful list is asked for first');
    await clock.pass(100);
    assert.deepEqual(asked, ['this illness', 'first page', 'second page']);
    const payload = await (await pending).json();
    assert.equal(payload.partial, true);
    assert.deepEqual(payload.items.map((item: { title: string }) => item.title), ['유방암 환자 교육 일정']);
});

test('health news gives up after eight seconds in all, however many sources never answer', async () => {
    let asked = 0;
    const clock = handClock();
    const route = loadRoute(async (_url, init) => { asked += 1; return noAnswer(init); }, clock.limits);
    let status = 0;
    void route.GET(new NextRequest('http://localhost/api/custom-alerts?cancerType=유방암')).then((response) => { status = response.status; });
    await clock.pass(4000);
    await clock.pass(3900);
    assert.equal(status, 0);
    await clock.pass(100);
    assert.equal(status, 503);
    const askedInTime = asked;
    await clock.pass(60_000);
    assert.equal(asked, askedInTime, 'nothing is asked for after giving up');
});

test('a title with an impossible character code does not drop the other articles from that source', async () => {
    const item = (title: string, id: number) => `<item><title>${title}</title><link>https://ncc.re.kr/news-${id}</link><pubDate>${publishedAt}</pubDate></item>`;
    const route = loadRoute(async (url) => new Response(url.includes('news.google.com')
        ? `<rss><channel>${item('암환자 식단 상담 안내 &#99999999; &#x110000;', 1)}${item('암환자 겨울철 영양 관리 요령', 2)}</channel></rss>`
        : sourceBody(url, '도서관 행사 일정 안내')));
    const payload = await (await route.GET(new NextRequest('http://localhost/api/custom-alerts?mode=general'))).json();
    assert.equal(payload.partial, false);
    assert.equal(payload.items.length, 2);
});

test('one syllable cancer names do not match unrelated words', async () => {
    const titlesFor = async (cancerType: string, title: string) => {
        const route = loadRoute(async (url) => new Response(sourceBody(url, title)));
        const payload = await (await route.GET(new NextRequest(`http://localhost/api/custom-alerts?cancerType=${encodeURIComponent(cancerType)}`))).json();
        return payload.items.length;
    };
    assert.equal(await titlesFor('폐경 후 유방암', '폐암 신약 임상 결과 발표'), 0);
    assert.equal(await titlesFor('고위험 전립선암', '위암 신약 임상 결과 발표'), 0);
    assert.equal(await titlesFor('악성 중간엽 종양', '간암 신약 임상 결과 발표'), 0);
    assert.ok(await titlesFor('비소세포폐암', '폐암 신약 임상 결과 발표') > 0);
    assert.ok(await titlesFor('위선암', '위암 신약 임상 결과 발표') > 0);
    assert.ok(await titlesFor('간세포암', '간암 신약 임상 결과 발표') > 0);
    assert.equal(await titlesFor('유방암(림프절 전이)', '백혈병 신약 임상 결과 발표'), 0);
    assert.equal(await titlesFor('원위부 담관암', '위암 신약 임상 결과 발표'), 0);
    assert.equal(await titlesFor('중간위험 전립선암', '간암 신약 임상 결과 발표'), 0);
    assert.ok(await titlesFor('상부 위암', '위암 신약 임상 결과 발표') > 0);
    assert.ok(await titlesFor('분문부 위암', '위암 신약 임상 결과 발표') > 0);
    assert.ok(await titlesFor('분문부 위선암', '위암 신약 임상 결과 발표') > 0);
    assert.ok(await titlesFor('악성 림프종', '림프종 신약 임상 결과 발표') > 0);
    assert.ok(await titlesFor('급성 림프구성 백혈병', '백혈병 신약 임상 결과 발표') > 0);
    assert.equal(await titlesFor('유방암 림프전이', '림프종 신약 임상 결과 발표'), 0);
    // Words typed around the name must not hide the news about it.
    for (const [cancerType, cancer] of [['고위험 전립선암', '전립선암'], ['원위부 담관암', '담관암'], ['폐경 후 난소암', '난소암'], ['갑상선암(림프절 전이)', '갑상선암']]) {
        assert.ok(await titlesFor(cancerType, `${cancer} 신약 임상 결과 발표`) > 0, cancerType);
    }
    assert.ok(await titlesFor('콩팥암', '신장암 신약 임상 결과 발표') > 0);
});

test('a cancer name search that finds nothing is not reported as an unavailable source', async () => {
    const load = async (emptyBoard: string, emptySearch: string) => {
        const route = loadRoute(async (url) => new Response(
            url.includes('pr_list1.ncc') && url.includes('pageNum=1&searchKey=total&searchValue=%') ? emptyBoard
                : url.includes('wbhaea01600m01.do') ? emptySearch : sourceBody(url, '암환자 교육 일정 안내')
        ));
        return (await route.GET(new NextRequest('http://localhost/api/custom-alerts?cancerType=드문암'))).json();
    };
    const table = (rows: string) => `<table class="bbs_list"><thead><tr><th>제목</th></tr></thead><tbody>${rows}</tbody></table>`;
    const noData = table('\n<tr class="no-data">\n<td class="b-no-post" colspan="6">등록된 글이 없습니다.</td></tr>\n');
    assert.equal((await load(table('\n'), noData)).partial, false);
    assert.equal((await load('<html>점검 중입니다</html>', noData)).partial, true);
    assert.equal((await load(table('\n'), '<html>점검 중입니다</html>')).partial, true);
});

test('a source whose dates can no longer be read is reported instead of silently disappearing', async () => {
    const route = loadRoute(async (url) => new Response(url === 'https://www.cancer.go.kr/'
        ? sourceBody(url, '암환자 교육 일정 안내').replace('class="date"', 'class="day"')
        : sourceBody(url, '암환자 교육 일정 안내')));
    const payload = await (await route.GET(new NextRequest('http://localhost/api/custom-alerts?mode=general'))).json();
    assert.equal(payload.partial, true);
});

test('titles show punctuation that the institutions send as named characters', async () => {
    const route = loadRoute(async (url) => new Response(sourceBody(url, '암환자 영양&middot;식사 &lsquo;함께&rsquo; 안내&hellip;')));
    const payload = await (await route.GET(new NextRequest('http://localhost/api/custom-alerts?mode=general'))).json();
    assert.ok(payload.items.length > 0);
    assert.ok(payload.items.every((item: { title: string }) => item.title === '암환자 영양·식사 ‘함께’ 안내…'), JSON.stringify(payload.items.map((item: { title: string }) => item.title)));
});
