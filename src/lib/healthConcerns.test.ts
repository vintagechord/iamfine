import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdditionalCondition } from './additionalConditions';
import type { DayPlan, UserDietContext } from './dietEngine';

const { HEALTH_CONCERNS, CALCIUM_FOOD_PATTERN, describeCondition, detectHealthConcerns, mealConcernHighlights, otherConditions, setHealthConcern } = await import(new URL('./healthConcerns.ts', import.meta.url).href) as typeof import('./healthConcerns');
const { generatePlanForDate, notesKeptByPlan, optimizePlanByUserContext } = await import(new URL('./dietEngine.ts', import.meta.url).href) as typeof import('./dietEngine');
const { applyFoodPersonalization, hasRenalDietRestrictions, matchesAvoidedIngredient, parseFoodPersonalization } = await import(new URL('./personalization.ts', import.meta.url).href) as typeof import('./personalization');
const { estimateMealNutrition } = await import(new URL('./mealNutrition.ts', import.meta.url).href) as typeof import('./mealNutrition');
const { parseAdditionalConditionsFromUnknown } = await import(new URL('./additionalConditions.ts', import.meta.url).href) as typeof import('./additionalConditions');

const now = new Date('2026-12-24T00:00:00Z');
const slots = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
const mains = ['breakfast', 'lunch', 'dinner'] as const;
const names = (plan: DayPlan, slot: typeof slots[number]) => [plan[slot].riceType, plan[slot].main, plan[slot].soup, ...plan[slot].sides].filter(Boolean);
const searched = (name: string, code: string): AdditionalCondition => ({ id: `s-${code}`, name, code, category: '검색', addedAt: now.toISOString() });
const tapped = (...keys: Parameters<typeof setHealthConcern>[1][]) => keys.reduce<AdditionalCondition[]>((list, key) => setHealthConcern(list, key, true, now), []);
const days = Array.from({ length: 42 }, (_, index) => new Date(Date.UTC(2026, 11, 1 + index)).toISOString().slice(0, 10));
const planFor = (date: string, conditions: AdditionalCondition[], extra: Partial<UserDietContext> = {}) =>
    optimizePlanByUserContext(generatePlanForDate(date, 'other', 70), { additionalConditions: conditions, ...extra });

test('a tap adds one saved condition, survives parsing and turns off again', () => {
    for (const { key } of HEALTH_CONCERNS) {
        const on = setHealthConcern([], key, true, now);
        assert.equal(on.length, 1);
        assert.deepEqual(setHealthConcern(on, key, true, now), on);
        assert.deepEqual(parseAdditionalConditionsFromUnknown(JSON.parse(JSON.stringify(on))), on);
        assert.deepEqual([...detectHealthConcerns(on)], [key]);
        assert.deepEqual(setHealthConcern(on, key, false, now), []);
        assert.doesNotMatch(describeCondition(on[0]), /care:/);
    }
});

test('conditions found by search light up the same card and leave unrelated ones alone', () => {
    const conditions = [searched('고지혈증', 'E78.5'), searched('골다공증', 'M81.9'), searched('감기', 'J00')];
    assert.deepEqual([...detectHealthConcerns(conditions)].sort(), ['bone', 'cholesterol']);
    assert.deepEqual(otherConditions(conditions).map((item) => item.name), ['감기']);
    assert.deepEqual(setHealthConcern(conditions, 'bone', false, now).map((item) => item.name), ['고지혈증', '감기']);
    assert.deepEqual([...detectHealthConcerns([searched('순수 고글리세라이드혈증', 'E78.1')])], ['triglyceride']);
    assert.equal(describeCondition(conditions[0]), '고지혈증(E78.5)');
});

test('a card tapped off by mistake gives the searched diagnosis back', () => {
    const diagnosis = searched('상세불명의 당뇨병', 'E14.9');
    const off = setHealthConcern([diagnosis], 'blood_sugar', false, now);
    assert.deepEqual(off, []);
    assert.deepEqual(setHealthConcern(off, 'blood_sugar', true, now, [diagnosis]), [diagnosis]);
    assert.deepEqual(setHealthConcern(off, 'bone', true, now, [diagnosis]), setHealthConcern([], 'bone', true, now));

    // This diagnosis also means the kidneys, whose card stands in for it only while it is off.
    const kidneyToo = searched('신장합병증을 동반한 2형 당뇨병', 'E11.2');
    const offAndOn = (before: AdditionalCondition[]) => setHealthConcern(setHealthConcern(before, 'blood_sugar', false, now), 'blood_sugar', true, now, before);
    assert.deepEqual(offAndOn([kidneyToo]), [kidneyToo]);
    assert.deepEqual(offAndOn([kidneyToo, ...tapped('kidney')]).map(({ code }) => code).sort(), ['E11.2', 'care:kidney']);
});

test('turning one card off keeps what else its diagnosis meant, above all the kidney hold', () => {
    const cases = [
        ['신장합병증을 동반한 2형 당뇨병', 'E11.2', 'blood_sugar', 'kidney'],
        ['고혈압성 신장병', 'I12.9', 'blood_pressure', 'kidney'],
        ['신부전을 동반한 고혈압성 신장병', 'I12.0', 'blood_pressure', 'kidney'],
        ['신부전을 동반한 고혈압성 신장병', 'I12.0', 'kidney', 'blood_pressure'],
    ] as const;
    for (const [name, code, key, kept] of cases) {
        const off = setHealthConcern([searched(name, code)], key, false, now);
        assert.deepEqual([...detectHealthConcerns(off)], [kept], `${name} ${key}`);
        assert.equal(hasRenalDietRestrictions({ additionalConditions: off }), kept === 'kidney', name);
        assert.deepEqual(setHealthConcern(off, kept, false, now), []);
    }
});

test('illnesses that only sound alike do not light up a card, and turning the card off keeps them', () => {
    const lookalikes = [
        searched('상세불명의 저혈당', 'E16.2'), searched('원발성 폐고혈압', 'I27.0'), searched('폐동맥 고혈압', 'I27.2'),
        searched('문맥고혈압', 'K76.6'), searched('양성 두개내고혈압', 'G93.2'), searched('비만세포증', 'D47.0'),
        searched('비당뇨성 저혈당 혼수', 'E15'),
    ];
    assert.deepEqual([...detectHealthConcerns(lookalikes)], []);
    assert.deepEqual(otherConditions(lookalikes), lookalikes);
    for (const key of ['blood_sugar', 'blood_pressure', 'body_fat'] as const) {
        const on = setHealthConcern(lookalikes, key, true, now);
        assert.equal(on.length, lookalikes.length + 1, key);
        assert.deepEqual(setHealthConcern(on, key, false, now), lookalikes, key);
    }
    assert.deepEqual([...detectHealthConcerns([searched('당뇨병성 저혈당 혼수', 'E10.0')])], ['blood_sugar']);
    assert.deepEqual([...detectHealthConcerns([{ name: '당뇨병, 저혈당 동반' }])], ['blood_sugar']);
    assert.deepEqual([...detectHealthConcerns([{ name: '저혈당을 동반한 2형 당뇨병' }])], ['blood_sugar']);
    assert.deepEqual([...detectHealthConcerns([{ name: '폐고혈압 및 본태성 고혈압' }])], ['blood_pressure']);
    assert.deepEqual([...detectHealthConcerns([{ name: '고혈압' }, { name: '임신성 고혈압' }])], ['blood_pressure']);
});

test('bone care puts a calcium food in every meal and snack without losing variety', () => {
    const plans = days.map((date) => planFor(date, tapped('bone')).plan);
    for (const plan of plans) {
        for (const slot of slots) assert.ok(names(plan, slot).some((name) => CALCIUM_FOOD_PATTERN.test(name)), `${plan.date} ${slot} ${names(plan, slot)}`);
        for (const slot of mains) assert.equal(new Set(plan[slot].sides).size, plan[slot].sides.length, `${plan.date} ${slot} duplicate sides`);
    }
    for (const slot of mains) assert.ok(new Set(plans.map((plan) => plan[slot].main)).size >= 15);
    assert.ok(new Set(plans.map((plan) => plan.snack.main)).size >= 3);
});

test('cholesterol care uses oat, barley or mixed grains and drops cheese and fried dishes', () => {
    for (const date of days) {
        const { plan, notes } = planFor(date, tapped('cholesterol'));
        for (const slot of mains) if (plan[slot].riceType) assert.match(plan[slot].riceType, /귀리밥|보리밥|잡곡밥|렌틸콩밥/);
        for (const slot of slots) assert.ok(!names(plan, slot).some((name) => /치즈|버터|튀김|치킨|삼겹살/.test(name)), date);
        assert.ok(notes.some((note) => note.includes('콜레스테롤')));
    }
});

test('body-fat care changes cooking, not the amount of food, and keeps protein and vegetables', () => {
    for (const date of days) {
        const before = generatePlanForDate(date, 'other', 70);
        const { plan, notes } = planFor(date, tapped('body_fat'));
        for (const slot of mains) {
            assert.ok(!names(plan, slot).some((name) => /볶음/.test(name)), `${date} ${names(plan, slot)}`);
            assert.ok(plan[slot].sides.length >= before[slot].sides.length);
            assert.ok(plan[slot].main);
        }
        assert.ok(notes.some((note) => note.includes('먹는 양은 줄이지')));
    }
});

test('combined concerns stay stable, keep nutrition estimates and do not mutate the shared plan', () => {
    const conditions = tapped('bone', 'body_fat', 'cholesterol');
    for (const date of days) {
        const base = generatePlanForDate(date, 'other', 70);
        const snapshot = JSON.stringify(base);
        const once = optimizePlanByUserContext(base, { additionalConditions: conditions }).plan;
        assert.equal(JSON.stringify(base), snapshot);
        assert.deepEqual(optimizePlanByUserContext(once, { additionalConditions: conditions }).plan, once, date);
        for (const slot of slots) assert.equal(estimateMealNutrition(once[slot]).status, 'complete', `${date} ${slot} ${names(once, slot)}`);
    }
});

test('symptoms and avoided foods still win over concern-based additions', () => {
    const conditions = tapped('bone', 'cholesterol');
    for (const date of days) {
        const diarrhea = planFor(date, conditions, { recentDietSignals: ['설사'] }).plan;
        for (const slot of slots) assert.ok(!names(diarrhea, slot).some((name) => /요거트|우유|치즈/.test(name)), date);
        const settings = parseFoodPersonalization({ avoidedIngredients: ['dairy', 'soy'] });
        const avoided = applyFoodPersonalization(planFor(date, conditions).plan, settings, { additionalConditions: conditions }).plan;
        for (const slot of slots) assert.ok(!names(avoided, slot).some((name) => matchesAvoidedIngredient(name, ['dairy', 'soy'])), date);
    }
});

test('kidney care keeps every automatic change on hold, even with bone care selected', () => {
    const conditions = tapped('bone', 'kidney');
    assert.ok(hasRenalDietRestrictions({ additionalConditions: conditions }));
    const base = generatePlanForDate('2026-12-24', 'other', 70);
    assert.deepEqual(optimizePlanByUserContext(base, { additionalConditions: conditions }).plan, base);
    assert.deepEqual(mealConcernHighlights(base.breakfast, detectHealthConcerns(conditions)), []);
});

test('meal highlights only name dishes that are really in the meal', () => {
    const concerns = detectHealthConcerns(tapped('bone', 'cholesterol', 'blood_pressure'));
    for (const date of days) {
        const { plan } = planFor(date, tapped('bone', 'cholesterol', 'blood_pressure'));
        for (const slot of mains) {
            const highlights = mealConcernHighlights(plan[slot], concerns);
            assert.ok(highlights.some((item) => item.key === 'bone'));
            for (const item of highlights) for (const food of item.foods) assert.ok(names(plan, slot).includes(food));
        }
    }
});

test('a health note is shown only while the finished meals still keep its promise', () => {
    const promise = { bone: /끼니마다 칼슘/, cholesterol: /귀리·보리·잡곡밥/ };
    const kept = { bone: 0, cholesterol: 0 };
    for (const key of ['bone', 'cholesterol'] as const) {
        for (const settings of [{}, { texture: 'soft' }, { symptoms: ['nausea'] }]) {
            for (const date of days) {
                const adjusted = planFor(date, tapped(key));
                const { plan } = applyFoodPersonalization(adjusted.plan, parseFoodPersonalization(settings), { additionalConditions: tapped(key) });
                const isTrue = key === 'bone'
                    ? mains.every((slot) => names(plan, slot).some((name) => CALCIUM_FOOD_PATTERN.test(name)))
                    : mains.some((slot) => /귀리|보리|잡곡|렌틸/.test(plan[slot].riceType));
                const notes = notesKeptByPlan(adjusted.notes, plan);
                assert.equal(notes.some((note) => promise[key].test(note)), isTrue, `${key} ${JSON.stringify(settings)} ${date}`);
                assert.deepEqual(notes, adjusted.notes.filter((note) => isTrue || !promise[key].test(note)));
                if (isTrue) kept[key] += 1;
            }
        }
        assert.ok(kept[key] >= days.length && kept[key] < days.length * 3, `${key} ${kept[key]}`);
    }
});

test('a card that was switched off stays off when another card of the same diagnosis comes back on', () => {
    const both = searched('신부전을 동반한 고혈압성 신장병', 'I12.0');
    const removed = [both];
    const withoutKidney = setHealthConcern([both], 'kidney', false, now, removed);
    assert.deepEqual([...detectHealthConcerns(withoutKidney)], ['blood_pressure']);
    removed.push(...withoutKidney);
    const none = setHealthConcern(withoutKidney, 'blood_pressure', false, now, removed);
    assert.deepEqual([...detectHealthConcerns(setHealthConcern(none, 'blood_pressure', true, now, removed))], ['blood_pressure']);
});
