import type { AdditionalCondition } from './additionalConditions';
import { hasRenalDietRestrictions } from './personalization.ts';

export type HealthConcernKey =
    | 'bone'
    | 'body_fat'
    | 'cholesterol'
    | 'triglyceride'
    | 'blood_pressure'
    | 'blood_sugar'
    | 'fatty_liver'
    | 'kidney';

type ConditionLike = { name: string; code?: string };

export type HealthConcern = {
    key: HealthConcernKey;
    /** What the person remembers hearing at the hospital. */
    label: string;
    detail: string;
    /** Short name for chips on the meal screens. */
    shortLabel: string;
    /** What changes on the table, in one glance. */
    effect: string;
    conditionName: string;
    namePattern: RegExp;
    codePattern: RegExp;
};

/** Taps are not coded diagnoses, so they never borrow a KCD code. */
const TAPPED_CODE_PREFIX = 'care:';
const TAPPED_CATEGORY = '병원 안내';

export const HEALTH_CONCERNS: readonly HealthConcern[] = [
    {
        key: 'bone', label: '뼈가 약해요', detail: '골다공증', shortLabel: '뼈',
        effect: '칼슘·단백질을 챙겨요', conditionName: '뼈 건강 관리',
        namePattern: /골다공|골감소|골밀도|뼈건강/, codePattern: /^M8[0-1]|^M85/i,
    },
    {
        key: 'cholesterol', label: '콜레스테롤이 높아요', detail: '고지혈증', shortLabel: '콜레스테롤',
        effect: '귀리·보리밥에 기름은 적게', conditionName: '콜레스테롤 관리',
        namePattern: /콜레스테롤|고지혈|고지질|지질이상/, codePattern: /^E78(?!\.?1)/i,
    },
    {
        key: 'body_fat', label: '지방이 많아졌어요', detail: '체지방·뱃살', shortLabel: '체지방',
        effect: '볶음 대신 찜과 나물', conditionName: '체지방 관리',
        namePattern: /체지방|비만|내장지방/, codePattern: /^E66/i,
    },
    {
        key: 'triglyceride', label: '중성지방이 높아요', detail: '피검사 결과', shortLabel: '중성지방',
        effect: '단 음식과 기름을 줄여요', conditionName: '중성지방 관리',
        namePattern: /중성지방/, codePattern: /^E78\.?1/i,
    },
    {
        key: 'blood_pressure', label: '혈압이 높아요', detail: '고혈압', shortLabel: '혈압',
        effect: '짜지 않게 먹어요', conditionName: '혈압 관리',
        namePattern: /고혈압|혈압관리/, codePattern: /^I1[0-5]/i,
    },
    {
        key: 'blood_sugar', label: '혈당이 높아요', detail: '당뇨', shortLabel: '혈당',
        effect: '단 음식은 줄이고 채소는 꼭', conditionName: '혈당 관리',
        namePattern: /당뇨|혈당/, codePattern: /^E1[0-4]|^R73/i,
    },
    {
        key: 'fatty_liver', label: '지방간이 있어요', detail: '간에 낀 지방', shortLabel: '지방간',
        effect: '기름과 단 음식을 줄여요', conditionName: '지방간 관리',
        namePattern: /지방간/, codePattern: /^K76\.?0/i,
    },
    {
        key: 'kidney', label: '콩팥이 약해요', detail: '신장 기능', shortLabel: '콩팥',
        effect: '병원 식사 안내를 먼저 따라요', conditionName: '콩팥병',
        namePattern: /콩팥병|신부전|신장질환|투석/, codePattern: /^N1[7-9]|^Z49|^Z99\.?2/i,
    },
];

/** Names that contain a card's word but mean the opposite or an unrelated illness. */
const LOOKALIKE_NAMES = /비당뇨|저혈당|저콜레스테롤|(?:폐|폐동맥|문맥|두개내|눈)성?고혈압|비만세포/g;

function matchesConcern(condition: ConditionLike, concern: HealthConcern) {
    const code = (condition.code ?? '').trim();
    if (code.startsWith(TAPPED_CODE_PREFIX)) return code === `${TAPPED_CODE_PREFIX}${concern.key}`;
    return concern.codePattern.test(code)
        || concern.namePattern.test(condition.name.replace(/\s+/g, '').replace(LOOKALIKE_NAMES, ' '));
}

/** Conditions added by search and by tapping share one meaning on every meal screen. */
export function detectHealthConcerns(conditions: readonly ConditionLike[] = []): Set<HealthConcernKey> {
    return new Set(HEALTH_CONCERNS
        .filter((concern) => conditions.some((condition) => matchesConcern(condition, concern)))
        .map((concern) => concern.key));
}

function includesConcern(conditions: readonly AdditionalCondition[], concern: HealthConcern) {
    return conditions.some((condition) => matchesConcern(condition, concern))
        || (concern.key === 'kidney' && hasRenalDietRestrictions({ additionalConditions: [...conditions] }));
}

/** `removedBefore` holds what cards took out earlier, so tapping a card again gives the searched diagnosis back. */
export function setHealthConcern(
    conditions: readonly AdditionalCondition[],
    key: HealthConcernKey,
    selected: boolean,
    now = new Date(),
    removedBefore: readonly AdditionalCondition[] = [],
): AdditionalCondition[] {
    const concern = HEALTH_CONCERNS.find((item) => item.key === key);
    if (!concern) return [...conditions];
    const tapped = (item: HealthConcern): AdditionalCondition => ({
        id: `care-${item.key}`,
        name: item.conditionName,
        code: `${TAPPED_CODE_PREFIX}${item.key}`,
        category: TAPPED_CATEGORY,
        addedAt: now.toISOString(),
    });
    if (!selected) {
        const rest = conditions.filter((condition) => !matchesConcern(condition, concern));
        // One diagnosis can mean several things, such as 신장합병증을 동반한 당뇨병. The others stay on.
        const others = HEALTH_CONCERNS.filter((item) => item.key !== key && includesConcern(conditions, item) && !includesConcern(rest, item));
        return [...rest, ...others.map(tapped)];
    }
    if (conditions.some((condition) => matchesConcern(condition, concern))) return [...conditions];
    // Not a diagnosis that would also switch on a card the person has switched off since.
    const returned = removedBefore.filter((condition) => matchesConcern(condition, concern)
        && HEALTH_CONCERNS.every((item) => item.key === key || !includesConcern([condition], item) || includesConcern(conditions, item)));
    if (returned.length === 0) return [...conditions, tapped(concern)];
    // The cards that stood in for its other meanings go again, unless they were on before.
    const isStandIn = (condition: AdditionalCondition) => !removedBefore.some((item) => item.id === condition.id)
        && HEALTH_CONCERNS.some((item) => condition.id === `care-${item.key}` && includesConcern(returned, item));
    return [...conditions.filter((condition) => !isStandIn(condition)), ...returned];
}

/** Conditions that no card represents; these stay visible and removable on their own. */
export function otherConditions(conditions: readonly AdditionalCondition[]) {
    return conditions.filter((condition) => !HEALTH_CONCERNS.some((concern) => matchesConcern(condition, concern)));
}

export function describeCondition(condition: ConditionLike) {
    const code = (condition.code ?? '').trim();
    return !code || code.startsWith(TAPPED_CODE_PREFIX) ? condition.name : `${condition.name}(${code})`;
}

// Food groups named in public guidance, not measured nutrient amounts:
// NIH ODS Calcium/Vitamin D fact sheets and the NHLBI TLC diet.
export const CALCIUM_FOOD_PATTERN = /두부|요거트|우유|치즈|청경채|브로콜리|멸치|뱅어포|케일|미역/;
const HIGHLIGHT_FOODS: Partial<Record<HealthConcernKey, { label: string; pattern: RegExp }>> = {
    bone: { label: '뼈', pattern: new RegExp(`${CALCIUM_FOOD_PATTERN.source}|연어|고등어`) },
    cholesterol: { label: '콜레스테롤', pattern: /귀리|보리밥|잡곡|렌틸|연어|고등어|두부|콩/ },
    body_fat: { label: '체지방', pattern: /닭가슴살|닭안심|흰살생선|대구|찜$|나물$|데친/ },
};

export type ConcernHighlight = { key: HealthConcernKey; label: string; foods: string[] };

type MealFoods = { riceType: string; main: string; soup: string; sides: readonly string[] };

/** Which dishes of this meal were chosen with the selected concerns in mind. */
export function mealConcernHighlights(meal: MealFoods, concerns: ReadonlySet<HealthConcernKey>): ConcernHighlight[] {
    if (concerns.has('kidney')) return [];
    const foods = Array.from(new Set([meal.riceType, meal.main, meal.soup, ...meal.sides].map((food) => food.trim()).filter(Boolean)));
    return HEALTH_CONCERNS.flatMap(({ key }) => {
        const highlight = HIGHLIGHT_FOODS[key];
        if (!highlight || !concerns.has(key)) return [];
        const matched = foods.filter((food) => highlight.pattern.test(food)).slice(0, 3);
        return matched.length > 0 ? [{ key, label: highlight.label, foods: matched }] : [];
    });
}
