import assert from 'node:assert/strict';
import test from 'node:test';
const { parseRestaurantSearch, buildRestaurantQueries, restaurantFocusTermsFromFoodSignals, restaurantMapLinks, parseVerifiedRestaurantPlaces, rankVerifiedRestaurants, restaurantAvailability, fetchRestaurantText } = await import(new URL('./restaurantSearch.ts', import.meta.url).href) as typeof import('./restaurantSearch');

test('location and coordinate validation never silently searches near an unknown location', () => {
    for (const query of ['', 'lat=37', 'lng=127', 'lat=NaN&lng=127', 'lat=91&lng=127', 'lat=37&lng=181', 'category=oops&region=서울', `region=${'가'.repeat(61)}`]) assert.equal(parseRestaurantSearch(new URLSearchParams(query)).ok, false, query);
    for (const query of ['region=서울역', 'lat=0&lng=0', 'region=종로구&category=soft']) assert.equal(parseRestaurantSearch(new URLSearchParams(query)).ok, true, query);
});

test('outgoing searches contain only location, selected foods and allowlisted food terms', () => {
    const params = new URLSearchParams({region:'서울역',category:'healthy', cancerType:'유방암',cancerStage:'3기',stageLabel:'항암',condition:'당뇨',dietSignal:'환자 정보', personalized:'1'});
    params.append('focus','유방암'); params.append('focus','저염식 식당'); params.append('focus','저염식 식당');
    const parsed = parseRestaurantSearch(params); assert.ok(parsed.ok);
    const queries = buildRestaurantQueries(parsed.value,'서울역');
    assert.equal(queries.length,4); assert.ok(queries.every((q) => q.startsWith('서울역 ')));
    assert.ok(!JSON.stringify(queries).match(/유방암|3기|항암|당뇨|환자/));
    assert.deepEqual(parsed.value.focusTerms,['저염식 식당']);
    assert.deepEqual(restaurantFocusTermsFromFoodSignals(['항암','유방암','피자','저염 음식','생선/해산물']),['저염식 식당','생선구이 식당']);
});

test('explicit dishes remain in every query and category-incompatible focus terms are discarded', () => {
    const parsed = parseRestaurantSearch(new URLSearchParams('region=서울역&category=veggie&focus=생선구이 식당&focus=단백질 식사&focus=채소 요리'));
    assert.ok(parsed.ok); assert.deepEqual(parsed.value.focusTerms, ['채소 요리']);
    assert.ok(buildRestaurantQueries(parsed.value, '서울역').every((query) => !/생선|단백질/.test(query)));
    const keyword = parseRestaurantSearch(new URLSearchParams('region=서울역&category=healthy&keyword=죽&focus=생선구이 식당'));
    assert.ok(keyword.ok); assert.ok(buildRestaurantQueries(keyword.value, '서울역').every((query) => query.includes('죽')));
});

test('place parser handles attribute ordering and canonicalizes only official HTTPS place IDs', () => {
    const html = `<a class="place_bluelink" href='https://map.naver.com/p/search/서울/place/123?x=1&amp;y=2'><span>바른밥 서울역점</span></a>
    <a href="https://m.place.naver.com/restaurant/123/home">바른밥 서울역점</a>
    <a href="https://pcmap.place.naver.com/restaurant/456/home" class="place_bluelink">바른밥 강남점</a>
    <a href="javascript:alert(1)">위험 식당</a><a href="https://map.naver.com.evil.test/p/entry/place/7">가짜 식당</a>
    <a href="https://map.naver.com@evil.test/place/8">다른 식당</a><a href="https://blog.naver.com/post">서울 추천 식당 후기</a>`;
    const places = parseVerifiedRestaurantPlaces(html);
    assert.deepEqual(places.map((p)=>p.placeId),['123','456']);
    assert.equal(places[0].name,'바른밥 서울역점');
    assert.equal(places[0].naverMapUrl,'https://map.naver.com/p/entry/place/123');
    assert.deepEqual(parseVerifiedRestaurantPlaces('<a href="https://blog.naver.com/a">강남 맛집 행복한 식당</a>'),[]);
});

test('action links never become restaurant names or hide a later named place link', () => {
    const html = `<a href="https://m.place.naver.com/restaurant/123/booking">예약하기</a>
        <a href="https://m.place.naver.com/restaurant/123/home">홈</a>
        <a href="https://m.place.naver.com/restaurant/456/review/visitor">방문자 리뷰 128</a>
        <a href="https://map.naver.com/p/entry/place/789">방문자 리뷰 8</a>
        <a class="place_bluelink" href="https://map.naver.com/p/entry/place/123">바른밥 서울역점</a>`;
    assert.deepEqual(parseVerifiedRestaurantPlaces(html).map(({ placeId, name }) => ({ placeId, name })), [{ placeId: '123', name: '바른밥 서울역점' }]);
});

test('badges and the kind of food in a place link are not part of the name', () => {
    const link = (id: number, inner: string) => `<a href="https://m.place.naver.com/restaurant/${id}?entry=pll">${inner}</a>`;
    const places = parseVerifiedRestaurantPlaces([
        link(1, '<div></div>'),
        link(1, '<span>바른죽&amp;비빔밥 서울역점</span><span><span><span>플레이스 플러스</span><svg></svg></span></span><span>죽</span>'),
        link(1, '<span>영업 중</span><span>19:30에 라스트오더</span>'),
        link(2, '<span><mark>두부</mark>마을</span><span>두부요리</span>'),
        link(3, '<span>숲</span><span>한식</span>'),
        link(3, '<span>영업 중</span><span>22:00에 영업 종료</span>'),
    ].join(''));
    assert.deepEqual(places.map((place) => place.name), ['바른죽&비빔밥 서울역점', '두부마을', '숲']);
});

test('a newly opened place is read by its own name, and its coupon does not decide its kind', () => {
    const card = (id: number, name: string, kind: string, coupon = '') => `<a href="https://map.naver.com/p/entry/place/${id}?entry=pll"><img src="a.jpg"></a>
        <a href="https://map.naver.com/p/entry/place/${id}?entry=pll"><div class="iaJzS"><div class="LGJdP"><span>${name}</span></div></div>${coupon && `<div class="PdahN">${coupon}</div>`}<div class="qI_q5"><span class="NOJeK">${kind}</span><span class="NOJeK">서울 종로구 계동</span></div></a>`;
    const html = card(1, '봄날빵집 계동점', '베이커리') + card(2, '봄날숯불구이', '육류,고기요리', '예약하면 맥주 1병 쿠폰 외') + card(3, '봄날골목', '이자카야', '음료 쿠폰')
        + card(4, 'Spring&#x27;s 샐러드&amp;포케', '다이어트,샐러드');
    assert.deepEqual(parseVerifiedRestaurantPlaces(html).map(({ name }) => name), ['봄날빵집 계동점', '봄날숯불구이', "Spring's 샐러드&포케"]);
});

test('places listed as bars are not suggested for a meal', () => {
    const place = (id: number, name: string, kind: string) => `<a href="https://m.place.naver.com/restaurant/${id}"><span>${name}</span><span>${kind}</span></a>
        <a href="https://m.place.naver.com/restaurant/${id}"><span>영업 중</span><span>23:00에 영업 종료</span></a>`;
    const kinds = ['이자카야', '요리주점', '맥주,호프', '포장마차', '와인', '바(BAR)', '술집'];
    const html = kinds.map((kind, index) => place(index + 1, `골목집 ${index + 1}`, kind)).join('') + place(99, '호프만 생선구이', '생선구이');
    assert.deepEqual(parseVerifiedRestaurantPlaces(html).map(({ name }) => name), ['호프만 생선구이']);
});

test('sushi and raw fish places are not suggested, whether the kind or the name says so', () => {
    const rows = [
        ['봄날식탁', '초밥,롤'], ['봄날뷔페', '일식,초밥뷔페'], ['봄날바다', '생선회'], ['스시봄날', '일식당'], ['봄날초밥 종로점', '일식당'], ['봄날횟집', '해물,생선요리'],
        ['봄날고등어', '생선구이'], ['봄날우동', '일식당'], ['봄날갈치', '해물,생선요리'], ['회화나무집', '한식'],
        ['봄날약초밥상', '한식'], ['속초밥집', '백반,가정식'], ['돈까스시대', '돈가스'],
    ];
    const html = rows.map(([name, kind], index) => `<a href="https://m.place.naver.com/restaurant/${index + 1}"><span>${name}</span><span>${kind}</span></a>`).join('')
        + '<a href="https://map.naver.com/p/entry/place/50"><div><div><span>봄날어시장</span></div></div><div><span>생선회</span><span>부산 해운대구 중동</span></div></a>'
        + '<a href="https://map.naver.com/p/entry/place/51"><div><div><span>봄날돈가스</span></div></div><div>예약하면 초밥 1접시 쿠폰</div><div><span>돈가스</span><span>부산 해운대구 중동</span></div></a>';
    assert.deepEqual(parseVerifiedRestaurantPlaces(html).map(({ name }) => name), ['봄날고등어', '봄날우동', '봄날갈치', '회화나무집', '봄날약초밥상', '속초밥집', '돈까스시대', '봄날돈가스']);
});

test('same-named branches keep separate place IDs and unrelated partial-token mentions are not evidence', () => {
    const places = ['123','456'].map((placeId)=>({placeId,name:'바른밥 서울역점',naverMapUrl:`https://map.naver.com/p/entry/place/${placeId}`,baseScore:199}));
    const results=rankVerifiedRestaurants('서울역',[...places,places[0]],[{title:'서울역점 모음',url:'https://example.com/a',source:'example.com'},{title:'바른밥 서울역점 후기',url:'https://example.com/b',source:'example.com'}]);
    assert.equal(results.length,2); assert.ok(results.every((p)=>p.sourceCount===1));
    assert.equal(new URL(results[0].mapUrl).searchParams.get('q'),'서울역 바른밥 서울역점');
    assert.deepEqual(rankVerifiedRestaurants('서울역',[],[{title:'추천 식당',url:'https://example.com',source:'example.com'}]),[]);
});

test('map fallback retains selected region and food query; availability distinguishes failures and empty results', () => {
    const links=restaurantMapLinks('강남역','죽 전문점');
    assert.equal(new URL(links.kakao).searchParams.get('q'),'강남역 죽 전문점');
    assert.equal(decodeURIComponent(new URL(links.naver).pathname),'/p/search/강남역 죽 전문점');
    assert.equal(restaurantAvailability(0,4,0),'unavailable'); assert.equal(restaurantAvailability(2,4,0),'partial');
    assert.equal(restaurantAvailability(4,4,0),'empty'); assert.equal(restaurantAvailability(4,4,3),'ready');
});

test('upstream cancellation is propagated and timeout stops a stalled source', async () => {
    const fetcher = ((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((resolve,reject)=>{
        const signal=init?.signal;
        if(signal?.aborted) return reject(signal.reason);
        signal?.addEventListener('abort',()=>reject(signal.reason),{once:true});
    })) as typeof fetch;
    const controller=new AbortController(); controller.abort();
    await assert.rejects(fetchRestaurantText('https://example.com',controller.signal,50,fetcher), {name:'AbortError'});
    const keepAlive=setTimeout(()=>{},100);
    try { await assert.rejects(fetchRestaurantText('https://example.com',new AbortController().signal,5,fetcher),{name:'TimeoutError'}); } finally { clearTimeout(keepAlive); }
});
