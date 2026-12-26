'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, Check, ChevronLeft, ChevronRight, CircleHelp, ClipboardList, Leaf, Pill, Plus, Search } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    formatDateKey,
    formatDateLabel,
    generatePlanForDate,
    getSnackCoffeeTimingGuide,
    getStageFoodGuides,
    mealItemsFromSuggestion,
    mealTypeLabel,
    notesKeptByPlan,
    applyDinnerCarbSafety,
    optimizePlanByMedications,
    optimizePlanByUserContext,
    optimizePlanByPreference,
    dishPreferenceNotes,
    missingDishNote,
    PREFERENCE_OPTIONS,
    type DayPlan,
    type MealSlot,
    type PreferenceType,
    type StageType,
    type UserDietContext,
    type UserMedicationSchedule,
} from '@/lib/dietEngine';
import { searchFoods, normalizeFoodQuery, type FoodSearchResult } from '@/lib/foodSearch';
import { applyFoodPersonalization, describeFoodPersonalization, hasRenalDietRestrictions, matchesAvoidedIngredient, parseFoodPersonalization, readFoodPersonalization, type AvoidedIngredient } from '@/lib/personalization';
import { parseAdditionalConditionsFromUnknown, type AdditionalCondition } from '@/lib/additionalConditions';
import { describeCondition, detectHealthConcerns, HEALTH_CONCERNS, mealConcernHighlights } from '@/lib/healthConcerns';
import { describeSupply, doseOrder, hasMedicationCabinet, isMedicationDueOn, lowSupplies, readMedicationCabinet, readScheduleDetails, type CabinetMedication } from '@/lib/medicationCabinet';
import { accountSaveQueue, patchAccountMetadata } from '@/lib/accountMetadata';
import { isSignedOut } from '@/lib/authErrors';
import { getAuthSessionUser, hasSupabaseEnv, retryLoad, supabase } from '@/lib/supabaseClient';
import { settleActiveStage } from '@/lib/treatmentStages';
import { createSerialLogSaveQueue, isEditableMedicationDate, isMedicationTaken, withMedicationTaken } from '@/lib/medicationLog';
import { clearPendingLogs, joinPendingLog, keepPendingLogs, lastChangedAt, readPendingLogs, sendPendingLogs, type PendingLog } from '@/lib/pendingLogs';
import { useKoreaToday } from '@/lib/useKoreaToday';
import { koreaDateKey } from '@/lib/visitSchedules';
import { applyMealRecordGuidance, buildDietRecordContext, recordsLowIntake, withPlannedUntouchedMeals } from '@/lib/dietRecordContext';
import HealthNewsFeed from '@/components/HealthNewsFeed';
import NextVisitSummary from '@/components/NextVisitSummary';
import DailyVerse from '@/components/DailyVerse';
import MealNutrition from '@/components/MealNutrition';
import PersonalizedPortionGuide from '@/components/PersonalizedPortionGuide';
import { buildPersonalizedPortions } from '@/lib/personalizedPortions';
import RecommendedMeals from '@/components/RecommendedMeals';
import MedicationChecklist, { type MedicationChecklistItem } from '@/components/MedicationChecklist';

type StageStatus = 'planned' | 'active' | 'completed';

type TreatmentStageRow = {
    id: string;
    user_id: string;
    stage_type: StageType;
    stage_label: string | null;
    stage_order: number;
    status: StageStatus;
    started_at: string | null;
    ended_at: string | null;
    notes: string | null;
    created_at: string;
    updated_at: string;
};

type ProfileRow = {
    user_id: string;
    nickname: string;
    birth_year: number | null;
    sex: 'unknown' | 'female' | 'male' | 'other';
    height_cm: number | null;
    weight_kg: number | null;
    ethnicity: string | null;
};

type TreatmentMeta = {
    cancerType: string;
    cancerStage: string;
    updatedAt: string;
};

type TrackItem = {
    id: string;
    name: string;
    eaten: boolean;
    notEaten?: boolean;
    isManual?: boolean;
    servings?: number;
};

type DayLog = {
    meals: Record<MealSlot, TrackItem[]>;
    memo: string;
    medicationTakenIds?: string[];
};

type MedicationHistory = {
    name: string;
    action: 'add' | 'remove';
    date: string;
};

type MedicationTiming = 'breakfast' | 'lunch' | 'dinner';

type MedicationSchedule = {
    id: string;
    name: string;
    category: string;
    timing: MedicationTiming;
    /** Saved by the medicine screen, such as 자기 전 or 아침 식전. */
    timingLabel?: string;
    /** Weekly medicine is only due on this day (0 is Sunday). */
    weekday?: number;
};

type DietStore = {
    logs: Record<string, DayLog>;
    medications: string[];
    medicationHistory: MedicationHistory[];
    medicationSchedules: MedicationSchedule[];
    preferences: PreferenceType[];
    dailyPreferences: Record<string, PreferenceType[]>;
    carryPreferences: PreferenceType[];
};

type DailyLogsStorageMode = 'unknown' | 'table' | 'local';
type LogAccount = { userId: string; revision: number };
type LogSaveResult = { status: 'saved'; storage: 'table' | 'local' } | { status: 'failed'; message: string } | { status: 'stale' };
type MedicationLogChange = { dateKey: string; medicationId: string; taken: boolean; defaultLog: DayLog };

type RecipeTarget = MealSlot | 'coffee';

type RecipeModalContent = {
    title: string;
    recipeName: string;
    recipeSteps: string[];
};

type TeaRecommendation = {
    name: string;
    reason: string;
};

type SubstituteGroup = {
    id: string;
    nutritionHint: string;
    keywords: readonly string[];
    options: readonly string[];
};

const DISCLAIMER_TEXT =
    '이 서비스는 참고용 식단/기록 도구이며, 치료·약물 관련 결정은 반드시 의료진과 상의하세요.';

const STORAGE_PREFIX = 'diet-store-v2';
const TREATMENT_META_PREFIX = 'treatment-meta-v1';
const DIET_DAILY_LOGS_TABLE = 'diet_daily_logs';
const USER_METADATA_NAMESPACE = 'iamfine';
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const METADATA_DAILY_LOG_LIMIT = 60;
const LOG_SAVE_FAILED_MESSAGE = '기록을 저장하지 못했어요.';
const LOGIN_CHECK_MESSAGE = '로그인을 확인한 뒤 다시 저장해 주세요.';
const CHECK_UNSENT_MESSAGE = '아직 저장하지 못했어요. 연결되면 저절로 저장돼요. 체크를 다시 눌러도 돼요.';
/** Told until everything is saved, and not longer. */
const isSaveError = (text: string) => text.startsWith(LOG_SAVE_FAILED_MESSAGE) || text === LOGIN_CHECK_MESSAGE;
const RECORD_SAVE_SUCCESS_MESSAGE = '식사 기록을 저장했어요.';
const RECORD_SAVE_SUCCESS_MESSAGE_LOCAL = '이 기기에 식사 기록을 저장했어요.';

const DEFAULT_STORE: DietStore = {
    logs: {},
    medications: [],
    medicationHistory: [],
    medicationSchedules: [],
    preferences: [],
    dailyPreferences: {},
    carryPreferences: [],
};

const PREFERENCE_KEYS = new Set<PreferenceType>(PREFERENCE_OPTIONS.map((option) => option.key));

const SLOT_ORDER: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack'];
const COMMON_MANUAL_FOOD_CANDIDATES = [
    '현미밥',
    '잡곡밥',
    '흑미밥',
    '보리밥',
    '귀리밥',
    '기장밥',
    '퀴노아밥',
    '곤드레밥',
    '콩나물밥',
    '영양밥',
    '주먹밥',
    '삼각김밥',
    '볶음밥',
    '김치볶음밥',
    '새우볶음밥',
    '덮밥',
    '불고기덮밥',
    '연어덮밥',
    '카레라이스',
    '오므라이스',
    '리조또',
    '죽',
    '닭죽',
    '전복죽',
    '야채죽',
    '흰죽',
    '호박죽',
    '오트밀',
    '그래놀라',
    '시리얼',
    '닭가슴살',
    '닭안심찜',
    '닭다리살구이',
    '닭갈비',
    '찜닭',
    '닭볶음탕',
    '삼계탕',
    '연어구이',
    '고등어구이',
    '갈치구이',
    '조기구이',
    '대구탕',
    '아귀찜',
    '고등어조림',
    '흰살생선찜',
    '두부조림',
    '두부부침',
    '두부스테이크',
    '순두부찌개',
    '연두부',
    '된장찌개',
    '청국장',
    '달걀찜',
    '계란말이',
    '계란프라이',
    '오믈렛',
    '스크램블에그',
    '브로콜리찜',
    '당근볶음',
    '양배추볶음',
    '버섯볶음',
    '시금치나물',
    '오이무침',
    '콩나물무침',
    '숙주나물',
    '애호박볶음',
    '가지볶음',
    '감자조림',
    '연근조림',
    '우엉조림',
    '깻잎무침',
    '샐러드',
    '그린샐러드',
    '닭가슴살샐러드',
    '연어샐러드',
    '참치샐러드',
    '과일샐러드',
    '채소수프',
    '된장국',
    '미역국',
    '콩나물국',
    '북엇국',
    '무국',
    '소고기무국',
    '떡국',
    '만둣국',
    '갈비탕',
    '설렁탕',
    '곰탕',
    '육개장',
    '감자수프',
    '단호박수프',
    '양송이스프',
    '토마토수프',
    '그릭요거트',
    '무가당 요거트',
    '두유',
    '저지방우유',
    '아몬드밀크',
    '치즈',
    '리코타치즈',
    '바나나',
    '사과',
    '배',
    '키위',
    '오렌지',
    '귤',
    '포도',
    '딸기',
    '블루베리',
    '망고',
    '파인애플',
    '수박',
    '참외',
    '복숭아',
    '오렌지주스',
    '사과주스',
    '토마토주스',
    '토마토',
    '고구마',
    '감자',
    '단호박',
    '옥수수',
    '찐고구마',
    '찐감자',
    '견과류',
    '아몬드',
    '호두',
    '캐슈넛',
    '피스타치오',
    '병아리콩',
    '렌틸콩',
    '치킨',
    '후라이드치킨',
    '양념치킨',
    '간장치킨',
    '닭강정',
    '치킨너겟',
    '피자',
    '치즈피자',
    '페퍼로니피자',
    '불고기피자',
    '햄버거',
    '치즈버거',
    '감자튀김',
    '핫도그',
    '샌드위치',
    '클럽샌드위치',
    '에그샌드위치',
    '참치샌드위치',
    '베이글',
    '랩샌드위치',
    '타코',
    '브리또',
    '퀘사디아',
    '떡볶이',
    '라볶이',
    '순대',
    '튀김',
    '김밥',
    '참치김밥',
    '치즈김밥',
    '불고기김밥',
    '비빔밥',
    '돌솥비빔밥',
    '산채비빔밥',
    '라면',
    '비빔면',
    '칼국수',
    '잔치국수',
    '비빔국수',
    '메밀국수',
    '물냉면',
    '비빔냉면',
    '쫄면',
    '짜장면',
    '짬뽕',
    '우동',
    '마라탕',
    '마라샹궈',
    '탕수육',
    '깐풍기',
    '파스타',
    '스파게티',
    '알리오올리오',
    '토마토파스타',
    '크림파스타',
    '봉골레파스타',
    '라자냐',
    '돈가스',
    '치즈돈가스',
    '제육볶음',
    '불고기',
    '삼겹살',
    '목살구이',
    '갈비찜',
    '오리고기',
    '훈제오리',
    '족발',
    '보쌈',
    '순대국',
    '돼지국밥',
    '해장국',
    '김치찌개',
    '부대찌개',
    '동태찌개',
    '불고기전골',
    '샤브샤브',
    '김치전',
    '해물파전',
    '아이스크림',
    '초콜릿',
    '쿠키',
    '케이크',
    '티라미수',
    '마카롱',
    '도넛',
    '빵',
    '식빵',
    '호밀빵',
    '바게트',
    '크로와상',
    '와플',
    '팬케이크',
    '붕어빵',
    '호떡',
    '과자',
    '젤리',
    '팝콘',
    '콜라',
    '사이다',
    '탄산음료',
    '레몬에이드',
    '자몽에이드',
    '밀크티',
    '버블티',
    '커피',
    '라떼',
    '카페라떼',
    '아메리카노',
    '디카페인 아메리카노',
    '콜드브루',
    '카푸치노',
    '바닐라라떼',
    '녹차라떼',
    '코코아',
    '핫초코',
    '보리차',
    '카모마일차',
    '루이보스차',
    '페퍼민트차',
    '생강차',
    '레몬밤차',
    '홍차',
    '녹차',
    '우롱차',
    '유자차',
    '대추차',
    '주스',
    '스무디',
    '요거트스무디',
    '맥주',
    '소주',
    '와인',
    '막걸리',
    '하이볼',
] as const;
const SUBSTITUTE_GROUPS: SubstituteGroup[] = [
    {
        id: 'grain',
        nutritionHint: '탄수화물 공급원군',
        keywords: ['밥', '죽', '오트밀', '국수', '덮밥', '고구마', '감자'],
        options: ['현미밥', '잡곡밥', '오트밀', '죽', '고구마', '감자'],
    },
    {
        id: 'protein',
        nutritionHint: '단백질 공급원군',
        keywords: ['닭', '생선', '연어', '흰살', '두부', '달걀', '계란', '소고기', '돼지'],
        options: ['닭가슴살', '연어구이', '흰살생선찜', '두부조림', '달걀찜'],
    },
    {
        id: 'vegetable',
        nutritionHint: '저열량 채소군',
        keywords: ['브로콜리', '당근', '배추', '버섯', '시금치', '오이', '샐러드', '채소', '나물'],
        options: ['브로콜리찜', '당근볶음', '양배추볶음', '버섯볶음', '시금치나물', '오이무침', '샐러드'],
    },
    {
        id: 'soup',
        nutritionHint: '국/수프군',
        keywords: [],
        options: ['된장국', '미역국', '콩나물국', '채소수프'],
    },
    {
        id: 'snack',
        nutritionHint: '간식 과일·유제품군',
        keywords: ['바나나', '사과', '배 조각', '키위', '오렌지', '과일', '요거트', '두유', '견과'],
        options: ['바나나', '사과', '배', '키위', '오렌지', '그릭요거트', '무가당 요거트', '두유', '견과류'],
    },
];

const TWO_WEEK_DAYS = 14;
const MEDICATION_TIMING_ORDER: MedicationTiming[] = ['breakfast', 'lunch', 'dinner'];

function medicationTimingLabel(timing: MedicationTiming) {
    if (timing === 'breakfast') {
        return '아침 식후';
    }
    if (timing === 'lunch') {
        return '점심 식후';
    }
    return '저녁 식후';
}

function buildDailyTeaRecommendations(stageType: StageType, plan: DayPlan): TeaRecommendation[] {
    const combinedText = [
        plan.breakfast.summary,
        plan.breakfast.soup,
        plan.lunch.summary,
        plan.lunch.soup,
        plan.dinner.summary,
        plan.dinner.soup,
        plan.snack.summary,
    ].join(' ');
    const recommendations: TeaRecommendation[] = [];
    const addRecommendation = (name: string, reason: string) => {
        if (recommendations.some((item) => item.name === name)) {
            return;
        }
        recommendations.push({ name, reason });
    };

    addRecommendation('보리차', '기본 수분 보충에 좋고 카페인이 없어요.');

    if (stageType === 'chemo' || stageType === 'chemo_2nd') {
        addRecommendation('카모마일차', '속이 예민한 날에 비교적 부담이 적은 무카페인 차예요.');
        addRecommendation('루이보스차', '저녁에도 마시기 쉬운 무카페인 차예요.');
    }

    if (stageType === 'radiation') {
        addRecommendation('배도라지차(무가당)', '목 건조감이 있는 날에 수분 보충용으로 좋아요.');
    }

    if (combinedText.includes('죽') || combinedText.includes('국') || combinedText.includes('수프')) {
        addRecommendation('생강차(연하게)', '따뜻한 온도로 소량 마시면 속이 편안한 데 도움이 돼요.');
    }

    if (combinedText.includes('요거트') || combinedText.includes('두유')) {
        addRecommendation('레몬밤차', '카페인 없이 가볍게 마시기 좋아요.');
    }

    if (combinedText.includes('튀김') || combinedText.includes('볶음') || combinedText.includes('매콤')) {
        addRecommendation('페퍼민트차(연하게)', '식후 더부룩함이 있을 때 부담을 줄이는 데 도움이 돼요.');
    }

    return recommendations.slice(0, 3);
}

function buildDailyCoffeeRecommendations(stageType: StageType, plan: DayPlan): TeaRecommendation[] {
    const combinedText = [
        plan.breakfast.summary,
        plan.lunch.summary,
        plan.dinner.summary,
        plan.snack.summary,
    ].join(' ');
    const recommendations: TeaRecommendation[] = [];
    const addRecommendation = (name: string, reason: string) => {
        if (recommendations.some((item) => item.name === name)) {
            return;
        }
        recommendations.push({ name, reason });
    };

    // 커피는 필수가 아니라 "원할 때만" 선택할 수 있는 옵션으로만 제안한다.
    addRecommendation('디카페인 아메리카노(연하게)', '카페인 민감도가 있는 날에 비교적 부담이 적은 선택지예요.');

    if (stageType !== 'chemo' && stageType !== 'chemo_2nd' && stageType !== 'radiation') {
        addRecommendation('연한 아메리카노(카페인, 소량)', '원할 때만 식후에 반 잔~한 잔 이내로 조심해서 마셔요.');
    }

    if (combinedText.includes('요거트') || combinedText.includes('두유') || combinedText.includes('수프')) {
        addRecommendation('디카페인 라떼(무가당, 저지방 우유/두유)', '속이 예민한 날에는 진하지 않게 소량으로 선택해요.');
    }

    return recommendations.slice(0, 2);
}

function coffeeGuidanceByStage(stageType: StageType) {
    if (stageType === 'chemo' || stageType === 'chemo_2nd' || stageType === 'radiation') {
        return '치료 중 커피는 필수가 아니며, 몸이 예민한 날은 커피를 쉬고 무카페인 차를 우선해 주세요.';
    }
    return '커피는 매일 마실 필요가 없고, 원할 때만 식후 1잔 이내로 제한해 늦은 오후·저녁은 피하세요.';
}

function parseDateKey(dateKey: string) {
    const [year, month, day] = dateKey.split('-').map(Number);
    return new Date(year, month - 1, day);
}

function isSelectableRecordDate(dateKey: string | null, todayKey: string): dateKey is string {
    if (!dateKey || !DATE_KEY_PATTERN.test(dateKey) || dateKey > todayKey) return false;
    return formatDateKey(parseDateKey(dateKey)) === dateKey;
}

function offsetDateKey(baseDateKey: string, offset: number) {
    const date = parseDateKey(baseDateKey);
    date.setDate(date.getDate() + offset);
    return formatDateKey(date);
}

function stripLeadingFieldLabel(value: string, pattern: RegExp) {
    const normalized = value.trim();
    if (!normalized) {
        return '미입력';
    }
    const stripped = normalized.replace(pattern, '').trim();
    return stripped || '미입력';
}

type PortionGuideItem = {
    name: string;
    amount: string;
};

type MealPlanItem = DayPlan['breakfast'];

function stripPortionLabel(rawName: string) {
    const [name] = rawName.split(' · ');
    return name.trim();
}

function isFruitName(name: string) {
    const normalized = name.replace(/\s+/g, '');
    return (
        normalized.includes('바나나') ||
        normalized.includes('사과') ||
        normalized.includes('배') ||
        normalized.includes('키위') ||
        normalized.includes('딸기') ||
        normalized.includes('베리') ||
        normalized.includes('과일')
    );
}

function baseAmountByFoodName(name: string, slot: MealSlot) {
    const normalized = name.replace(/\s+/g, '');

    if (
        normalized.includes('현미밥') ||
        normalized.includes('잡곡밥') ||
        normalized.includes('귀리밥') ||
        normalized.includes('보리밥') ||
        normalized.includes('흑미밥') ||
        normalized.includes('기장밥') ||
        normalized.includes('수수밥') ||
        normalized.includes('렌틸콩밥') ||
        normalized.includes('퀴노아잡곡밥') ||
        normalized.includes('곤드레밥')
    ) {
        if (normalized.includes('소량')) {
            return '반 공기(90~100g)';
        }
        return slot === 'dinner' ? '반 공기~2/3공기(100~120g)' : '2/3공기(110~130g)';
    }
    if (normalized.includes('죽')) {
        return '1공기(220~250g)';
    }
    if (normalized.includes('덮밥')) {
        return '2/3공기(180~200g)';
    }
    if (normalized.includes('국수')) {
        return '1공기(180g)';
    }
    if (normalized.includes('닭가슴살') || normalized.includes('닭안심')) {
        return '손바닥 크기 1장(90~100g)';
    }
    if (normalized.includes('연어')) {
        return '한 토막(80~100g)';
    }
    if (normalized.includes('고등어')) {
        return '반 마리(90~100g)';
    }
    if (normalized.includes('대구살')) {
        return '한 토막(80~90g)';
    }
    if (normalized.includes('흰살생선')) {
        return '한 토막(80~90g)';
    }
    if (normalized.includes('생선')) {
        return '반 마리 또는 한 토막(80~100g)';
    }
    if (normalized.includes('소고기')) {
        return '한 줌(70~80g)';
    }
    if (normalized.includes('돼지안심')) {
        return '한 줌(70~80g)';
    }
    if (normalized.includes('두부')) {
        return normalized.includes('연두부') ? '1/2모(150g)' : '1/3모(100g)';
    }
    if (normalized.includes('달걀')) {
        return '달걀 1~2개 분량(90~120g)';
    }
    if (normalized.includes('콩불고기')) {
        return '1/2컵(80g)';
    }
    if (normalized.includes('무가당요거트')) {
        return '1/2컵(100g)';
    }
    if (normalized.includes('그릭요거트')) {
        return '1/2컵(90g)';
    }
    if (normalized.includes('두유')) {
        return '1팩 또는 1컵(150~190ml)';
    }
    if (normalized.includes('리코타치즈')) {
        return '작은 스푼 3~4큰술(50~60g)';
    }
    if (normalized.includes('오트밀')) {
        return '1/3컵(35~40g)';
    }
    if (normalized.includes('병아리콩')) {
        return '1/3컵(50~60g)';
    }
    if (normalized.includes('아몬드') || normalized.includes('호두') || normalized.includes('견과')) {
        return '한 줌의 절반(10~15g)';
    }
    if (normalized.includes('바나나')) {
        return '중간 크기 1/2개(50g)';
    }
    if (normalized.includes('사과')) {
        return '중간 크기 1/4개(60g)';
    }
    if (normalized.includes('배')) {
        return '중간 크기 1/4개(70g)';
    }
    if (normalized.includes('키위')) {
        return '1/2개(50g)';
    }
    if (normalized.includes('딸기')) {
        return '3~4개(60g)';
    }
    if (normalized.includes('베리')) {
        return '한 줌(50~60g)';
    }
    if (normalized.includes('브로콜리')) {
        return '작은 송이 5~6개(70g)';
    }
    if (normalized.includes('토마토')) {
        return '중간 크기 1/2개 또는 방울토마토 5~6개(70g)';
    }
    if (normalized.includes('파프리카')) {
        return '1/3개(50~60g)';
    }
    if (normalized.includes('청경채')) {
        return '작은 포기 1개(60~70g)';
    }
    if (normalized.includes('숙주') || normalized.includes('콩나물')) {
        return '작은 접시 1개(60~70g)';
    }
    if (normalized.includes('연근') || normalized.includes('우엉')) {
        return '2~3큰술(40~50g)';
    }
    if (normalized.includes('무나물') || normalized.includes('배추찜') || normalized.includes('양배추찜')) {
        return '작은 접시 1개(60g)';
    }
    if (normalized.includes('단호박')) {
        return '작은 조각 2~3개(70~90g)';
    }
    if (normalized.includes('당근볶음')) {
        return '2~3큰술(40~50g)';
    }
    if (normalized.includes('버섯볶음') || normalized.includes('새송이버섯') || normalized.includes('구운버섯')) {
        return '작은 접시 1개(50g)';
    }
    if (normalized.includes('시금치')) {
        return '2~3젓가락(40g)';
    }
    if (normalized.includes('오이무침')) {
        return '작은 접시 1개(50g)';
    }
    if (normalized.includes('애호박볶음')) {
        return '작은 접시 1개(50g)';
    }
    if (
        normalized.includes('채소볶음') ||
        normalized.includes('채소무침') ||
        normalized.includes('구운채소') ||
        normalized.includes('나물') ||
        normalized.includes('샐러드')
    ) {
        return '작은 접시 1개(50~60g)';
    }
    if (normalized.includes('국') || normalized.includes('수프') || normalized.includes('육수')) {
        return '1컵(180~200ml)';
    }
    if (normalized === '물' || normalized.includes('따뜻한물')) {
        return '1컵(200ml)';
    }

    return slot === 'snack' ? '1회 간식 소량(40~80g)' : '작은 반찬 1접시(40~60g)';
}

function mealPortionGuideFromPlan(meal: MealPlanItem, slot: MealSlot) {
    const baseNames =
        slot === 'snack'
            ? [meal.main, ...meal.sides, meal.soup]
            : mealItemsFromSuggestion(meal, slot);

    const uniqueNames = Array.from(
        new Set(
            baseNames
                .map((name) => name.trim())
                .filter((name) => name.length > 0)
        )
    );

    if (meal.nutritionUnavailable) {
        return {
            items: uniqueNames.map((name) => ({ name, amount: '개인 섭취량 확인 필요' })),
            notes: ['개인 섭취량은 의료진과 정한 기준을 따라 주세요. 영양 구성에서는 계산에 사용한 예시 분량을 확인할 수 있어요.'],
        };
    }
    const items: PortionGuideItem[] = uniqueNames.map((name) => ({
        name,
        amount: baseAmountByFoodName(name, slot),
    }));

    const notes: string[] = ['일반적인 1인분 참고량이에요. 치료 중 식사량은 의료진의 안내를 먼저 따라 주세요.'];
    const grainIndex = items.findIndex((item) => {
        const normalized = item.name.replace(/\s+/g, '');
        return (
            normalized.includes('밥') || normalized.includes('죽') || normalized.includes('덮밥') || normalized.includes('국수')
        );
    });

    if (grainIndex >= 0 && items.some((item) => isFruitName(item.name))) {
        items[grainIndex] = {
            ...items[grainIndex],
            amount: '반 공기(90~100g)',
        };
        notes.push('곡류와 과일이 함께 있을 때는 곡류를 반 공기 기준으로 줄여 과식을 방지해요.');
    }

    if (slot === 'snack') {
        const fruitCount = items.filter((item) => isFruitName(item.name)).length;
        if (fruitCount >= 2) {
            notes.push('간식 과일은 합쳐서 1회(80~100g) 이내로 조절해 당류를 관리해요.');
        }
        if (items.some((item) => item.name.includes('요거트') || item.name.includes('두유'))) {
            notes.push('요거트·두유는 무가당 제품을 우선으로 선택해요.');
        }
    } else {
        notes.push('먹기 편한 속도로 천천히 드세요.');
    }

    return { items, notes };
}

function mealTrackNamesWithPortion(meal: MealPlanItem, slot: MealSlot) {
    const guide = mealPortionGuideFromPlan(meal, slot);
    return guide.items.map((item) => meal.nutritionUnavailable ? item.name : `${item.name} · ${item.amount}`);
}

function getStoreKey(userId: string) {
    return `${STORAGE_PREFIX}:${userId}`;
}

function getTreatmentMetaKey(userId: string) {
    return `${TREATMENT_META_PREFIX}:${userId}`;
}

function parseTreatmentMeta(raw: string | null): TreatmentMeta | null {
    if (!raw) {
        return null;
    }

    try {
        const parsed = JSON.parse(raw) as Partial<TreatmentMeta>;
        if (typeof parsed.cancerType !== 'string' || !parsed.cancerType.trim()) {
            return null;
        }

        return {
            cancerType: parsed.cancerType.trim(),
            cancerStage: typeof parsed.cancerStage === 'string' ? parsed.cancerStage.trim() : '',
            updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        };
    } catch {
        return null;
    }
}

function parseTreatmentMetaFromUnknown(raw: unknown): TreatmentMeta | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }

    const parsed = raw as Partial<TreatmentMeta>;
    if (typeof parsed.cancerType !== 'string' || !parsed.cancerType.trim()) {
        return null;
    }

    return {
        cancerType: parsed.cancerType.trim(),
        cancerStage: typeof parsed.cancerStage === 'string' ? parsed.cancerStage.trim() : '',
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
}

function parseMedicationNamesFromUnknown(raw: unknown) {
    if (!Array.isArray(raw)) {
        return [];
    }

    return Array.from(
        new Set(
            raw.filter((item): item is string => typeof item === 'string')
                .map((item) => item.trim())
                .filter(Boolean)
        )
    );
}

function parseMedicationSchedulesFromUnknown(raw: unknown) {
    if (!Array.isArray(raw)) {
        return [];
    }

    const seen = new Set<string>();
    return raw
        .filter((item): item is MedicationSchedule => {
            if (!item || typeof item !== 'object') {
                return false;
            }
            if (typeof item.name !== 'string' || !item.name.trim()) {
                return false;
            }
            if (typeof item.category !== 'string' || !item.category.trim()) {
                return false;
            }
            return item.timing === 'breakfast' || item.timing === 'lunch' || item.timing === 'dinner';
        })
        .map((item, index) => ({
            id: typeof item.id === 'string' && item.id.trim() ? item.id : `med-metadata-${index}-${item.name}`,
            name: item.name.trim(),
            category: item.category.trim(),
            timing: item.timing,
            ...readScheduleDetails(item),
        }))
        .filter((item) => {
            const key = `${item.timing}|${'timingLabel' in item ? item.timingLabel : ''}|${'weekday' in item ? item.weekday : ''}|${item.category.toLowerCase()}|${item.name.toLowerCase()}`;
            if (seen.has(key)) {
                return false;
            }
            seen.add(key);
            return true;
        });
}

function parseDietSignalsFromUnknown(raw: unknown) {
    if (!Array.isArray(raw)) {
        return [] as string[];
    }

    const normalized = raw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean);

    return Array.from(new Set(normalized)).slice(0, 8);
}

function normalizePreferenceList(value: unknown) {
    if (!Array.isArray(value)) {
        return [] as PreferenceType[];
    }

    return Array.from(
        new Set(value.filter((item): item is PreferenceType => PREFERENCE_KEYS.has(item as PreferenceType)))
    );
}

function normalizeDailyPreferencesRecord(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {} as Record<string, PreferenceType[]>;
    }

    return Object.fromEntries(
        Object.entries(raw as Record<string, unknown>).map(([dateKey, values]) => [
            dateKey,
            normalizePreferenceList(values),
        ])
    );
}

function readIamfineMetadata(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {
            treatmentMeta: null as TreatmentMeta | null,
            medications: [] as string[],
            medicationSchedules: [] as MedicationSchedule[],
            additionalConditions: [] as AdditionalCondition[],
            recentDietSignals: [] as string[],
            dailyPreferences: {} as Record<string, PreferenceType[]>,
            dailyLogs: {} as Record<string, DayLog>,
        };
    }

    const root = raw as Record<string, unknown>;
    const namespaced = root[USER_METADATA_NAMESPACE];
    if (!namespaced || typeof namespaced !== 'object' || Array.isArray(namespaced)) {
        return {
            treatmentMeta: null as TreatmentMeta | null,
            medications: [] as string[],
            medicationSchedules: [] as MedicationSchedule[],
            additionalConditions: [] as AdditionalCondition[],
            recentDietSignals: [] as string[],
            dailyPreferences: {} as Record<string, PreferenceType[]>,
            dailyLogs: {} as Record<string, DayLog>,
        };
    }

    const scoped = namespaced as Record<string, unknown>;
    return {
        treatmentMeta: parseTreatmentMetaFromUnknown(scoped.treatmentMeta),
        medications: parseMedicationNamesFromUnknown(scoped.medications),
        medicationSchedules: parseMedicationSchedulesFromUnknown(scoped.medicationSchedules),
        additionalConditions: parseAdditionalConditionsFromUnknown(scoped.additionalConditions),
        recentDietSignals: parseDietSignalsFromUnknown(scoped.recentDietSignals),
        dailyPreferences: normalizeDailyPreferencesRecord(scoped.dailyPreferences),
        dailyLogs: parseMetadataDailyLogsFromUnknown(scoped.dailyLogs),
    };
}

function hasVolatileDietMetadata(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return false;
    }

    const root = raw as Record<string, unknown>;
    const namespaced = root[USER_METADATA_NAMESPACE];
    if (!namespaced || typeof namespaced !== 'object' || Array.isArray(namespaced)) {
        return false;
    }

    const scoped = namespaced as Record<string, unknown>;
    return 'recentDietSignals' in scoped || 'dailyPreferences' in scoped || 'dailyLogs' in scoped;
}

function isRecordObject(raw: unknown): raw is Record<string, unknown> {
    return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);
}

function normalizeMedicationNames(raw: unknown) {
    if (!Array.isArray(raw)) {
        return [] as string[];
    }

    return Array.from(
        new Set(
            raw.filter((item): item is string => typeof item === 'string')
                .map((item) => item.trim())
                .filter(Boolean)
        )
    );
}

function parseMedicationHistoryFromUnknown(raw: unknown) {
    if (!Array.isArray(raw)) {
        return [] as MedicationHistory[];
    }

    return raw
        .filter((item): item is MedicationHistory => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                return false;
            }
            const candidate = item as Partial<MedicationHistory>;
            if (typeof candidate.name !== 'string' || !candidate.name.trim()) {
                return false;
            }
            if (candidate.action !== 'add' && candidate.action !== 'remove') {
                return false;
            }
            if (typeof candidate.date !== 'string' || !Number.isFinite(Date.parse(candidate.date))) {
                return false;
            }
            return true;
        })
        .map((item) => ({
            name: item.name.trim(),
            action: item.action,
            date: item.date,
        }));
}

function parseStore(raw: string | null): DietStore {
    if (!raw) {
        return DEFAULT_STORE;
    }

    try {
        const parsed = JSON.parse(raw) as Partial<DietStore>;
        const normalizePreferences = (value: unknown): PreferenceType[] => {
            if (!Array.isArray(value)) {
                return [];
            }

            return value.filter((item): item is PreferenceType => PREFERENCE_KEYS.has(item as PreferenceType));
        };

        const dailyPreferences =
            parsed.dailyPreferences && typeof parsed.dailyPreferences === 'object'
                ? Object.fromEntries(
                      Object.entries(parsed.dailyPreferences).map(([dateKey, values]) => [
                          dateKey,
                          normalizePreferences(values),
                      ])
                  )
                : {};
        const legacyPreferences = normalizePreferences(parsed.preferences);
        const carryPreferences = normalizePreferences(parsed.carryPreferences);
        const medicationSchedules = Array.isArray(parsed.medicationSchedules)
            ? parsed.medicationSchedules
                  .filter((item): item is MedicationSchedule => {
                      if (!item || typeof item !== 'object') {
                          return false;
                      }
                      if (typeof item.name !== 'string' || !item.name.trim()) {
                          return false;
                      }
                      if (typeof item.category !== 'string' || !item.category.trim()) {
                          return false;
                      }
                      return item.timing === 'breakfast' || item.timing === 'lunch' || item.timing === 'dinner';
                  })
                  .map((item, index) => ({
                      id: typeof item.id === 'string' && item.id.trim() ? item.id : `med-${index}-${item.name}`,
                      name: item.name.trim(),
                      category: item.category.trim(),
                      timing: item.timing,
                      ...readScheduleDetails(item),
                  }))
            : [];
        const parsedLogs =
            parsed.logs && typeof parsed.logs === 'object' && !Array.isArray(parsed.logs)
                ? Object.entries(parsed.logs as Record<string, unknown>).reduce(
                      (acc, [dateKey, value]) => {
                          if (!DATE_KEY_PATTERN.test(dateKey)) {
                              return acc;
                          }
                          const parsedLog = parseDayLogFromUnknown(value, dateKey);
                          if (!parsedLog) {
                              return acc;
                          }
                          acc[dateKey] = parsedLog;
                          return acc;
                      },
                      {} as Record<string, DayLog>
                  )
                : {};
        const normalizedMedications = normalizeMedicationNames(parsed.medications);
        const fallbackMedicationNamesFromSchedules = Array.from(
            new Set(medicationSchedules.map((item) => item.name.trim()).filter(Boolean))
        );
        const mergedMedicationNames =
            normalizedMedications.length > 0 ? normalizedMedications : fallbackMedicationNamesFromSchedules;

        return {
            logs: parsedLogs,
            medications: mergedMedicationNames,
            medicationHistory: parseMedicationHistoryFromUnknown(parsed.medicationHistory),
            medicationSchedules,
            preferences: legacyPreferences,
            dailyPreferences,
            carryPreferences: carryPreferences.length > 0 ? carryPreferences : legacyPreferences,
        };
    } catch {
        return DEFAULT_STORE;
    }
}

function parseTrackItemsFromUnknown(raw: unknown, slot: MealSlot, dateKey: string) {
    if (!Array.isArray(raw)) {
        return [] as TrackItem[];
    }

    return raw
        .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
        .map((item, index): TrackItem | null => {
            const candidate = item as Partial<TrackItem>;
            const normalizedName =
                typeof candidate.name === 'string' ? candidate.name.replace(/\s+/g, ' ').trim() : '';
            if (!normalizedName) {
                return null;
            }
            const eaten = Boolean(candidate.eaten);
            const notEaten = eaten ? false : Boolean(candidate.notEaten);

            return {
                id:
                    typeof candidate.id === 'string' && candidate.id.trim()
                        ? candidate.id
                        : `${dateKey}-${slot}-server-${index}`,
                name: normalizedName,
                eaten,
                notEaten,
                isManual: Boolean(candidate.isManual),
                servings:
                    typeof candidate.servings === 'number' && Number.isFinite(candidate.servings)
                        ? Math.max(1, Math.min(8, Math.round(candidate.servings)))
                        : 1,
            } satisfies TrackItem;
        })
        .filter((item): item is TrackItem => Boolean(item));
}

function parseDayLogFromUnknown(raw: unknown, dateKey: string): DayLog | null {
    let normalizedRaw = raw;
    if (typeof normalizedRaw === 'string') {
        try {
            normalizedRaw = JSON.parse(normalizedRaw) as unknown;
        } catch {
            return null;
        }
    }

    if (!isRecordObject(normalizedRaw)) {
        return null;
    }

    const candidate = normalizedRaw as Partial<DayLog>;
    const mealsRaw =
        isRecordObject(candidate.meals)
            ? (candidate.meals as Partial<Record<MealSlot, unknown>>)
            : {};

    return {
        meals: {
            breakfast: parseTrackItemsFromUnknown(mealsRaw.breakfast, 'breakfast', dateKey),
            lunch: parseTrackItemsFromUnknown(mealsRaw.lunch, 'lunch', dateKey),
            dinner: parseTrackItemsFromUnknown(mealsRaw.dinner, 'dinner', dateKey),
            snack: parseTrackItemsFromUnknown(mealsRaw.snack, 'snack', dateKey),
        },
        memo: typeof candidate.memo === 'string' ? candidate.memo.trim() : '',
        medicationTakenIds: Array.isArray(candidate.medicationTakenIds)
            ? Array.from(
                  new Set(
                      candidate.medicationTakenIds
                          .filter((item): item is string => typeof item === 'string')
                          .map((item) => item.trim())
                          .filter(Boolean)
                  )
              ).slice(0, 200)
            : [],
    };
}

function parseServerDietLogs(raw: unknown) {
    if (!Array.isArray(raw)) {
        return {} as Record<string, DayLog>;
    }

    return raw.reduce(
        (acc, item) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                return acc;
            }

            const row = item as {
                date_key?: unknown;
                log_payload?: unknown;
            };
            const dateKey = typeof row.date_key === 'string' ? row.date_key.trim() : '';
            if (!DATE_KEY_PATTERN.test(dateKey)) {
                return acc;
            }

            const parsedLog = parseDayLogFromUnknown(row.log_payload, dateKey);
            if (!parsedLog) {
                return acc;
            }

            acc[dateKey] = parsedLog;
            return acc;
        },
        {} as Record<string, DayLog>
    );
}

function compactMetadataDailyLogs(logs: Record<string, DayLog>) {
    const sortedKeys = Object.keys(logs)
        .filter((key) => DATE_KEY_PATTERN.test(key))
        .sort((a, b) => b.localeCompare(a))
        .slice(0, METADATA_DAILY_LOG_LIMIT);

    return sortedKeys.reduce(
        (acc, dateKey) => {
            const value = logs[dateKey];
            if (value) {
                acc[dateKey] = value;
            }
            return acc;
        },
        {} as Record<string, DayLog>
    );
}

function parseMetadataDailyLogsFromUnknown(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {} as Record<string, DayLog>;
    }

    const parsed = Object.entries(raw as Record<string, unknown>).reduce(
        (acc, [dateKey, value]) => {
            if (!DATE_KEY_PATTERN.test(dateKey)) {
                return acc;
            }

            const parsedLog = parseDayLogFromUnknown(value, dateKey);
            if (!parsedLog) {
                return acc;
            }

            acc[dateKey] = parsedLog;
            return acc;
        },
        {} as Record<string, DayLog>
    );

    return compactMetadataDailyLogs(parsed);
}

function isDietLogTableMissingError(raw: unknown) {
    if (!raw || typeof raw !== 'object') {
        return false;
    }

    const candidate = raw as {
        code?: string;
        message?: string;
        details?: string;
        hint?: string;
    };

    if (candidate.code === 'PGRST205') {
        return true;
    }

    const message = `${candidate.message ?? ''} ${candidate.details ?? ''} ${candidate.hint ?? ''}`.toLowerCase();
    if (!message.includes(DIET_DAILY_LOGS_TABLE)) {
        return false;
    }

    return (
        message.includes('not found') ||
        message.includes('could not find') ||
        message.includes('relation') ||
        message.includes('does not exist')
    );
}

function makeTrackItems(dateKey: string, slot: MealSlot, names: string[]) {
    return names.map((name, index) => ({
        id: `${dateKey}-${slot}-${index}`,
        name,
        eaten: false,
        notEaten: false,
        isManual: false,
        servings: 1,
    }));
}

function buildDefaultLog(dateKey: string, plan: DayPlan): DayLog {
    return {
        meals: {
            breakfast: makeTrackItems(dateKey, 'breakfast', mealTrackNamesWithPortion(plan.breakfast, 'breakfast')),
            lunch: makeTrackItems(dateKey, 'lunch', mealTrackNamesWithPortion(plan.lunch, 'lunch')),
            dinner: makeTrackItems(dateKey, 'dinner', mealTrackNamesWithPortion(plan.dinner, 'dinner')),
            snack: makeTrackItems(dateKey, 'snack', mealTrackNamesWithPortion(plan.snack, 'snack')),
        },
        memo: '',
        medicationTakenIds: [],
    };
}

function normalizeText(input: string) {
    return input.trim().toLowerCase();
}

function normalizeManualMealName(input: string) {
    return normalizeFoodQuery(input.replace(/\s+/g, ' '));
}

/** Keep what was typed, amounts included. Only " · " is reserved for portion labels. */
function cleanMealName(input: string) {
    return input.replace(/\s*·\s*/g, '·').replace(/\s+/g, ' ').trim();
}

function compactFoodText(input: string) {
    return input.toLowerCase().replace(/[^0-9a-zA-Z가-힣]/g, '');
}

function searchManualFoodCandidates(query: string, candidates: string[], maxResults = 20) {
    return searchFoods(query, candidates, maxResults).map((result) => result.name);
}

function findSubstituteGroup(foodName: string, slot: MealSlot) {
    const normalizedName = compactFoodText(stripPortionLabel(foodName).replace(/\([^)]*\)/g, ''));
    if (!normalizedName) {
        return null;
    }

    // The ending names the dish: 버섯맑은국 is a soup, while 콩나물무침 is not.
    const groupId = slot === 'snack' ? 'snack' : /(?:국|탕|찌개|전골|수프)$/.test(normalizedName) ? 'soup' : null;
    if (groupId) {
        return SUBSTITUTE_GROUPS.find((group) => group.id === groupId) ?? null;
    }

    return (
        SUBSTITUTE_GROUPS.find((group) =>
            group.keywords.some((keyword) => normalizedName.includes(compactFoodText(keyword)))
        ) ?? null
    );
}

function buildSubstituteCandidates(foodName: string, slot: MealSlot, fallbackCandidates: string[], avoidedIngredients: AvoidedIngredient[] = []) {
    const normalizedCurrent = normalizeManualMealName(stripPortionLabel(foodName));
    const matchedGroup = findSubstituteGroup(normalizedCurrent, slot);
    const groupCandidates = (matchedGroup?.options ?? [])
        .map((name) => normalizeManualMealName(name))
        .filter(Boolean)
        .filter((name) => name !== normalizedCurrent);

    const similarCandidates = searchManualFoodCandidates(normalizedCurrent, fallbackCandidates, 8)
        .map((name) => normalizeManualMealName(name))
        .filter((name) => name && name !== normalizedCurrent);

    const merged = Array.from(new Set([...groupCandidates, ...similarCandidates]))
        .filter((name) => !matchesAvoidedIngredient(name, avoidedIngredients)).slice(0, 8);

    return {
        hint: matchedGroup?.nutritionHint ?? '비슷한 종류 · 영양량은 달라요',
        options: merged,
    };
}

function eatenTrackItems(log: DayLog) {
    return SLOT_ORDER.flatMap((slot) => log.meals[slot].filter((item) => item.eaten));
}

function countKeywordsByItems(items: Array<Pick<TrackItem, 'name' | 'servings'>>, keywords: string[]) {
    const normalizedKeywords = keywords.map((keyword) => normalizeText(keyword));
    return items.reduce((count, item) => {
        const normalizedName = normalizeText(stripPortionLabel(item.name)).replace(/\(1인분\)\s*$/, '');
        const matched = normalizedKeywords.some((keyword) => normalizedName.includes(keyword));
        if (!matched) {
            return count;
        }
        const servingCount = Math.max(1, Math.round(item.servings ?? 1));
        return count + servingCount;
    }, 0);
}

function includesAnyKeyword(text: string, keywords: string[]) {
    const normalized = normalizeText(text);
    return keywords.some((keyword) => normalized.includes(keyword));
}

function countKeywords(text: string, keywords: string[]) {
    const normalized = normalizeText(text);
    return keywords.reduce((count, keyword) => count + (normalized.includes(keyword) ? 1 : 0), 0);
}

function preferenceLabel(key: PreferenceType) {
    return PREFERENCE_OPTIONS.find((option) => option.key === key)?.label ?? key;
}

function uniqueRecipeSteps(steps: string[]) {
    const seen = new Set<string>();
    const unique: string[] = [];

    steps.forEach((rawStep) => {
        const step = rawStep.trim();
        if (!step || seen.has(step)) {
            return;
        }
        seen.add(step);
        unique.push(step);
    });

    return unique;
}

function mergePreferences(...lists: Array<PreferenceType[]>) {
    const merged = new Set<PreferenceType>();
    lists.forEach((list) => {
        list.forEach((item) => merged.add(item));
    });
    return Array.from(merged);
}

function recommendPreferencesByRecentLogs(logs: Record<string, DayLog>, todayKey: string) {
    const eatenItems = Array.from({ length: TWO_WEEK_DAYS }, (_, index) => {
        const dateKey = offsetDateKey(todayKey, -index);
        const log = logs[dateKey];
        if (!log) {
            return [] as TrackItem[];
        }
        return eatenTrackItems(log);
    }).flat();

    if (eatenItems.length === 0) {
        return ['healthy', 'vegetable', 'high_protein'] as PreferenceType[];
    }

    const suggestions: PreferenceType[] = [];
    const add = (value: PreferenceType) => {
        if (!suggestions.includes(value)) {
            suggestions.push(value);
        }
    };

    const proteinCount = countKeywordsByItems(eatenItems, ['닭', '생선', '연어', '두부', '달걀', '콩', '요거트', '두유']);
    const fishCount = countKeywordsByItems(eatenItems, ['생선', '연어', '고등어', '대구', '참치']);
    const flourCount = countKeywordsByItems(eatenItems, ['빵', '라면', '면', '파스타', '피자', '도넛']);
    const sweetCount = countKeywordsByItems(eatenItems, ['케이크', '쿠키', '과자', '초콜릿', '탄산', '아이스크림']);
    const spicyCount = countKeywordsByItems(eatenItems, ['매운', '떡볶이', '불닭', '짬뽕']);
    const pizzaCount = countKeywordsByItems(eatenItems, ['피자', '치즈피자', '페퍼로니피자', '불고기피자']);
    const friedChickenCount = countKeywordsByItems(eatenItems, ['치킨', '후라이드치킨', '양념치킨', '간장치킨', '닭강정']);
    const sandwichCount = countKeywordsByItems(eatenItems, ['샌드위치', '햄버거', '치즈버거', '토스트']);
    const beefCount = countKeywordsByItems(eatenItems, ['소고기', '불고기', '스테이크', '안심']);
    const porkCount = countKeywordsByItems(eatenItems, ['돼지고기', '삼겹살', '목살', '제육', '돈가스']);
    const chickenCount = countKeywordsByItems(eatenItems, ['닭고기', '닭가슴살', '닭다리', '닭안심']);
    const duckCount = countKeywordsByItems(eatenItems, ['오리고기', '오리', '훈제오리']);

    if (pizzaCount >= 2) {
        add('pizza');
    }
    if (friedChickenCount >= 2) {
        add('fried_chicken');
    }
    if (sandwichCount >= 2) {
        add('sandwich');
    }
    if (beefCount >= 2) {
        add('beef');
    }
    if (porkCount >= 2) {
        add('pork');
    }
    if (chickenCount >= 3 && friedChickenCount < 2) {
        add('chicken');
    }
    if (duckCount >= 2) {
        add('duck');
    }

    if (proteinCount < 6) {
        add('high_protein');
    }
    if (fishCount < 3) {
        add('fish');
    }
    if (flourCount + sweetCount >= 6) {
        add('healthy');
        add('digestive');
    }
    if (spicyCount >= 4) {
        add('bland');
    }
    if (suggestions.length < 3) {
        add('vegetable');
    }
    if (suggestions.length < 3) {
        add('warm_food');
    }

    return suggestions.slice(0, 8);
}

function recommendAdaptivePreferencesByRecentLogs(logs: Record<string, DayLog>, referenceDateKey: string) {
    const lookbackKeys = Array.from({ length: TWO_WEEK_DAYS }, (_, index) => offsetDateKey(referenceDateKey, -(index + 1)));
    const lookbackItems = lookbackKeys
        .map((dateKey) => {
            const log = logs[dateKey];
            if (!log) {
                return [] as TrackItem[];
            }
            return eatenTrackItems(log);
        })
        .flat();

    if (lookbackItems.length === 0) {
        return [] as PreferenceType[];
    }

    const suggestions: PreferenceType[] = [];
    const add = (value: PreferenceType) => {
        if (!suggestions.includes(value)) {
            suggestions.push(value);
        }
    };

    const flourKeywords = ['빵', '라면', '면', '파스타', '피자', '도넛'];
    const sugarKeywords = ['케이크', '쿠키', '과자', '초콜릿', '탄산', '아이스크림'];
    const proteinKeywords = ['닭', '생선', '연어', '두부', '달걀', '콩', '요거트', '두유'];
    const vegetableKeywords = ['브로콜리', '양배추', '시금치', '오이', '당근', '버섯', '샐러드', '채소'];
    const spicyKeywords = ['매운', '불닭', '짬뽕', '떡볶이'];

    const flourSugarCount = countKeywordsByItems(lookbackItems, flourKeywords) + countKeywordsByItems(lookbackItems, sugarKeywords);
    const proteinCount = countKeywordsByItems(lookbackItems, proteinKeywords);
    const vegetableCount = countKeywordsByItems(lookbackItems, vegetableKeywords);
    const spicyCount = countKeywordsByItems(lookbackItems, spicyKeywords);

    if (flourSugarCount >= 8) {
        add('healthy');
        add('digestive');
    }
    if (proteinCount < 6) {
        add('high_protein');
    }
    if (vegetableCount < 6) {
        add('vegetable');
    }
    if (spicyCount >= 4) {
        add('bland');
    }

    const yesterdayLog = logs[offsetDateKey(referenceDateKey, -1)];
    if (yesterdayLog) {
        const yesterdayItems = eatenTrackItems(yesterdayLog);
        const yesterdayFlourSugar =
            countKeywordsByItems(yesterdayItems, flourKeywords) + countKeywordsByItems(yesterdayItems, sugarKeywords);
        const heavyKeywords = ['튀김', '치킨', '야식', '술', '맥주', '소주', '족발', '보쌈'];
        const heavyCount = countKeywordsByItems(yesterdayItems, heavyKeywords);
        if (yesterdayFlourSugar + heavyCount >= 3) {
            add('healthy');
            add('digestive');
            add('low_salt');
        }
    }

    return suggestions.slice(0, 4);
}

// Shared between visits: a save started while leaving finishes before the next load reads the account.
const logSaveQueue = createSerialLogSaveQueue();

type ServerLogRow = { log_payload: unknown; updated_at: string | null };

/** A day is kept as text to compare it with what the account holds. */
const parseSignature = (signature = 'null') => JSON.parse(signature) as DayLog | null;

/** The day as it should be now: what was not sent from here together with what the account got meanwhile. */
function joinWithServer(dateKey: string, pending: PendingLog, row: ServerLogRow | undefined) {
    const log = parseDayLogFromUnknown(pending.log, dateKey);
    const server = row ? parseDayLogFromUnknown(row.log_payload, dateKey) : null;
    if (!log || !server) return log;
    const [before, sent] = [pending.before, pending.sent].map((raw) => parseDayLogFromUnknown(raw, dateKey) ?? undefined);
    return joinPendingLog({ log, before, sent, editedAt: pending.editedAt }, server, row?.updated_at);
}

/** Send what this device still holds. It never touches screen state, so it is safe after leaving. */
function sendUnsentLogs(userId: string) {
    return logSaveQueue.enqueue(() => sendPendingLogs(localStorage, userId, async (pending) => {
        if (!supabase) return false;
        const { data } = await supabase.auth.getSession();
        if (data.session?.user.id !== userId) return false;
        const { data: rows, error: readError } = await supabase
            .from(DIET_DAILY_LOGS_TABLE)
            .select('date_key, log_payload, updated_at')
            .eq('user_id', userId)
            .in('date_key', Object.keys(pending));
        if (readError) return false;
        const { error } = await supabase.from(DIET_DAILY_LOGS_TABLE).upsert(
            Object.entries(pending).flatMap(([dateKey, item]) => {
                const row = rows.find((saved) => saved.date_key === dateKey);
                const log = joinWithServer(dateKey, item, row);
                return log ? [{ user_id: userId, date_key: dateKey, log_payload: log, updated_at: lastChangedAt(item.editedAt, row?.updated_at) }] : [];
            }),
            { onConflict: 'user_id,date_key' }
        );
        return !error;
    }));
}

export default function DietPage() {
    const todayKey = useKoreaToday();
    const searchParams = useSearchParams();
    const router = useRouter();

    const [loading, setLoading] = useState(true);
    const [storeReady, setStoreReady] = useState(false);
    const dailyLogsStorageModeRef = useRef<DailyLogsStorageMode>('unknown');
    const [userId, setUserId] = useState<string | null>(null);
    const [accountStartDateKey, setAccountStartDateKey] = useState(todayKey);
    const [profile, setProfile] = useState<ProfileRow | null>(null);
    const [treatmentMeta, setTreatmentMeta] = useState<TreatmentMeta | null>(null);
    const [stages, setStages] = useState<TreatmentStageRow[]>([]);

    const [logs, setLogs] = useState<Record<string, DayLog>>({});
    const logsRef = useRef<Record<string, DayLog>>({});
    const [medications, setMedications] = useState<string[]>([]);
    const [medicationSchedules, setMedicationSchedules] = useState<MedicationSchedule[]>([]);
    const [additionalConditions, setAdditionalConditions] = useState<AdditionalCondition[]>([]);
    const [medicationCabinet, setMedicationCabinet] = useState<CabinetMedication[]>([]);
    const [dailyPreferences, setDailyPreferences] = useState<Record<string, PreferenceType[]>>({});
    const [carryPreferences, setCarryPreferences] = useState<PreferenceType[]>([]);
    const [draftTodayPreferences, setDraftTodayPreferences] = useState<PreferenceType[]>([]);
    const [proposalRequested, setProposalRequested] = useState(false);
    const [showTodayPreferencePanel, setShowTodayPreferencePanel] = useState(false);
    const [foodPersonalization, setFoodPersonalization] = useState(() => parseFoodPersonalization(null));

    const requestedRecordDate = searchParams.get('date');
    const selectedDate = isSelectableRecordDate(requestedRecordDate, todayKey) ? requestedRecordDate : todayKey;
    const requestedRecordSlot = searchParams.get('meal') as MealSlot | null;
    const activeRecordSlot: MealSlot = requestedRecordSlot && SLOT_ORDER.includes(requestedRecordSlot) ? requestedRecordSlot : 'breakfast';
    const [todayPlanOffset, setTodayPlanOffset] = useState(0);
    const [openRecipeSlot, setOpenRecipeSlot] = useState<RecipeTarget | null>(null);
    const [showDietModeInfoModal, setShowDietModeInfoModal] = useState(false);
    const [showRecordPlanModal, setShowRecordPlanModal] = useState(false);
    const [openRecordPortionSlot, setOpenRecordPortionSlot] = useState<MealSlot | null>(null);
    const [openSubstituteTarget, setOpenSubstituteTarget] = useState<{
        slot: MealSlot;
        itemId: string;
    } | null>(null);
    // Typed but not added yet, by day and meal, so that it never ends up on another day.
    const [typedFoods, setTypedFoods] = useState<Record<string, string>>({});
    const newItemBySlot = useMemo(() => Object.fromEntries(
        SLOT_ORDER.map((slot) => [slot, typedFoods[`${selectedDate}|${slot}`] ?? ''])
    ) as Record<MealSlot, string>, [typedFoods, selectedDate]);
    const foodAddRef = useRef<HTMLDetailsElement>(null);

    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const [saveSuccessPopupOpen, setSaveSuccessPopupOpen] = useState(false);
    const [saveSuccessPopupMessage, setSaveSuccessPopupMessage] = useState('');
    const syncedLogSignaturesRef = useRef<Record<string, string>>({});
    /** Sent without an answer: the account may or may not hold it. The next reading tells. */
    const sentLogsRef = useRef<Record<string, string>>({});
    /** Dates this screen has put in the device's unsent records. */
    const unsentDatesRef = useRef(new Set<string>());
    const accountRef = useRef<{ userId: string | null; revision: number; ready: boolean; mounted: boolean }>({
        userId: null, revision: 0, ready: false, mounted: false,
    });
    /** Checks the account has not confirmed. They are kept and sent like a meal, but only show once they are confirmed. */
    const medicationChecksRef = useRef(new Map<string, MedicationLogChange>());
    /** When a box changed without being pressed just then. */
    const shownByItselfRef = useRef(new Map<string, number>());
    const pendingMedicationRef = useRef(new Set<string>());
    const [pendingMedicationKeys, setPendingMedicationKeys] = useState<string[]>([]);
    const [medicationFeedback, setMedicationFeedback] = useState<Record<string, { notice?: string; error?: string }>>({});
    const medicationListRef = useRef<HTMLDetailsElement>(null);
    /** When the message above the save button last came or went, which moves this list below it. */
    const medicationListMovedAtRef = useRef(0);
    useEffect(() => {
        if (medicationListRef.current) medicationListMovedAtRef.current = Date.now();
    }, [error]);
    const saveSuccessPopupTimerRef = useRef<number | null>(null);
    const lastManualAddRef = useRef<{
        slot: MealSlot;
        name: string;
        at: number;
    } | null>(null);

    const openRecordView = searchParams.get('view') === 'record';
    // The phone's back button leaves the record view while its dialog is open; close it too, or scrolling stays locked.
    if (!openRecordView && showRecordPlanModal) setShowRecordPlanModal(false);
    const hasOpenDialog = Boolean(openRecipeSlot || showDietModeInfoModal || showRecordPlanModal);
    useEffect(() => {
        if (!hasOpenDialog) return;
        const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
        if (!dialog) return;
        const oldOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), summary, [tabindex="0"]')).filter((element) => element.getClientRects().length > 0);
        (focusable()[0] ?? dialog).focus();
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpenRecipeSlot(null);
                setShowDietModeInfoModal(false);
                setShowRecordPlanModal(false);
            }
            if (event.key !== 'Tab') return;
            const elements = focusable();
            const first = elements[0] ?? dialog;
            const last = elements[elements.length - 1] ?? dialog;
            if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
                event.preventDefault(); last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault(); first.focus();
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.body.style.overflow = oldOverflow;
            document.removeEventListener('keydown', onKeyDown);
            previousFocus?.focus();
        };
    }, [hasOpenDialog]);

    const closeSaveSuccessPopup = useCallback(() => {
        if (saveSuccessPopupTimerRef.current !== null) {
            window.clearTimeout(saveSuccessPopupTimerRef.current);
            saveSuccessPopupTimerRef.current = null;
        }
        setSaveSuccessPopupOpen(false);
    }, []);

    const showSaveSuccessPopup = useCallback((text: string) => {
        setMessage('');
        setSaveSuccessPopupMessage(text);
        setSaveSuccessPopupOpen(true);
        if (saveSuccessPopupTimerRef.current !== null) {
            window.clearTimeout(saveSuccessPopupTimerRef.current);
        }
        saveSuccessPopupTimerRef.current = window.setTimeout(() => {
            setSaveSuccessPopupOpen(false);
            saveSuccessPopupTimerRef.current = null;
        }, 2600);
    }, []);

    useEffect(
        () => () => {
            if (saveSuccessPopupTimerRef.current !== null) {
                window.clearTimeout(saveSuccessPopupTimerRef.current);
            }
        },
        []
    );

    const activeStage = useMemo(() => {
        const current = stages.find((stage) => stage.status === 'active');
        if (current) {
            return current;
        }
        return stages[0] ?? null;
    }, [stages]);

    const stageType = activeStage?.stage_type ?? 'other';
    const userDietContext = useMemo<UserDietContext>(() => {
        const nowYear = new Date().getFullYear();
        const age = profile?.birth_year ? Math.max(0, nowYear - profile.birth_year) : undefined;
        const recordContext = buildDietRecordContext(logs, todayKey);
        const contextMedicationSchedules: UserMedicationSchedule[] = medicationSchedules.map((item) => ({
            name: item.name,
            category: item.category,
            timing: item.timing,
        }));
        const contextAdditionalConditions = additionalConditions.map((item) => ({
            name: item.name,
            code: item.code,
            category: item.category,
        }));

        return {
            age,
            sex: profile?.sex ?? 'unknown',
            heightCm: profile?.height_cm ?? undefined,
            weightKg: profile?.weight_kg ?? undefined,
            ethnicity: profile?.ethnicity ?? undefined,
            cancerType: treatmentMeta?.cancerType ?? '',
            cancerStage: treatmentMeta?.cancerStage ?? '',
            activeStageType: activeStage?.stage_type ?? undefined,
            activeStageLabel: activeStage?.stage_label ?? '',
            activeStageOrder: activeStage?.stage_order ?? undefined,
            activeStageStatus: activeStage?.status ?? undefined,
            medicationSchedules: contextMedicationSchedules,
            additionalConditions: contextAdditionalConditions,
            ...recordContext,
        };
    }, [profile, treatmentMeta, activeStage, medicationSchedules, additionalConditions, logs, todayKey]);

    const applyRecommendationAdjustments = useCallback(
        (basePlan: DayPlan, targetPreferences: PreferenceType[], dateKey: string) => {
            if (hasRenalDietRestrictions(userDietContext)) {
                const userContextAdjusted = optimizePlanByUserContext(basePlan, userDietContext);
                const reviewed = applyFoodPersonalization(userContextAdjusted.plan, foodPersonalization, userDietContext);
                return {
                    plan: reviewed.plan,
                    notes: Array.from(new Set([
                        ...notesKeptByPlan(userContextAdjusted.notes, reviewed.plan),
                        ...reviewed.notes,
                        '신장 관련 정보가 있어 선호·복용 약에 따른 자동 메뉴 변경을 보류했어요. 식사와 약 복용 지침은 의료진과 확인해 주세요.',
                    ])),
                };
            }
            const medicationAdjusted = optimizePlanByMedications(basePlan, medications);
            const validHeight = userDietContext.heightCm && userDietContext.heightCm > 0 ? userDietContext.heightCm : null;
            const validWeight = userDietContext.weightKg && userDietContext.weightKg > 0 ? userDietContext.weightKg : null;
            const bmi =
                validHeight && validWeight
                    ? Number((validWeight / Math.pow(validHeight / 100, 2)).toFixed(1))
                    : null;
            const lowAppetiteRisk =
                foodPersonalization.symptoms.length > 0 ||
                targetPreferences.includes('appetite_boost') ||
                recordsLowIntake(logs[offsetDateKey(dateKey, -1)]);
            const effectivePreferences = lowAppetiteRisk
                ? targetPreferences.filter((preference) => preference !== 'weight_loss')
                : targetPreferences;
            const weightLossPreference = effectivePreferences.includes('weight_loss');
            const preferenceAdjusted =
                effectivePreferences.length === 0
                    ? { plan: medicationAdjusted.plan, notes: [] as string[] }
                    : optimizePlanByPreference(medicationAdjusted.plan, effectivePreferences);
            const dinnerCarbSafetyAdjusted = applyDinnerCarbSafety(preferenceAdjusted.plan, {
                bmi,
                lowAppetiteRisk,
                weightLossPreference,
            });
            const yesterdayAdjusted = lowAppetiteRisk
                ? { plan: dinnerCarbSafetyAdjusted.plan, notes: [] as string[] }
                : applyMealRecordGuidance(dinnerCarbSafetyAdjusted.plan, logs[offsetDateKey(dateKey, -1)]);
            const userContextAdjusted = optimizePlanByUserContext(yesterdayAdjusted.plan, userDietContext);
            const personalized = applyFoodPersonalization(userContextAdjusted.plan, foodPersonalization, userDietContext);
            return {
                plan: personalized.plan,
                notes: [
                    ...notesKeptByPlan(userContextAdjusted.notes, personalized.plan),
                    ...medicationAdjusted.notes,
                    ...preferenceAdjusted.notes,
                    ...dishPreferenceNotes(personalized.plan, effectivePreferences),
                    ...personalized.notes,
                    ...(lowAppetiteRisk && targetPreferences.includes('weight_loss')
                        ? ['식사가 불편한 동안은 체중감량 선택을 적용하지 않아요.'] : []),
                    ...dinnerCarbSafetyAdjusted.notes,
                    ...yesterdayAdjusted.notes,
                ],
            };
        },
        [userDietContext, medications, logs, foodPersonalization]
    );
    const personalizationSummary = useMemo(() => {
        const ageText = stripLeadingFieldLabel(
            userDietContext.age && userDietContext.age > 0 ? `${userDietContext.age}세` : '미입력',
            /^나이\s*/u
        );
        const sexText = stripLeadingFieldLabel(
            userDietContext.sex === 'female'
                ? '여성'
                : userDietContext.sex === 'male'
                  ? '남성'
                  : userDietContext.sex === 'other'
                    ? '기타'
                    : '미입력',
            /^성별\s*/u
        );
        const heightText = stripLeadingFieldLabel(
            userDietContext.heightCm ? `${userDietContext.heightCm}cm` : '미입력',
            /^키\s*/u
        );
        const weightText = stripLeadingFieldLabel(
            userDietContext.weightKg ? `${userDietContext.weightKg}kg` : '미입력',
            /^몸무게\s*/u
        );
        const ethnicityText = stripLeadingFieldLabel(
            userDietContext.ethnicity?.trim() ? userDietContext.ethnicity.trim() : '미입력',
            /^(인종\s*[·/]\s*배경|인종\s*배경|인종|배경)\s*[:：-]?\s*/u
        );
        const cancerTypeText = stripLeadingFieldLabel(
            userDietContext.cancerType?.trim() ? userDietContext.cancerType.trim() : '미입력',
            /^(암\s*종류|암종)\s*[:：-]?\s*/u
        );
        const stageLabel = activeStage?.stage_label?.trim() || '미입력';
        const medicationCount = medicationSchedules.length;
        const medicationTimingText =
            medicationCount === 0
                ? '미입력'
                : Array.from(new Set(medicationSchedules.map((item) => medicationTimingLabel(item.timing)))).join(', ');
        const additionalConditionText =
            additionalConditions.length === 0
                ? '없음'
                : Array.from(new Set(additionalConditions.map(describeCondition))).join(', ');

        return [
            `기본 정보: ${ageText} / ${sexText} / ${heightText} / ${weightText} / ${ethnicityText}`,
            `치료 정보: ${cancerTypeText}`,
            `치료 단계: ${stageLabel}`,
            `복용 약 정보: ${medicationCount}개 / 복용 시기 ${medicationTimingText}`,
            `추가 질병 정보: ${additionalConditionText}`,
            `식사 맞춤 설정: ${describeFoodPersonalization(foodPersonalization).join(', ') || '아직 선택하지 않았어요'}`,
        ];
    }, [userDietContext, activeStage, medicationSchedules, additionalConditions, foodPersonalization]);

    const baseTodayPlan = useMemo(
        () => generatePlanForDate(todayKey, stageType, 70),
        [todayKey, stageType]
    );

    const userSelectedTodayPreferences = useMemo(
        () => dailyPreferences[todayKey] ?? [],
        [dailyPreferences, todayKey]
    );
    const adaptiveTodayPreferences = useMemo(
        () => recommendAdaptivePreferencesByRecentLogs(logs, todayKey),
        [logs, todayKey]
    );
    const confirmedTodayPreferences = useMemo(
        () => mergePreferences(adaptiveTodayPreferences, userSelectedTodayPreferences),
        [adaptiveTodayPreferences, userSelectedTodayPreferences]
    );
    const todayDietModeChecked = useMemo(
        () => userSelectedTodayPreferences.includes('weight_loss'),
        [userSelectedTodayPreferences]
    );
    const recentRecordRecommendations = useMemo(
        () => recommendPreferencesByRecentLogs(logs, todayKey),
        [logs, todayKey]
    );

    const optimizedToday = useMemo(() => {
        return applyRecommendationAdjustments(baseTodayPlan, confirmedTodayPreferences, todayKey);
    }, [baseTodayPlan, confirmedTodayPreferences, applyRecommendationAdjustments, todayKey]);

    const proposedTodayOptimization = useMemo(() => {
        return applyRecommendationAdjustments(
            baseTodayPlan,
            mergePreferences(adaptiveTodayPreferences, draftTodayPreferences),
            todayKey
        );
    }, [baseTodayPlan, adaptiveTodayPreferences, draftTodayPreferences, applyRecommendationAdjustments, todayKey]);

    const resolveAppliedPreferences = useCallback(
        (dateKey: string) => {
            const byDate = dailyPreferences[dateKey] ?? [];
            const adaptive = recommendAdaptivePreferencesByRecentLogs(logs, dateKey);
            return mergePreferences(adaptive, byDate);
        },
        [dailyPreferences, logs]
    );

    // The monthly schedule is generated before clinical adjustments. Do not
    // reshuffle afterwards: that would overwrite symptoms and excluded foods.
    const getRecommendedPlan = useCallback((dateKey: string) => {
        if (dateKey === todayKey) return optimizedToday;
        const basePlan = generatePlanForDate(dateKey, stageType, 70);
        return applyRecommendationAdjustments(basePlan, resolveAppliedPreferences(dateKey), dateKey);
    }, [todayKey, optimizedToday, stageType, resolveAppliedPreferences, applyRecommendationAdjustments]);

    const todayPlan = optimizedToday.plan;
    const getPlanForDate = useCallback((dateKey: string) => getRecommendedPlan(dateKey).plan, [getRecommendedPlan]);
    const getPlanNotesForDate = useCallback(
        (dateKey: string) => Array.from(new Set(getRecommendedPlan(dateKey).notes)),
        [getRecommendedPlan]
    );

    const proposalWarnings = useMemo(() => {
        const warnings: string[] = [];
        const warningSet = new Set<string>();

        const addWarning = (text: string) => {
            if (warningSet.has(text)) {
                return;
            }
            warningSet.add(text);
            warnings.push(text);
        };

        const pastDateKeys = Array.from({ length: TWO_WEEK_DAYS }, (_, index) =>
            offsetDateKey(todayKey, index - (TWO_WEEK_DAYS - 1))
        );
        const futureDateKeys = Array.from({ length: TWO_WEEK_DAYS }, (_, index) =>
            offsetDateKey(todayKey, index + 1)
        );

        const planTexts: string[] = [];
        const futureMainFrequency = new Map<string, number>();

        const collectPlanText = (dateKey: string) => {
            const plan = getPlanForDate(dateKey);
            const text = SLOT_ORDER.flatMap((slot) => {
                if (slot === 'breakfast') {
                    return mealItemsFromSuggestion(plan.breakfast, slot);
                }
                if (slot === 'lunch') {
                    return mealItemsFromSuggestion(plan.lunch, slot);
                }
                if (slot === 'dinner') {
                    return mealItemsFromSuggestion(plan.dinner, slot);
                }
                return mealItemsFromSuggestion(plan.snack, slot);
            }).join(' ');

            planTexts.push(text);
            return plan;
        };

        pastDateKeys.forEach((dateKey) => {
            collectPlanText(dateKey);
        });

        futureDateKeys.forEach((dateKey) => {
            const plan = collectPlanText(dateKey);
            [plan.breakfast.main, plan.lunch.main, plan.dinner.main].forEach((main) => {
                futureMainFrequency.set(main, (futureMainFrequency.get(main) ?? 0) + 1);
            });
        });

        const eatenItems = pastDateKeys.flatMap((dateKey) => {
            const log = logs[dateKey];
            if (!log) {
                return [] as TrackItem[];
            }
            return eatenTrackItems(log);
        });
        const eatenText = eatenItems.map((item) => stripPortionLabel(item.name)).join(' ');

        const combinedText = `${planTexts.join(' ')} ${eatenText}`;
        const flourKeywords = ['빵', '라면', '면', '파스타', '피자', '도넛'];
        const sugarKeywords = ['케이크', '쿠키', '과자', '초콜릿', '탄산', '아이스크림'];
        const proteinKeywords = ['닭', '생선', '연어', '두부', '달걀', '콩', '요거트', '두유'];
        const riskyKeywords = ['매운', '튀김', '술', '소주', '맥주', '생회', '육회', '날달걀'];

        const flourSugarCount =
            countKeywords(combinedText, flourKeywords) + countKeywords(combinedText, sugarKeywords);

        if (flourSugarCount >= 10) {
            addWarning('최근 2주 식단과 기록을 보면 밀가루·단 음식이 잦아요. 오늘은 밥과 단백질 반찬 중심으로 맞춰 보세요.');
        }

        if (countKeywordsByItems(eatenItems, proteinKeywords) < 6) {
            addWarning('최근 2주 기록에서 단백질 반찬 체크가 적어요. 생선·두부·달걀 반찬을 하루 1~2개는 넣어 주세요.');
        }

        if (
            (stageType === 'chemo' || stageType === 'chemo_2nd' || stageType === 'radiation') &&
            includesAnyKeyword(combinedText, riskyKeywords)
        ) {
            addWarning('최근 2주 패턴에 자극적인 메뉴가 보여요. 치료 중에는 익힌 음식과 저자극 메뉴를 우선해 주세요.');
        }

        if (
            draftTodayPreferences.includes('spicy') &&
            (stageType === 'chemo' || stageType === 'chemo_2nd' || stageType === 'radiation')
        ) {
            addWarning('매운맛 선택 시 속 불편이 생길 수 있어요. 오늘은 매운 양념을 아주 약하게 조정해 드세요.');
        }

        if (draftTodayPreferences.includes('sashimi')) {
            addWarning('회 느낌을 선택해도 생식은 피하고 익힌 재료로만 구성해 주세요.');
        }

        if (
            (draftTodayPreferences.includes('pizza') ||
                draftTodayPreferences.includes('fried_chicken') ||
                draftTodayPreferences.includes('sandwich') ||
                draftTodayPreferences.includes('noodle') ||
                draftTodayPreferences.includes('sweet')) &&
            flourSugarCount >= 8
        ) {
            addWarning('선택한 방향과 최근 2주 패턴이 겹치면 부담이 커질 수 있어요. 오늘은 1끼만 가볍게 반영해 보세요.');
        }

        const maxFutureMainRepeat = Math.max(0, ...Array.from(futureMainFrequency.values()));
        if (maxFutureMainRepeat >= 5) {
            addWarning('앞뒤 식단에서 같은 주재료 반복이 많아요. 오늘 기록을 남기면 다음 추천에서 더 다양하게 조정해요.');
        }

        return warnings;
    }, [draftTodayPreferences, getPlanForDate, logs, stageType, todayKey]);

    const selectedPlan = useMemo(
        () => getPlanForDate(selectedDate),
        [getPlanForDate, selectedDate]
    );
    const selectedDateLabel = useMemo(() => formatDateLabel(selectedDate), [selectedDate]);

    const resolveSelectedLog = useCallback((saved: DayLog | undefined) => {
        const planned = buildDefaultLog(selectedDate, selectedPlan);
        // Only today's plan can still change; earlier days stay as they were recorded.
        return !saved ? planned : selectedDate === todayKey ? withPlannedUntouchedMeals(saved, planned) : saved;
    }, [selectedDate, selectedPlan, todayKey]);
    const selectedLog = useMemo(() => resolveSelectedLog(logs[selectedDate]), [resolveSelectedLog, logs, selectedDate]);
    const manualFoodCandidates = useMemo(() => {
        const names = new Set<string>();
        const addCandidate = (rawName: string) => {
            const normalized = normalizeManualMealName(stripPortionLabel(rawName));
            if (!normalized) {
                return;
            }
            names.add(normalized);
        };

        COMMON_MANUAL_FOOD_CANDIDATES.forEach((name) => addCandidate(name));

        const planDateKeys = Array.from(new Set([todayKey, selectedDate]));
        planDateKeys.forEach((dateKey) => {
            const plan = getPlanForDate(dateKey);
            const meals: Record<MealSlot, MealPlanItem> = {
                breakfast: plan.breakfast,
                lunch: plan.lunch,
                dinner: plan.dinner,
                snack: plan.snack,
            };
            SLOT_ORDER.forEach((slot) => {
                mealItemsFromSuggestion(meals[slot], slot).forEach((name) => addCandidate(name));
            });
        });

        Object.values(logs).forEach((log) => {
            SLOT_ORDER.forEach((slot) => {
                log.meals[slot].forEach((item) => addCandidate(item.name));
            });
        });

        return Array.from(names).sort((a, b) => a.localeCompare(b, 'ko'));
    }, [todayKey, selectedDate, getPlanForDate, logs]);
    const manualMatchCandidatesBySlot = useMemo<Record<MealSlot, FoodSearchResult[]>>(
        () =>
            SLOT_ORDER.reduce<Record<MealSlot, FoodSearchResult[]>>(
                (acc, slot) => {
                    acc[slot] = searchFoods(newItemBySlot[slot], manualFoodCandidates, 20)
                        .filter((candidate) => candidate.matchType !== 'related' || !matchesAvoidedIngredient(candidate.name, foodPersonalization.avoidedIngredients))
                        .slice(0, 12);
                    return acc;
                },
                {
                    breakfast: [],
                    lunch: [],
                    dinner: [],
                    snack: [],
                }
            ),
        [newItemBySlot, manualFoodCandidates, foodPersonalization.avoidedIngredients]
    );
    const viewedTodayDateKey = useMemo(
        () => offsetDateKey(todayKey, todayPlanOffset),
        [todayKey, todayPlanOffset]
    );
    const isViewingToday = todayPlanOffset === 0;
    const viewedTodayLabel = todayPlanOffset === -1 ? '어제' : todayPlanOffset === 1 ? '내일' : '오늘';
    const viewedTodayDateLabel = useMemo(
        () => formatDateLabel(viewedTodayDateKey),
        [viewedTodayDateKey]
    );
    const viewedTodayPlan = useMemo(
        () => (viewedTodayDateKey === todayKey ? todayPlan : getPlanForDate(viewedTodayDateKey)),
        [viewedTodayDateKey, todayKey, todayPlan, getPlanForDate]
    );
    const viewedTodayNotes = useMemo(
        () => getPlanNotesForDate(viewedTodayDateKey),
        [getPlanNotesForDate, viewedTodayDateKey]
    );
    const viewedPortions = useMemo(
        () => buildPersonalizedPortions(viewedTodayPlan, userDietContext, foodPersonalization),
        [viewedTodayPlan, userDietContext, foodPersonalization]
    );
    const selectedPortions = useMemo(
        () => buildPersonalizedPortions(selectedPlan, userDietContext, foodPersonalization),
        [selectedPlan, userDietContext, foodPersonalization]
    );
    const sortedMedicationSchedules = useMemo(
        () =>
            [...medicationSchedules].sort(
                (a, b) =>
                    MEDICATION_TIMING_ORDER.indexOf(a.timing) - MEDICATION_TIMING_ORDER.indexOf(b.timing) ||
                    doseOrder(a.timingLabel) - doseOrder(b.timingLabel) ||
                    a.category.localeCompare(b.category) ||
                    a.name.localeCompare(b.name)
            ),
        [medicationSchedules]
    );
    const concernKeys = useMemo(() => detectHealthConcerns(additionalConditions), [additionalConditions]);
    const selectedConcerns = HEALTH_CONCERNS.filter(({ key }) => concernKeys.has(key));
    const lowMedicines = useMemo(() => lowSupplies(medicationCabinet, todayKey), [medicationCabinet, todayKey]);
    const medicationSchedulesByTiming = useMemo<Record<MedicationTiming, MedicationSchedule[]>>(
        () =>
            sortedMedicationSchedules.reduce<Record<MedicationTiming, MedicationSchedule[]>>(
                (acc, medication) => {
                    acc[medication.timing].push(medication);
                    return acc;
                },
                {
                    breakfast: [],
                    lunch: [],
                    dinner: [],
                }
            ),
        [sortedMedicationSchedules]
    );
    const timingGuide = useMemo(() => getSnackCoffeeTimingGuide(stageType), [stageType]);
    const beverageCaution = useMemo(() => coffeeGuidanceByStage(stageType), [stageType]);
    const dailyTeaRecommendations = useMemo(
        () => hasRenalDietRestrictions(userDietContext) ? [] : buildDailyTeaRecommendations(stageType, viewedTodayPlan)
            .filter((item) => !matchesAvoidedIngredient(item.name, foodPersonalization.avoidedIngredients)),
        [stageType, viewedTodayPlan, userDietContext, foodPersonalization.avoidedIngredients]
    );
    const dailyCoffeeRecommendations = useMemo(
        () => hasRenalDietRestrictions(userDietContext) ? [] : buildDailyCoffeeRecommendations(stageType, viewedTodayPlan)
            .filter((item) => !matchesAvoidedIngredient(item.name, foodPersonalization.avoidedIngredients)),
        [stageType, viewedTodayPlan, userDietContext, foodPersonalization.avoidedIngredients]
    );
    const snackCoffeeRecommendedTime = useMemo(() => {
        if (stageType === 'chemo' || stageType === 'chemo_2nd') {
            return {
                snack: '14시~16시',
                coffee: '10시~11시',
                tea: '9시~18시(무카페인)',
            };
        }

        if (stageType === 'radiation') {
            return {
                snack: '14시~15시',
                coffee: '10시~11시',
                tea: '9시~18시(무카페인)',
            };
        }

        return {
            snack: '14시~16시',
            coffee: '9시~11시',
            tea: '9시~18시(무카페인)',
        };
    }, [stageType]);
    const foodGuides = useMemo(() => getStageFoodGuides(stageType), [stageType]);
    const openRecipeContent = useMemo<RecipeModalContent | null>(() => {
        if (!openRecipeSlot) {
            return null;
        }

        if (openRecipeSlot === 'coffee') {
            if (hasRenalDietRestrictions(userDietContext)) {
                return {
                    title: '음료 섭취 안내',
                    recipeName: '의료진과 정한 수분 섭취량을 따라 주세요.',
                    recipeSteps: ['신장 상태에 따라 음료 종류와 양이 달라질 수 있어 자동 추천을 보류했어요.'],
                };
            }
            return {
                title: '커피/차 가이드',
                recipeName: '치료 중 음료(커피·차) 섭취 방법',
                recipeSteps: uniqueRecipeSteps([
                    timingGuide.coffee,
                    timingGuide.tea,
                    beverageCaution,
                    dailyCoffeeRecommendations.length > 0
                        ? `오늘 커피: ${dailyCoffeeRecommendations.map((item) => item.name).join(', ')}`
                        : '커피는 필수가 아니며, 원할 때만 소량으로 드셔 주세요.',
                    dailyTeaRecommendations.length > 0
                        ? `오늘 차: ${dailyTeaRecommendations.map((item) => item.name).join(', ')}`
                        : '차는 카페인 없는 종류를 우선해 주세요.',
                    '식사 직후보다 1시간 뒤에 드세요.',
                    '가능하면 무가당/저당으로 연하게 드세요.',
                    '물 한 컵을 함께 마셔 수분을 보충해 주세요.',
                ]),
            };
        }

        if (openRecipeSlot === 'breakfast') {
            return {
                title: `${mealTypeLabel(openRecipeSlot)} 조리법`,
                recipeName: viewedTodayPlan.breakfast.recipeName,
                recipeSteps: uniqueRecipeSteps(viewedTodayPlan.breakfast.recipeSteps),
            };
        }
        if (openRecipeSlot === 'lunch') {
            return {
                title: `${mealTypeLabel(openRecipeSlot)} 조리법`,
                recipeName: viewedTodayPlan.lunch.recipeName,
                recipeSteps: uniqueRecipeSteps(viewedTodayPlan.lunch.recipeSteps),
            };
        }
        if (openRecipeSlot === 'dinner') {
            return {
                title: `${mealTypeLabel(openRecipeSlot)} 조리법`,
                recipeName: viewedTodayPlan.dinner.recipeName,
                recipeSteps: uniqueRecipeSteps(viewedTodayPlan.dinner.recipeSteps),
            };
        }

        return {
            title: `${mealTypeLabel(openRecipeSlot)} 조리법`,
            recipeName: viewedTodayPlan.snack.recipeName,
            recipeSteps: uniqueRecipeSteps(viewedTodayPlan.snack.recipeSteps),
        };
    }, [
        openRecipeSlot,
        timingGuide.coffee,
        timingGuide.tea,
        beverageCaution,
        dailyCoffeeRecommendations,
        dailyTeaRecommendations,
        viewedTodayPlan,
        userDietContext,
    ]);

    const isCurrentLogAccount = useCallback((account: LogAccount) => {
        const current = accountRef.current;
        return current.mounted && current.userId === account.userId && current.revision === account.revision;
    }, []);

    const syncDailyLogsToLocalFallback = useCallback((account: LogAccount, nextLogs: Record<string, DayLog>) => {
        if (!isCurrentLogAccount(account)) return false;
        try {
            const storeKey = getStoreKey(account.userId);
            const latestStored = parseStore(localStorage.getItem(storeKey));
            localStorage.setItem(
                storeKey,
                JSON.stringify({
                    ...latestStored,
                    logs: nextLogs,
                } satisfies DietStore)
            );
            return true;
        } catch (syncError) {
            console.error('식단 로그 로컬 저장 실패', syncError);
            return false;
        }
    }, [isCurrentLogAccount]);

    /** The day as the person left it, with the medicine checks that do not show yet. */
    const getLogToSave = useCallback((dateKey: string) => [...medicationChecksRef.current.values()]
        .filter((check) => check.dateKey === dateKey)
        .reduce<DayLog | undefined>((log, { medicationId, taken, defaultLog }) => withMedicationTaken(log ?? defaultLog, medicationId, taken), logsRef.current[dateKey]), []);

    /** The account holds these checks by now: show them, and stop saying that they failed. */
    const showConfirmedChecks = useCallback(() => {
        const next = { ...logsRef.current };
        const checks = medicationChecksRef.current;
        const confirmed = [...checks].filter(([, { dateKey, medicationId, taken }]) => {
            const saved = sentLogsRef.current[dateKey] ? null : parseSignature(syncedLogSignaturesRef.current[dateKey]);
            return saved && isMedicationTaken(saved, medicationId) === taken;
        });
        if (confirmed.length === 0) return;
        for (const [key, { dateKey, medicationId, taken, defaultLog }] of confirmed) {
            checks.delete(key);
            if (!pendingMedicationRef.current.has(key)) shownByItselfRef.current.set(key, Date.now());
            next[dateKey] = withMedicationTaken(next[dateKey] ?? defaultLog, medicationId, taken);
        }
        logsRef.current = next;
        setLogs(next);
        const openDates = new Set([...checks.values()].map((check) => check.dateKey));
        setMedicationFeedback((previous) => Object.fromEntries(Object.entries(previous)
            .filter(([dateKey]) => openDates.has(dateKey) || !confirmed.some(([, check]) => check.dateKey === dateKey))));
    }, []);

    /**
     * Each save writes a whole day, so a screen left open must first take over what another tab or device saved.
     * Runs inside the save queue. Returns when each day was last changed, or null when the server could not be asked
     * and nothing may be overwritten.
     */
    const adoptNewerLogs = useCallback(async (account: LogAccount, fromDateKey: string): Promise<Record<string, string | null> | null> => {
        if (!supabase || dailyLogsStorageModeRef.current !== 'table') return {};
        const { data, error: readError } = await supabase
            .from(DIET_DAILY_LOGS_TABLE)
            .select('date_key, log_payload, updated_at')
            .eq('user_id', account.userId)
            .gte('date_key', fromDateKey);
        if (readError || !isCurrentLogAccount(account)) return isDietLogTableMissingError(readError) ? {} : null;
        const serverLogs: Record<string, DayLog> = parseServerDietLogs(data);
        const savedAt: Record<string, string | null> = Object.fromEntries(data.map((row) => [row.date_key, row.updated_at]));
        const unsent = readPendingLogs(localStorage, account.userId);
        const next = { ...logsRef.current };
        const changedDates: string[] = [];
        // What was sent without an answer has arrived by now, or it never will.
        const sentLogs = sentLogsRef.current;
        sentLogsRef.current = Object.fromEntries(Object.entries(sentLogs).filter(([dateKey]) => dateKey < fromDateKey));
        for (const [dateKey, newer] of Object.entries(serverLogs)) {
            const signature = JSON.stringify(newer);
            const synced = syncedLogSignaturesRef.current[dateKey];
            if (synced === signature) continue;
            const here = getLogToSave(dateKey);
            const joined = here && (sentLogs[dateKey] || JSON.stringify(here) !== synced)
                ? joinPendingLog({
                    log: here, before: parseSignature(synced) ?? undefined, sent: parseSignature(sentLogs[dateKey]) ?? undefined,
                    editedAt: unsent[dateKey]?.editedAt ?? new Date().toISOString(),
                }, newer, savedAt[dateKey])
                : newer;
            // A check that still has to be sent keeps showing what the account holds.
            next[dateKey] = [...medicationChecksRef.current.values()].filter((check) => check.dateKey === dateKey)
                .reduce((log, { medicationId }) => withMedicationTaken(log, medicationId, isMedicationTaken(newer, medicationId)), joined);
            syncedLogSignaturesRef.current[dateKey] = signature;
            changedDates.push(dateKey);
        }
        if (changedDates.length > 0) {
            logsRef.current = next;
            setLogs(next);
            // '복용 기록을 저장했어요.' was about the day as it was before.
            setMedicationFeedback((previous) => Object.fromEntries(Object.entries(previous)
                .filter(([dateKey, { notice }]) => !notice || !changedDates.includes(dateKey))));
        }
        showConfirmedChecks();
        return savedAt;
    }, [getLogToSave, isCurrentLogAccount, showConfirmedChecks]);

    const getUnsavedDates = useCallback(() => {
        const checkedDates = [...medicationChecksRef.current.values()].map((check) => check.dateKey);
        return [...new Set([...Object.keys(logsRef.current), ...checkedDates])].filter((dateKey) => isEditableMedicationDate(dateKey, koreaDateKey())
            && (sentLogsRef.current[dateKey] || syncedLogSignaturesRef.current[dateKey] !== JSON.stringify(getLogToSave(dateKey))));
    }, [getLogToSave]);

    const clearSaveError = useCallback(() => {
        if (getUnsavedDates().length === 0) setError((current) => isSaveError(current) ? '' : current);
    }, [getUnsavedDates]);

    const persistLogDates = useCallback((account: LogAccount, dateKeys: string[]): Promise<LogSaveResult> => {
        return logSaveQueue.enqueue(async (): Promise<LogSaveResult> => {
            if (!isCurrentLogAccount(account) || !accountRef.current.ready || !supabase) return { status: 'stale' };
            // The account already has everything: true even without a connection right now.
            if (!getUnsavedDates().some((dateKey) => dateKeys.includes(dateKey))) {
                showConfirmedChecks();
                clearSaveError();
                return { status: 'saved', storage: dailyLogsStorageModeRef.current === 'local' ? 'local' : 'table' };
            }
            try {
                const { data, error: sessionError } = await supabase.auth.getSession();
                if (!isCurrentLogAccount(account)) return { status: 'stale' };
                if (sessionError || data.session?.user.id !== account.userId) {
                    return {
                        status: 'failed',
                        message: isSignedOut(sessionError) ? LOGIN_CHECK_MESSAGE : `${LOG_SAVE_FAILED_MESSAGE} 연결을 확인한 뒤 다시 시도해 주세요.`,
                    };
                }
                // Also while the app is being closed: what is not sent in time stays on this device and is joined later.
                const savedAt = await adoptNewerLogs(account, [...dateKeys].sort()[0]);
                if (!savedAt) {
                    return isCurrentLogAccount(account)
                        ? { status: 'failed', message: `${LOG_SAVE_FAILED_MESSAGE} 다시 시도해 주세요.` } : { status: 'stale' };
                }
                if (!isCurrentLogAccount(account)) return { status: 'stale' };
                // Read when the queued write starts, not when an old debounce was scheduled.
                const readEntries = () => [...new Set(dateKeys)].flatMap((dateKey) => {
                    const log = isEditableMedicationDate(dateKey, koreaDateKey()) ? getLogToSave(dateKey) : undefined;
                    return log ? [[dateKey, log] as const] : [];
                });
                let entries = readEntries();
                if (entries.length === 0) return { status: 'failed', message: '저장할 기록을 확인해 주세요.' };
                const dirtyEntries = entries.filter(([dateKey, log]) => syncedLogSignaturesRef.current[dateKey] !== JSON.stringify(log));
                let storage: 'table' | 'local' = dailyLogsStorageModeRef.current === 'local' ? 'local' : 'table';
                if (storage === 'table' && dirtyEntries.length > 0) {
                    dirtyEntries.forEach(([dateKey, log]) => {
                        sentLogsRef.current[dateKey] = JSON.stringify(parseDayLogFromUnknown(log, dateKey));
                    });
                    const unsent = readPendingLogs(localStorage, account.userId);
                    const { error: saveError } = await supabase.from(DIET_DAILY_LOGS_TABLE).upsert(
                        dirtyEntries.map(([dateKey, log]) => ({
                            user_id: account.userId, date_key: dateKey, log_payload: log,
                            updated_at: lastChangedAt(unsent[dateKey]?.editedAt ?? new Date().toISOString(), savedAt[dateKey]),
                        })),
                        { onConflict: 'user_id,date_key' }
                    );
                    if (!isCurrentLogAccount(account)) return { status: 'stale' };
                    if (saveError) {
                        if (!isDietLogTableMissingError(saveError)) {
                            return { status: 'failed', message: `${LOG_SAVE_FAILED_MESSAGE} 다시 시도해 주세요.` };
                        }
                        storage = 'local';
                    }
                }
                if (!isCurrentLogAccount(account)) return { status: 'stale' };
                // On this device the meal edits made while the request was running are saved as well.
                if (storage === 'local') entries = readEntries();
                if (storage === 'local' && !syncDailyLogsToLocalFallback(account, { ...logsRef.current, ...Object.fromEntries(entries) })) {
                    return { status: 'failed', message: '이 기기에 기록을 저장하지 못했어요. 저장공간을 확인한 뒤 다시 시도해 주세요.' };
                }
                dailyLogsStorageModeRef.current = storage;
                for (const [dateKey, log] of entries) {
                    syncedLogSignaturesRef.current[dateKey] = JSON.stringify(log);
                    delete sentLogsRef.current[dateKey];
                }
                // Meal edits made while the request was running stay; the confirmed checks are added to them.
                showConfirmedChecks();
                clearPendingLogs(localStorage, account.userId, Object.fromEntries(entries));
                clearSaveError();
                return { status: 'saved', storage };
            } catch {
                return isCurrentLogAccount(account)
                    ? { status: 'failed', message: `${LOG_SAVE_FAILED_MESSAGE} 연결을 확인한 뒤 다시 시도해 주세요.` }
                    : { status: 'stale' };
            }
        });
    }, [adoptNewerLogs, clearSaveError, getLogToSave, getUnsavedDates, isCurrentLogAccount, showConfirmedChecks, syncDailyLogsToLocalFallback]);

    const loadInitial = useCallback(async () => {
        const revision = accountRef.current.revision + 1;
        accountRef.current.revision = revision;
        accountRef.current.ready = false;
        const isActiveLoad = () => accountRef.current.mounted && accountRef.current.revision === revision;
        setLoading(true);
        setStoreReady(false);
        setError('');
        setMessage('');
        medicationChecksRef.current.clear();
        pendingMedicationRef.current.clear();
        setPendingMedicationKeys([]);
        setMedicationFeedback({});
        setSaving(false);
        try {
        if (!hasSupabaseEnv || !supabase) {
            setLoading(false);
            return;
        }
        // Finish any already-started save, such as a health card tapped just before coming here,
        // before reading the account and its rows. Unsent records are restored below, so one that
        // gets no answer must not keep this screen waiting.
        let areLogsSent = false;
        await Promise.all([
            accountSaveQueue.enqueue(async () => undefined),
            Promise.race([
                logSaveQueue.enqueue(async () => { areLogsSent = true; }),
                new Promise((resolve) => { window.setTimeout(resolve, 3000); }),
            ]),
        ]);
        if (!isActiveLoad()) return;
        const { user, error: userError, metadataSource } = await getAuthSessionUser();
        if (!isActiveLoad()) return;
        if (userError || !user) {
            accountRef.current.userId = null;
            logsRef.current = {};
            setLogs({});
            setUserId(null);
            setLoading(false);
            if (!isSignedOut(userError)) setError('인터넷 연결을 확인한 뒤 다시 불러와 주세요.');
            return;
        }

        const uid = user.id;
        const { data: sessionData } = await supabase.auth.getSession();
        if (!isActiveLoad()) return;
        if (sessionData.session?.user.id !== uid) {
            setLoading(false);
            setError('로그인을 확인한 뒤 다시 불러와 주세요.');
            return;
        }
        accountRef.current.userId = uid;
        const createdAt = user.created_at;
        const createdAtDateKey =
            typeof createdAt === 'string' && createdAt.length >= 10
                ? createdAt.slice(0, 10)
                : todayKey;
        setAccountStartDateKey(createdAtDateKey);
        const metadata = readIamfineMetadata(user.user_metadata);
        setFoodPersonalization(readFoodPersonalization(user.user_metadata));
        const localTreatmentMeta = parseTreatmentMeta(localStorage.getItem(getTreatmentMetaKey(uid)));
        const resolvedTreatmentMeta = metadata.treatmentMeta ?? localTreatmentMeta;
        setTreatmentMeta(resolvedTreatmentMeta);

        await settleActiveStage(supabase, uid);
        const [{ data: profileData, error: profileError }, { data: stageData, error: stageError }] = await Promise.all([
            supabase
                .from('profiles')
                .select('user_id, nickname, birth_year, sex, height_cm, weight_kg, ethnicity')
                .eq('user_id', uid)
                .maybeSingle(),
            supabase
                .from('treatment_stages')
                .select(
                    'id, user_id, stage_type, stage_label, stage_order, status, started_at, ended_at, notes, created_at, updated_at'
                )
                .eq('user_id', uid)
                .order('stage_order', { ascending: true })
                .order('created_at', { ascending: true }),
        ]);
        if (!isActiveLoad()) return;
        // Without the treatment stage the plan would silently become a general one.
        if (profileError || stageError) throw profileError ?? stageError;
        setProfile((profileData as ProfileRow | null) ?? null);
        setStages((stageData as TreatmentStageRow[] | null) ?? []);

        let tableMode: DailyLogsStorageMode = 'table';
        let serverLogs: Record<string, DayLog> = {};
        // Read before asking for the rows: a save from the last visit may be confirmed in between,
        // or still arrive after them.
        const keptLogs = readPendingLogs(localStorage, uid);
        const canStillArrive = !areLogsSent;
        const { data: serverLogRows, error: serverLogsError } = await supabase
            .from(DIET_DAILY_LOGS_TABLE)
            .select('date_key, log_payload, updated_at')
            .eq('user_id', uid)
            .order('date_key', { ascending: true });
        if (!isActiveLoad()) return;
        if (serverLogsError) {
            if (isDietLogTableMissingError(serverLogsError)) {
                tableMode = 'local';
                dailyLogsStorageModeRef.current = 'local';
            } else {
                console.error('서버 기록 조회 실패', serverLogsError);
                throw serverLogsError;
            }
        } else {
            serverLogs = parseServerDietLogs(serverLogRows as unknown);
            dailyLogsStorageModeRef.current = 'table';
        }

        const store = parseStore(localStorage.getItem(getStoreKey(uid)));
        const unsentLogs: Record<string, DayLog> = {};
        const sentLogs: Record<string, string> = {};
        const outdatedDates: string[] = [];
        for (const [dateKey, pending] of Object.entries(keptLogs)) {
            const log = joinWithServer(dateKey, pending, serverLogRows?.find((row) => row.date_key === dateKey));
            if (!log || (!canStillArrive && JSON.stringify(log) === JSON.stringify(serverLogs[dateKey]))) {
                outdatedDates.push(dateKey);
                continue;
            }
            unsentLogs[dateKey] = log;
            // Sent or not, the app may have been closed before the answer came.
            sentLogs[dateKey] = JSON.stringify(parseDayLogFromUnknown(pending.sent, dateKey) ?? log);
        }
        keepPendingLogs(localStorage, uid, {}, outdatedDates, new Date().toISOString());
        const localBaseLogs = {
            ...metadata.dailyLogs,
            ...store.logs,
            ...unsentLogs,
        };
        const localOnlyLogEntries = Object.entries(localBaseLogs).filter(([dateKey]) => !serverLogs[dateKey]);
        if (tableMode === 'table' && localOnlyLogEntries.length > 0) {
            const nowIso = new Date().toISOString();
            const { error: backfillError } = await supabase.from(DIET_DAILY_LOGS_TABLE).upsert(
                localOnlyLogEntries.map(([dateKey, log]) => ({
                    user_id: uid,
                    date_key: dateKey,
                    log_payload: log,
                    updated_at: keptLogs[dateKey]?.editedAt ?? nowIso,
                })),
                {
                    onConflict: 'user_id,date_key',
                }
            );
            // Uploaded, so a later change on another device must win from now on.
            if (!backfillError) keepPendingLogs(localStorage, uid, {}, localOnlyLogEntries.map(([dateKey]) => dateKey), nowIso);
            if (!isActiveLoad()) return;
            if (backfillError) {
                if (isDietLogTableMissingError(backfillError)) {
                    tableMode = 'local';
                    dailyLogsStorageModeRef.current = 'local';
                } else {
                    console.error('기존 로컬 기록 서버 백필 실패', backfillError);
                    // The account can hold them all the same, when only the answer got lost.
                    localOnlyLogEntries.forEach(([dateKey, log]) => { sentLogs[dateKey] = JSON.stringify(parseDayLogFromUnknown(log, dateKey)); });
                }
            } else {
                localOnlyLogEntries.forEach(([dateKey, log]) => {
                    serverLogs[dateKey] = log;
                    // What can still arrive from before the app was closed is this same record.
                    if (sentLogs[dateKey] === JSON.stringify(log)) delete sentLogs[dateKey];
                });
            }
        }
        // An unsent record already holds what its server row has; the automatic save below sends it.
        const mergedLogs = {
            ...localBaseLogs,
            ...serverLogs,
            ...unsentLogs,
        };
        const resolvedDailyPreferences =
            Object.keys(store.dailyPreferences).length > 0
                ? store.dailyPreferences
                : metadata.dailyPreferences;
        const cabinetSaved = hasMedicationCabinet(user.user_metadata);
        const resolvedMedications = cabinetSaved || metadata.medications.length > 0 ? metadata.medications : store.medications;
        const resolvedMedicationSchedules =
            cabinetSaved || metadata.medicationSchedules.length > 0 ? metadata.medicationSchedules : store.medicationSchedules;
        const resolvedAdditionalConditions = metadata.additionalConditions;
        const syncPatch: Partial<{
            treatmentMeta: TreatmentMeta;
            medications: string[];
            medicationSchedules: MedicationSchedule[];
        }> = {};
        if (!metadata.treatmentMeta && localTreatmentMeta) {
            syncPatch.treatmentMeta = localTreatmentMeta;
        }
        if (!cabinetSaved && metadata.medications.length === 0 && store.medications.length > 0) {
            syncPatch.medications = store.medications;
        }
        if (!cabinetSaved && metadata.medicationSchedules.length === 0 && store.medicationSchedules.length > 0) {
            syncPatch.medicationSchedules = store.medicationSchedules;
        }
        if (metadataSource === 'server' && (Object.keys(syncPatch).length > 0 || hasVolatileDietMetadata(user.user_metadata))) {
            // Undefined fields are left out of the saved metadata, which keeps the sign-in token small.
            const synced = await patchAccountMetadata(uid, () => ({
                ...syncPatch, recentDietSignals: undefined, dailyPreferences: undefined, dailyLogs: undefined,
            }));
            if (!isActiveLoad()) return;
            if (!synced) console.error('식단 초기 메타데이터 동기화 실패');
        }

        if (!localTreatmentMeta && resolvedTreatmentMeta) {
            localStorage.setItem(getTreatmentMetaKey(uid), JSON.stringify(resolvedTreatmentMeta));
        }
        if (
            JSON.stringify(store.medications) !== JSON.stringify(resolvedMedications) ||
            JSON.stringify(store.medicationSchedules) !== JSON.stringify(resolvedMedicationSchedules)
        ) {
            localStorage.setItem(
                getStoreKey(uid),
                JSON.stringify({
                    ...store,
                    medications: resolvedMedications,
                    medicationSchedules: resolvedMedicationSchedules,
                } satisfies DietStore)
            );
        }

        syncedLogSignaturesRef.current = Object.fromEntries(
            Object.entries(tableMode === 'local' ? mergedLogs : serverLogs).map(([dateKey, log]) => [dateKey, JSON.stringify(log)])
        );
        // A check from the last visit that the account does not have yet is not shown as done either.
        if (tableMode === 'table') for (const [dateKey, log] of Object.entries(unsentLogs)) {
            const saved = serverLogs[dateKey];
            for (const medicationId of new Set([log, saved].flatMap((day) => day?.medicationTakenIds ?? []))) {
                const taken = isMedicationTaken(log, medicationId);
                if (taken === isMedicationTaken(saved, medicationId)) continue;
                medicationChecksRef.current.set(`${dateKey}|${medicationId}`, { dateKey, medicationId, taken, defaultLog: log });
                mergedLogs[dateKey] = withMedicationTaken(mergedLogs[dateKey], medicationId, !taken);
            }
        }
        setMedicationFeedback(Object.fromEntries([...medicationChecksRef.current.values()].map(({ dateKey }) => [dateKey, { error: CHECK_UNSENT_MESSAGE }])));
        sentLogsRef.current = sentLogs;
        unsentDatesRef.current = new Set();
        logsRef.current = mergedLogs;
        setLogs(mergedLogs);
        setUserId(uid);
        setMedications(resolvedMedications);
        setMedicationSchedules(resolvedMedicationSchedules);
        setMedicationCabinet(readMedicationCabinet(user.user_metadata));
        setAdditionalConditions(resolvedAdditionalConditions);
        setDailyPreferences(resolvedDailyPreferences);
        setCarryPreferences([]);
        setDraftTodayPreferences(resolvedDailyPreferences[todayKey] ?? []);
        setProposalRequested(false);

        accountRef.current.ready = true;
        setStoreReady(true);
        setLoading(false);
        } catch {
            if (!isActiveLoad()) return;
            accountRef.current.ready = false;
            setStoreReady(false);
            setLoading(false);
            setError('기록을 불러오지 못했어요. 연결과 브라우저 저장공간을 확인한 뒤 다시 불러와 주세요.');
        }
    }, [todayKey]);

    useEffect(() => {
        accountRef.current.mounted = true;
        let timer = window.setTimeout(() => { void loadInitial(); }, 0);
        const subscription = supabase?.auth.onAuthStateChange((event, session) => {
            if (event === 'INITIAL_SESSION') return;
            const nextUserId = session?.user.id ?? null;
            if (event !== 'SIGNED_OUT' && nextUserId === accountRef.current.userId) return;
            accountRef.current = { userId: nextUserId, revision: accountRef.current.revision + 1, ready: false, mounted: true };
            logsRef.current = {};
            syncedLogSignaturesRef.current = {};
            sentLogsRef.current = {};
            medicationChecksRef.current.clear();
            pendingMedicationRef.current.clear();
            dailyLogsStorageModeRef.current = 'unknown';
            setStoreReady(false);
            setUserId(null);
            setLogs({});
            setMedicationSchedules([]);
            setMedicationCabinet([]);
            setAdditionalConditions([]);
            setPendingMedicationKeys([]);
            setMedicationFeedback({});
            setSaving(false);
            setLoading(true);
            window.clearTimeout(timer);
            timer = window.setTimeout(() => { void loadInitial(); }, 0);
        }).data.subscription;
        return () => {
            // The automatic save timer stops here, so send the rest from the device copy.
            const { userId: leavingUserId, ready } = accountRef.current;
            if (ready && leavingUserId) void sendUnsentLogs(leavingUserId);
            accountRef.current.mounted = false;
            accountRef.current.ready = false;
            accountRef.current.revision += 1;
            window.clearTimeout(timer);
            subscription?.unsubscribe();
        };
    }, [loadInitial]);

    useEffect(() => {
        if (!storeReady || !userId || !accountRef.current.ready || accountRef.current.userId !== userId) {
            return;
        }
        const account = { userId, revision: accountRef.current.revision };
        try {
        const storeKey = getStoreKey(userId);
        const latestStored = parseStore(localStorage.getItem(storeKey));
        const payload: DietStore = {
            logs,
            medications: latestStored.medications,
            medicationHistory: latestStored.medicationHistory,
            medicationSchedules: latestStored.medicationSchedules,
            preferences: latestStored.preferences,
            dailyPreferences,
            carryPreferences,
        };

        localStorage.setItem(storeKey, JSON.stringify(payload));
        } catch {
            queueMicrotask(() => {
                if (isCurrentLogAccount(account)) setError('이 기기에 기록을 보관하지 못했어요. 브라우저 저장공간을 확인해 주세요.');
            });
        }
    }, [storeReady, userId, logs, dailyPreferences, carryPreferences, isCurrentLogAccount]);

    /**
     * An open medicine list tells by itself that its checks are not saved yet. Above the save button the same
     * message would push that list down, and pressing the same spot again would tick another medicine.
     * It says nothing about the foods of that day.
     */
    const isToldByMedicationList = useCallback((dateKeys: string[]) => {
        const { open, dataset } = medicationListRef.current ?? {};
        const checkedDates = [...medicationChecksRef.current.values()].map((check) => check.dateKey);
        return open && dateKeys.every((dateKey) => dateKey === dataset?.date && checkedDates.includes(dateKey)
            && syncedLogSignaturesRef.current[dateKey] === JSON.stringify(logsRef.current[dateKey]));
    }, []);

    const saveUnsavedLogs = useCallback(async () => {
        const { userId: accountUserId, revision, ready } = accountRef.current;
        if (!accountUserId || !ready) return;
        const account = { userId: accountUserId, revision };
        const result = await persistLogDates(account, getUnsavedDates());
        if (!isCurrentLogAccount(account)) return;
        if (result.status === 'failed' && !isToldByMedicationList(getUnsavedDates())) setError(result.message);
    }, [getUnsavedDates, persistLogDates, isCurrentLogAccount, isToldByMedicationList]);

    /** Keep what the account has not confirmed on this device: leaving, closing the app or a failed save must not lose it. */
    const keepUnsentLogs = useCallback((accountUserId: string) => {
        const dateKeys = getUnsavedDates();
        const settledDates = [...unsentDatesRef.current].filter((dateKey) => !dateKeys.includes(dateKey));
        keepPendingLogs(localStorage, accountUserId, Object.fromEntries(dateKeys.map((dateKey) => [dateKey, {
            log: getLogToSave(dateKey),
            before: parseSignature(syncedLogSignaturesRef.current[dateKey]) ?? undefined,
            sent: parseSignature(sentLogsRef.current[dateKey]) ?? undefined,
        }])), settledDates, new Date().toISOString());
        unsentDatesRef.current = new Set(dateKeys);
    }, [getLogToSave, getUnsavedDates]);

    useEffect(() => {
        if (!storeReady || !userId || !accountRef.current.ready || accountRef.current.userId !== userId) {
            return;
        }
        const hadUnsent = unsentDatesRef.current.size > 0;
        keepUnsentLogs(userId);
        // Also after a change was taken back: the message about the failed save has to go.
        if (!hadUnsent && unsentDatesRef.current.size === 0) return;
        const timer = window.setTimeout(() => { void saveUnsavedLogs(); }, 900);
        return () => window.clearTimeout(timer);
    }, [storeReady, userId, logs, keepUnsentLogs, saveUnsavedLogs]);

    useEffect(() => {
        // Leaving the app, coming back and reconnecting are all good moments to send the rest.
        const saveNow = () => { void saveUnsavedLogs(); };
        const readThenSave = () => {
            const { userId: accountUserId, revision, ready } = accountRef.current;
            if (!accountUserId || !ready) return;
            const from = [offsetDateKey(koreaDateKey(), -6), selectedDate].sort()[0];
            void logSaveQueue.enqueue(() => adoptNewerLogs({ userId: accountUserId, revision }, from)).then(saveUnsavedLogs, saveUnsavedLogs);
        };
        const onVisibilityChange = () => (document.visibilityState === 'visible' ? readThenSave : saveNow)();
        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('pagehide', saveNow);
        window.addEventListener('online', readThenSave);
        return () => {
            document.removeEventListener('visibilitychange', onVisibilityChange);
            window.removeEventListener('pagehide', saveNow);
            window.removeEventListener('online', readThenSave);
        };
    }, [saveUnsavedLogs, adoptNewerLogs, selectedDate]);

    /** Going on with something else does not mean that the failed record has been sent. */
    const clearOtherError = () => setError((current) => isSaveError(current) ? current : '');

    // Today stays out of the address: a page kept overnight must open the new day, not yesterday.
    const recordHref = (dateKey: string, slot: MealSlot) => {
        const params = new URLSearchParams({ view: 'record', meal: slot });
        if (dateKey !== todayKey) params.set('date', dateKey);
        return `/diet?${params.toString()}`;
    };

    const changeRecordSelection = (dateKey: string, slot: MealSlot) => {
        router.replace(recordHref(dateKey, slot), { scroll: false });
        clearOtherError();
        setOpenSubstituteTarget(null);
    };

    const selectRecordDate = (nextDateKey: string) => {
        const normalizedDateKey = nextDateKey.trim();
        if (!isSelectableRecordDate(normalizedDateKey, todayKey)) {
            if (normalizedDateKey) setError('오늘까지의 올바른 날짜를 선택해 주세요.');
            return;
        }
        changeRecordSelection(normalizedDateKey, activeRecordSlot);
    };

    const updateCurrentLog = useCallback((updater: (current: DayLog) => DayLog) => {
        if (!accountRef.current.ready || accountRef.current.userId !== userId
            || !isEditableMedicationDate(selectedDate, koreaDateKey())) return;
        const previous = logsRef.current;
        const next = { ...previous, [selectedDate]: updater(resolveSelectedLog(previous[selectedDate])) };
        logsRef.current = next;
        setLogs(next);
    }, [selectedDate, resolveSelectedLog, userId]);

    const toggleDraftTodayPreference = (pref: PreferenceType) => {
        setProposalRequested(false);
        setDraftTodayPreferences((prev) => {
            if (prev.includes(pref)) {
                return prev.filter((item) => item !== pref);
            }
            return [...prev, pref];
        });
    };

    const setTodayDietMode = (checked: boolean) => {
        clearOtherError();
        setProposalRequested(false);
        setDailyPreferences((prev) => {
            const current = prev[todayKey] ?? [];
            const next = checked
                ? mergePreferences(current, ['weight_loss'])
                : current.filter((item) => item !== 'weight_loss');
            return {
                ...prev,
                [todayKey]: next,
            };
        });
        setDraftTodayPreferences((prev) =>
            checked ? mergePreferences(prev, ['weight_loss']) : prev.filter((item) => item !== 'weight_loss')
        );
        setMessage(checked ? '체중 조절 안내를 함께 보여드려요. 메뉴와 양은 줄이지 않았어요.' : '체중 조절 안내를 껐어요.');
    };

    const applyRecentRecordRecommendation = () => {
        clearOtherError();
        setMessage('');
        setProposalRequested(false);
        setDraftTodayPreferences(mergePreferences(userSelectedTodayPreferences, recentRecordRecommendations));
        setMessage('최근 기록 기반 추천을 오늘 방향에 적용했어요.');
    };

    const requestTodayProposal = () => {
        clearOtherError();
        setMessage('');
        setProposalRequested(true);

        if (draftTodayPreferences.length === 0) {
            setMessage('원하는 방향을 선택하면 당일 수정 제안을 볼 수 있어요.');
            return;
        }

        setMessage('수정 제안을 준비했어요. 아래 버튼으로 오늘 식단 변경을 확정해 주세요.');
    };

    const confirmTodayPlanChange = () => {
        clearOtherError();
        setMessage('');

        const confirmedPreferences = draftTodayPreferences;
        const menuOf = (plan: DayPlan) => JSON.stringify(SLOT_ORDER.map((slot) => [plan[slot].riceType, plan[slot].main, plan[slot].soup, plan[slot].sides]));
        const menuChanged = menuOf(proposedTodayOptimization.plan) !== menuOf(todayPlan);
        setDailyPreferences((prev) => ({
            ...prev,
            [todayKey]: confirmedPreferences,
        }));
        setCarryPreferences([]);
        setProposalRequested(false);
        setShowTodayPreferencePanel(false);
        setMessage(missingDishNote(proposedTodayOptimization.plan, confirmedPreferences) ?? (menuChanged
            ? '오늘 식단을 바꿨어요. 내일은 기본 설정으로 돌아가요.'
            : '메뉴는 그대로예요. 먹는 방법은 ‘이 식단을 추천한 이유’에서 볼 수 있어요.'));
    };

    const toggleMealItem = (slot: MealSlot, itemId: string) => {
        updateCurrentLog((current) => ({
            ...current,
            meals: {
                ...current.meals,
                [slot]: current.meals[slot].map((item) =>
                    item.id === itemId
                        ? {
                              ...item,
                              eaten: !item.eaten,
                              notEaten: false,
                          }
                        : item
                ),
            },
        }));
    };

    const markMealAsNotEaten = (slot: MealSlot, itemId: string) => {
        updateCurrentLog((current) => ({
            ...current,
            meals: {
                ...current.meals,
                [slot]: current.meals[slot].map((item) =>
                    item.id === itemId
                        ? {
                              ...item,
                              eaten: false,
                              notEaten: !item.notEaten,
                          }
                        : item
                ),
            },
        }));
    };

    const setMealSlotStatus = (slot: MealSlot, status: 'eaten' | 'not_eaten' | 'reset') => {
        if (status === 'reset') {
            setOpenSubstituteTarget((prev) => (prev?.slot === slot ? null : prev));
        }
        updateCurrentLog((current) => ({
            ...current,
            meals: {
                ...current.meals,
                [slot]: current.meals[slot].map((item) => {
                    if (status === 'eaten') {
                        return {
                            ...item,
                            eaten: true,
                            notEaten: false,
                        };
                    }
                    if (status === 'not_eaten') {
                        return {
                            ...item,
                            eaten: false,
                            notEaten: true,
                        };
                    }
                    return {
                        ...item,
                        eaten: false,
                        notEaten: false,
                    };
                }),
            },
        }));
    };

    const toggleMealSubstitutePanel = (slot: MealSlot, itemId: string) => {
        setOpenSubstituteTarget((prev) => {
            if (prev?.slot === slot && prev.itemId === itemId) {
                return null;
            }
            return {
                slot,
                itemId,
            };
        });
    };

    const closeMealSubstitutePanel = (slot: MealSlot, itemId: string) => {
        setOpenSubstituteTarget(null);
        document.getElementById(`food-change-trigger-${slot}-${itemId}`)?.focus({ preventScroll: true });
    };

    const applyMealSubstitute = (
        slot: MealSlot,
        itemId: string,
        originalName: string,
        substituteName: string
    ) => {
        const normalizedSubstitute = cleanMealName(substituteName);
        if (!normalizedSubstitute) {
            return;
        }

        updateCurrentLog((current) => ({
            ...current,
            meals: {
                ...current.meals,
                [slot]: current.meals[slot].map((item) =>
                    item.id === itemId
                        ? {
                              ...item,
                              name: normalizedSubstitute,
                              eaten: true,
                              notEaten: false,
                              isManual: true,
                              servings: 1,
                          }
                        : item
                ),
            },
        }));

        closeMealSubstitutePanel(slot, itemId);
        setMessage(`"${stripPortionLabel(originalName)}" 대신 "${normalizedSubstitute}"으로 기록했어요.`);
    };

    const addMealItem = useCallback((
        slot: MealSlot,
        matchedFoodName?: string
    ) => {
        // Only an explicit suggestion tap may change the food the user typed.
        const normalizedName = cleanMealName(matchedFoodName ?? newItemBySlot[slot]);
        if (!normalizedName) {
            return;
        }
        const now = Date.now();
        const lastManualAdd = lastManualAddRef.current;
        if (
            lastManualAdd &&
            lastManualAdd.slot === slot &&
            lastManualAdd.name === normalizedName &&
            now - lastManualAdd.at < 700
        ) {
            return;
        }
        lastManualAddRef.current = {
            slot,
            name: normalizedName,
            at: now,
        };

        updateCurrentLog((current) => ({
            ...current,
            meals: {
                ...current.meals,
                [slot]: [
                    ...current.meals[slot],
                    {
                        id: `${selectedDate}-${slot}-${Date.now()}`,
                        name: normalizedName,
                        eaten: true,
                        notEaten: false,
                        isManual: true,
                        servings: 1,
                    },
                ],
            },
        }));

        setMessage(`"${normalizedName}"을 추가했어요.`);

        setTypedFoods((prev) => ({ ...prev, [`${selectedDate}|${slot}`]: '' }));
    }, [newItemBySlot, selectedDate, updateCurrentLog]);

    const changeMedicationTakenForDate = async (dateKey: string, medicationId: string, taken: boolean) => {
        const currentAccount = accountRef.current;
        const fail = (text: string) => setMedicationFeedback((previous) => ({ ...previous, [dateKey]: { error: text } }));
        if (!currentAccount.ready || !currentAccount.mounted || !userId || currentAccount.userId !== userId) {
            fail('로그인을 확인한 뒤 다시 시도해 주세요.');
            return;
        }
        if (!isEditableMedicationDate(dateKey, koreaDateKey())) {
            fail('오늘까지의 복용 기록만 남길 수 있어요.');
            return;
        }
        if (!medicationId.trim() || medicationSchedules.filter((item) => item.id === medicationId).length !== 1) {
            fail('복용 일정을 확인하지 못했어요. 약 화면에서 다시 확인해 주세요.');
            return;
        }
        const key = `${dateKey}|${medicationId}`;
        if ([...pendingMedicationRef.current].some((pendingKey) => pendingKey.startsWith(`${dateKey}|`))) return;
        // Aimed at the list as it was: the box has just been ticked by itself, or another one has moved under the finger.
        if (Date.now() - Math.max(shownByItselfRef.current.get(key) ?? 0, medicationListMovedAtRef.current) < 1000) return;
        const account = { userId, revision: currentAccount.revision };
        medicationChecksRef.current.set(key, { dateKey, medicationId, taken, defaultLog: buildDefaultLog(dateKey, getPlanForDate(dateKey)) });
        pendingMedicationRef.current.add(key);
        setPendingMedicationKeys([...pendingMedicationRef.current]);
        setMedicationFeedback((previous) => ({ ...previous, [dateKey]: {} }));
        keepUnsentLogs(userId);
        const result = await persistLogDates(account, [dateKey]);
        // After leaving, the copy kept on this device is sent instead.
        if (!isCurrentLogAccount(account)) return;
        pendingMedicationRef.current.delete(key);
        setPendingMedicationKeys([...pendingMedicationRef.current]);
        keepUnsentLogs(userId);
        // The checks may have arrived even though saving the rest of the day failed.
        if (![...medicationChecksRef.current.values()].some((check) => check.dateKey === dateKey)) {
            setMedicationFeedback((previous) => ({
                ...previous,
                [dateKey]: { notice: dailyLogsStorageModeRef.current === 'local' ? '이 기기에 복용 기록을 저장했어요.' : '복용 기록을 저장했어요.' },
            }));
        } else if (result.status === 'failed') {
            fail(result.message.startsWith(LOG_SAVE_FAILED_MESSAGE) ? CHECK_UNSENT_MESSAGE : result.message);
        }
        // The list with that message may be closed by now, or show another day.
        if (result.status === 'failed' && !isToldByMedicationList([dateKey])) setError(result.message);
    };

    const medicationItemsForDate = (dateKey: string, schedules: MedicationSchedule[]): MedicationChecklistItem[] => {
        const takenIds = new Set(logs[dateKey]?.medicationTakenIds ?? []);
        const savingDate = pendingMedicationKeys.some((key) => key.startsWith(`${dateKey}|`));
        return schedules.filter((item) => isMedicationDueOn(item, dateKey)).map((item) => ({
            id: item.id,
            name: item.name,
            timingLabel: item.timingLabel ?? medicationTimingLabel(item.timing),
            taken: takenIds.has(item.id),
            scheduled: dateKey > todayKey,
            pending: pendingMedicationKeys.includes(`${dateKey}|${item.id}`),
            disabled: savingDate || !storeReady || loading || !userId || medicationSchedules.filter((schedule) => schedule.id === item.id).length !== 1,
        }));
    };
    const selectedDateMedications = medicationItemsForDate(selectedDate, sortedMedicationSchedules);
    const medicationErrorForDate = (dateKey: string) => medicationFeedback[dateKey]?.error
        || (medicationSchedules.some((item) => medicationSchedules.filter((other) => other.id === item.id).length !== 1)
            ? '중복된 복용 일정이 있어요. 약 화면에서 확인해 주세요.' : undefined);

    const saveCurrentRecord = async () => {
        if (saving) return;
        const currentAccount = accountRef.current;
        if (!userId || !currentAccount.ready || currentAccount.userId !== userId) {
            setError(LOGIN_CHECK_MESSAGE);
            return;
        }
        if (!isEditableMedicationDate(selectedDate, koreaDateKey())) {
            setError('오늘까지의 기록만 저장할 수 있어요.');
            return;
        }
        const account = { userId, revision: currentAccount.revision };
        const dateKey = selectedDate;
        // A food typed here but not added yet belongs to the record being saved, unless its field was closed again.
        if (foodAddRef.current?.open) addMealItem(activeRecordSlot);
        const shownLog = resolveSelectedLog(logsRef.current[dateKey]);
        if (logsRef.current[dateKey] !== shownLog) {
            const next = { ...logsRef.current, [dateKey]: shownLog };
            logsRef.current = next;
            setLogs(next);
        }
        setSaving(true);
        clearOtherError();
        const result = await persistLogDates(account, [dateKey, ...getUnsavedDates()]);
        if (!isCurrentLogAccount(account)) return;
        setSaving(false);
        if (result.status === 'failed') setError(result.message);
        else if (result.status === 'saved') showSaveSuccessPopup(
            result.storage === 'local' ? RECORD_SAVE_SUCCESS_MESSAGE_LOCAL : RECORD_SAVE_SUCCESS_MESSAGE
        );
    };

    const saveRecord = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        await saveCurrentRecord();
    };

    const renderRecommendedPortions = (slot: MealSlot) => (
        <PersonalizedPortionGuide guide={viewedPortions} slot={slot} />
    );

    if (loading) {
        return (
            <main className="dietWorkspace space-y-6" aria-busy="true">
                <header className="uiPageHeader">
                    <p>매일의 식사를 가볍게</p>
                    <h1>{openRecordView ? '식사 기록' : '오늘의 식단'}</h1>
                </header>
                <section className="uiCard p-6" role="status">
                    <p className="text-sm text-gray-600">식단을 준비하고 있어요.</p>
                    <div className="mt-5 h-24 animate-pulse rounded-2xl bg-[var(--ui-surface-muted)]" aria-hidden="true" />
                </section>
            </main>
        );
    }

    if (!hasSupabaseEnv || !supabase) {
        return (
            <main className="dietWorkspace space-y-6">
                <header className="uiPageHeader"><h1>식단을 잠시 불러올 수 없어요</h1></header>
                <section className="uiCard p-6" role="alert">
                    <p className="text-gray-600">잠시 후 다시 방문해 주세요.</p>
                    <button type="button" onClick={() => window.location.reload()} className="uiButton uiButton--primary mt-5">다시 불러오기</button>
                </section>
            </main>
        );
    }

    if (!storeReady && error) {
        return (
            <main className="dietWorkspace space-y-6">
                <header className="uiPageHeader"><h1>기록을 불러오지 못했어요</h1></header>
                <section className="uiCard p-6" role="alert">
                    <p className="text-[var(--ui-muted)]">{error}</p>
                    <button type="button" onClick={() => retryLoad(() => { void loadInitial(); })} className="uiButton uiButton--primary mt-5">다시 불러오기</button>
                </section>
            </main>
        );
    }

    if (!userId) {
        return (
            <main className="dietWorkspace space-y-6 pb-6">
                <section className="welcomePanel">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--ui-surface)] text-[var(--ui-accent)]" aria-hidden="true">
                            {openRecordView ? <ClipboardList size={25} /> : <Leaf size={25} />}
                        </span>
                        {!openRecordView && <NextVisitSummary />}
                    </div>
                    <p className="mt-7 text-sm font-medium text-[var(--ui-accent)]">{openRecordView ? '나를 돌보는 식단 관리' : '나를 위한 식단 제안'}</p>
                    <h1 className="mt-3 max-w-lg text-[2rem] font-semibold leading-[1.35] tracking-tight text-[var(--ui-ink)] sm:text-[2.75rem]">
                        {openRecordView ? <>오늘 먹은 음식을<br />편하게 기록해요.</> : <>오늘은 무엇을<br />먹으면 좋을까요?</>}
                    </h1>
                    <p className="mt-4 max-w-md text-base leading-relaxed text-[var(--ui-muted)]">
                        {openRecordView ? '한 끼씩 기록하고, 나의 식사 흐름을 살펴보세요.' : '내 몸에 맞는 한 끼를 간편하게 확인하세요.'}
                    </p>
                    <Link href="/auth" className="uiButton uiButton--primary mt-7 w-full sm:w-auto">
                        로그인하고 시작하기 <ArrowRight size={18} aria-hidden="true" />
                    </Link>
                </section>
                {!openRecordView && (
                    <details className="recommendationDisclosure">
                        <summary>건강 소식</summary>
                        <HealthNewsFeed />
                    </details>
                )}
                <p className="px-1 text-xs leading-relaxed text-[var(--ui-muted)]">{DISCLAIMER_TEXT}</p>
            </main>
        );
    }

    return (
        <main className={`dietWorkspace space-y-5 pb-8 ${openRecordView ? 'recordWorkspace' : 'recommendationWorkspace'}`}>
            <div className={openRecordView ? undefined : 'recommendationOverview'}>
                <header className="uiPageHeader min-w-0">
                    {openRecordView ? <><h1>식사 기록</h1><p>추천과 달라도, 먹은 음식 그대로.</p></> : <DailyVerse />}
                </header>
            {!openRecordView && (
            <section className="recommendationPlan" aria-label="식단 추천">
                <div className="recommendationPlanHeader">
                    <div className="min-w-0">
                        <h2 className="text-lg font-semibold">{viewedTodayLabel} 식단</h2>
                        <p className="mt-0.5 text-xs text-[var(--ui-muted)]">{viewedTodayDateLabel}</p>
                    </div>
                    <div className="recommendationDateControls">
                        <button type="button" onClick={() => setTodayPlanOffset((prev) => Math.max(-1, prev - 1))} disabled={todayPlanOffset <= -1} className="uiIconButton" aria-label="이전 날짜 식단 보기"><ChevronLeft size={19} /></button>
                        <button type="button" onClick={() => setTodayPlanOffset((prev) => Math.min(1, prev + 1))} disabled={todayPlanOffset >= 1} className="uiIconButton" aria-label="다음 날짜 식단 보기"><ChevronRight size={19} /></button>
                    </div>
                </div>
                <Link href="/profile" className="concernStrip">
                    {selectedConcerns.length > 0 ? (
                        <>
                            <span className="concernChips">
                                <span className="sr-only">식단에 반영한 건강 상태: </span>
                                {selectedConcerns.map(({ key, shortLabel }) => <span key={key} className="concernChip"><Check size={16} strokeWidth={2.6} aria-hidden="true" />{shortLabel}</span>)}
                            </span>
                            <ChevronRight size={18} aria-hidden="true" /><span className="sr-only">바꾸기</span>
                        </>
                    ) : <><span>병원에서 들은 말을 식단에 넣어 보세요</span><ChevronRight size={18} aria-hidden="true" /></>}
                </Link>
                {error && <p role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p>}
                <RecommendedMeals
                    plan={viewedTodayPlan}
                    dateLabel={viewedTodayDateLabel}
                    recordHrefFor={viewedTodayDateKey <= todayKey ? (slot) => recordHref(viewedTodayDateKey, slot) : undefined}
                    recordedSlots={Object.fromEntries(SLOT_ORDER.map((slot) => [slot, logs[viewedTodayDateKey]?.meals[slot].some((item) => item.eaten || item.notEaten) ?? false]))}
                    medicationsBySlot={{
                        breakfast: medicationItemsForDate(viewedTodayDateKey, medicationSchedulesByTiming.breakfast),
                        lunch: medicationItemsForDate(viewedTodayDateKey, medicationSchedulesByTiming.lunch),
                        dinner: medicationItemsForDate(viewedTodayDateKey, medicationSchedulesByTiming.dinner),
                    }}
                    onMedicationTakenChange={(id, taken) => { void changeMedicationTakenForDate(viewedTodayDateKey, id, taken); }}
                    medicationNotice={medicationFeedback[viewedTodayDateKey]?.notice}
                    medicationError={medicationErrorForDate(viewedTodayDateKey)}
                    highlightsFor={(slot) => mealConcernHighlights(viewedTodayPlan[slot], concernKeys)}
                    renderPortions={renderRecommendedPortions}
                    renderNutrition={(slot) => <MealNutrition meal={viewedTodayPlan[slot]} portionsByFood={viewedPortions.status === 'ready' ? viewedPortions.meals[slot].gramsByFood : undefined} />}
                />
            </section>
            )}
                {!openRecordView && <NextVisitSummary />}
            </div>
            {!openRecordView && lowMedicines.length > 0 && (
                <Link href="/medicine" className="lowMedicine">
                    <Pill size={24} aria-hidden="true" />
                    <span>
                        <strong>{lowMedicines[0].item.name}{lowMedicines.length > 1 ? ` 외 ${lowMedicines.length - 1}개` : ''}</strong>
                        {describeSupply(lowMedicines[0].item, lowMedicines[0].supply)}
                    </span>
                    <ChevronRight size={20} aria-hidden="true" />
                </Link>
            )}
            {!openRecordView && (
                <details className="recommendationDisclosure">
                    <summary className="cursor-pointer py-4 text-sm font-semibold">식단 맞춤 설정</summary>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm leading-relaxed text-[var(--ui-muted)]">{describeFoodPersonalization(foodPersonalization).join(' · ') || '먹기 편한 음식과 피할 재료를 알려 주세요.'}</p>
                        <Link href="/profile#food-personalization" className="uiButton uiButton--secondary uiButton--small">맞춤 설정</Link>
                    </div>
                <details className="mt-3 rounded-xl border border-gray-200 px-3 dark:border-gray-700">
                    <summary className="cursor-pointer py-3 text-sm font-semibold text-gray-700 dark:text-gray-200">체중 관리 설정</summary>
                    <p className="mb-2 text-sm text-gray-600 dark:text-gray-300">의료진과 체중감량을 정한 경우에만 선택해 주세요. 식사가 불편할 때는 적용하지 않아요.</p>
                    <div className="flex items-center justify-between gap-3 pb-3">
                        <div className="flex min-w-0 items-center gap-1.5">
                            <p className="truncate text-sm font-semibold text-[var(--ui-ink)]">다이어트 체크</p>
                            <button
                                type="button"
                                onClick={() => setShowDietModeInfoModal(true)}
                                className="uiIconButton"
                                aria-label="다이어트 체크 안내 열기"
                            >
                                <CircleHelp className="h-4 w-4" />
                            </button>
                        </div>
                        <input
                            type="checkbox"
                            checked={todayDietModeChecked}
                            onChange={(event) => setTodayDietMode(event.target.checked)}
                            className="h-5 w-5 accent-[var(--ui-accent)]"
                            aria-label="다이어트 체크"
                            disabled={!isViewingToday || foodPersonalization.symptoms.length > 0}
                        />
                    </div>
                    {!isViewingToday && (
                        <p className="mt-1.5 text-xs text-[var(--ui-accent)]">
                            다이어트 체크 변경은 오늘 식단에서만 가능해요.
                        </p>
                    )}
                </details>

                <details className="mt-3 rounded-xl border border-gray-200 px-3 pb-3 dark:border-gray-700">
                    <summary className="cursor-pointer py-3 text-sm font-semibold text-gray-900 dark:text-gray-100">간식과 음료 안내</summary>
                    <div className="snackSuggestion">
                        <p className="font-semibold">{viewedTodayPlan.snack.main || '간식 구성 확인 필요'}</p>
                        <p className="text-sm text-[var(--ui-muted)]">{[...viewedTodayPlan.snack.sides, viewedTodayPlan.snack.soup].filter(Boolean).join(' · ')}</p>
                        <details className="mealDialogDetail">
                            <summary>간식 준비 방법과 양</summary>
                            <ol className="list-decimal space-y-2 pl-5 text-sm">
                                {uniqueRecipeSteps(viewedTodayPlan.snack.recipeSteps).map((step) => <li key={step}>{step}</li>)}
                            </ol>
                            {renderRecommendedPortions('snack')}
                        </details>
                    </div>
                    {hasRenalDietRestrictions(userDietContext) ? <p className="text-sm leading-relaxed text-[var(--ui-muted)]">간식과 음료 종류·양은 의료진과 정한 식사·수분 지침을 따라 주세요.</p> : <>
                    <p className="mt-1 text-sm text-gray-700 dark:text-gray-200">- 간식 권장 시간: {snackCoffeeRecommendedTime.snack}</p>
                    <p className="mt-1 text-sm text-gray-700 dark:text-gray-200">- {timingGuide.snack}</p>
                    <div className="mt-3 rounded-lg border border-gray-200 bg-white p-2 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200">
                        {dailyCoffeeRecommendations.length > 0 && (
                            <div>
                                <p className="font-semibold text-gray-900 dark:text-gray-100">오늘 커피(원할 때만)</p>
                                {dailyCoffeeRecommendations.map((item) => (
                                    <p key={`coffee-${item.name}`} className="mt-1">
                                        - <span className="font-semibold">{item.name}</span>: {item.reason}
                                    </p>
                                ))}
                            </div>
                        )}
                        {dailyTeaRecommendations.length > 0 && (
                            <div className="mt-2">
                                <p className="font-semibold text-gray-900 dark:text-gray-100">오늘 차(원할 때만)</p>
                                {dailyTeaRecommendations.map((item) => (
                                    <p key={`tea-${item.name}`} className="mt-1">
                                        - <span className="font-semibold">{item.name}</span>: {item.reason}
                                    </p>
                                ))}
                            </div>
                        )}
                        <p className="mt-2 font-semibold text-gray-900 dark:text-gray-100">음료 가이드(필수 아님)</p>
                        <p className="mt-1">- 커피(원할 때만) 권장 시간: {snackCoffeeRecommendedTime.coffee}</p>
                        <p className="mt-1">- 차(원할 때만) 권장 시간: {snackCoffeeRecommendedTime.tea}</p>
                        <p className="mt-1">- {timingGuide.coffee}</p>
                        <p className="mt-1">- {timingGuide.tea}</p>
                        <p className="mt-1">- {beverageCaution}</p>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                        <button
                            type="button"
                            onClick={() => setOpenRecipeSlot('coffee')}
                            className="uiButton uiButton--secondary uiButton--small"
                        >
                            커피/차 가이드 보기
                        </button>
                    </div>
                    </>}
                </details>

                <details className="mt-3 rounded-xl border border-gray-200 px-3 pb-3 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-200">
                    <summary className="cursor-pointer py-3 font-semibold">이 식단을 추천한 이유</summary>
                    <p className="mt-1 text-xs text-[var(--ui-accent)]">
                        암 종류/치료 단계/복용 정보를 기준으로 실제 반영된 항목이에요.
                    </p>
                    <div className="mt-2 space-y-1">
                        {viewedTodayNotes.length > 0 ? (
                            viewedTodayNotes.map((note) => <p key={note}>- {note}</p>)
                        ) : (
                            <p>- 개인 조건이 없거나 매칭되지 않아 월간 재료와 조리법의 다양성을 고려해 구성했어요.</p>
                        )}
                    </div>
                </details>
                </details>
            )}

            {showDietModeInfoModal && (
                <div
                    className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/50 p-3 sm:p-4"
                    onClick={() => setShowDietModeInfoModal(false)}
                >
                    <section
                        className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-5 shadow-xl max-h-[70dvh] overflow-y-auto overscroll-contain dark:border-gray-800 dark:bg-gray-900"
                        onClick={(event) => event.stopPropagation()}
                        role="dialog" aria-modal="true" aria-label="식단 상세 안내" tabIndex={-1}
                    >
                        <div className="galaxySafeHeader">
                            <h2 className="galaxySafeHeader__main text-lg font-semibold text-gray-900 dark:text-gray-100">
                                다이어트 체크 안내
                            </h2>
                            <button
                                type="button"
                                onClick={() => setShowDietModeInfoModal(false)}
                                className="uiButton uiButton--secondary uiButton--small"
                            >
                                닫기
                            </button>
                        </div>
                        <div className="mt-3 space-y-1 text-sm text-gray-700 dark:text-gray-200">
                            <p>체크하면 체중 조절 안내를 함께 보여드려요. 치료 중이라 메뉴와 양은 줄이지 않아요.</p>
                            <p>
                                최근 기록 자동 반영:{' '}
                                {adaptiveTodayPreferences.length > 0
                                    ? adaptiveTodayPreferences.map((item) => preferenceLabel(item)).join(', ')
                                    : '단백질 강화, 채소 듬뿍'}
                            </p>
                        </div>
                    </section>
                </div>
            )}

            {openRecipeContent && openRecipeSlot && (
                <div
                    className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/50 p-3 sm:p-4"
                    onClick={() => setOpenRecipeSlot(null)}
                >
                    <section
                        className="w-full max-w-lg rounded-xl border border-gray-200 bg-white p-5 shadow-xl max-h-[70dvh] overflow-y-auto overscroll-contain dark:border-gray-800 dark:bg-gray-900"
                        onClick={(event) => event.stopPropagation()}
                        role="dialog" aria-modal="true" aria-label="식단 상세 안내" tabIndex={-1}
                    >
                        <div className="galaxySafeHeader">
                            <div className="galaxySafeHeader__main">
                                <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{openRecipeContent.title}</h2>
                                <p className="mt-1 text-sm font-semibold text-gray-800 dark:text-gray-100">
                                    {openRecipeContent.recipeName}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setOpenRecipeSlot(null)}
                                className="uiButton uiButton--secondary uiButton--small"
                            >
                                닫기
                            </button>
                        </div>
                        <div className="mt-3 space-y-1 text-sm text-gray-700 dark:text-gray-200">
                            {openRecipeContent.recipeSteps.map((step, index) => (
                                <p key={`${openRecipeContent.recipeName}-${index}`}>- {step}</p>
                            ))}
                        </div>
                    </section>
                </div>
            )}

            {message && (
                <section
                    role="status"
                    className={openRecordView ? 'sr-only' : 'uiCard p-4 text-[var(--ui-accent)]'}
                >
                    <p className="text-sm font-semibold">{message}</p>
                </section>
            )}

            {saveSuccessPopupOpen && (
                <div className="fixed inset-x-0 bottom-24 z-[60] px-4" role="status">
                    <section className="mx-auto w-full max-w-lg rounded-2xl bg-[var(--ui-ink)] p-4 text-[var(--ui-surface)] shadow-xl">
                        <div className="flex items-center gap-2">
                            <p className="min-w-0 flex-1 text-sm font-semibold">{saveSuccessPopupMessage}</p>
                            <button type="button" onClick={closeSaveSuccessPopup} className="uiButton uiButton--secondary uiButton--small">
                                닫기
                            </button>
                        </div>
                    </section>
                </div>
            )}

            {!openRecordView && (
                <section className="recommendationDisclosure recommendationAdjustment">
                    <div className="galaxySafeHeader">
                        <h2 className="galaxySafeHeader__main galaxySafeText text-base font-semibold text-[var(--ui-ink)]">
                            오늘 식단 바꾸기
                        </h2>
                        <button
                            type="button"
                            aria-expanded={showTodayPreferencePanel}
                            onClick={() => setShowTodayPreferencePanel((prev) => !prev)}
                            className="uiButton uiButton--ghost uiButton--small"
                        >
                            {showTodayPreferencePanel ? '접기' : '변경'}
                        </button>
                    </div>

                    {showTodayPreferencePanel && (
                        <>
                            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                                이 선택은 오늘 식단에만 적용돼요. 다음 날에는 자동으로 초기화돼요.
                            </p>

                            <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700 dark:border-gray-800 dark:bg-gray-950/40 dark:text-gray-200">
                                <p className="font-semibold text-gray-900 dark:text-gray-100">최근 기록 기반 추천</p>
                                <p className="mt-1">
                                    {recentRecordRecommendations.length > 0
                                        ? recentRecordRecommendations.map((item) => preferenceLabel(item)).join(', ')
                                        : '아직 추천이 없어요.'}
                                </p>
                            </div>

                            <div className="mt-3 flex flex-wrap gap-2">
                                {PREFERENCE_OPTIONS.map((option) => {
                                    const selected = draftTodayPreferences.includes(option.key);
                                    const recommended = recentRecordRecommendations.includes(option.key);
                                    return (
                                        <button
                                            key={option.key}
                                            type="button"
                                            aria-pressed={selected}
                                            onClick={() => toggleDraftTodayPreference(option.key)}
                                            className={`uiButton uiButton--small ${selected ? 'uiButton--primary' : recommended ? 'uiButton--secondary' : 'uiButton--ghost'}`}
                                        >
                                            {option.label}
                                        </button>
                                    );
                                })}
                            </div>

                            <div className="mt-3 grid gap-2 text-sm text-gray-700 dark:text-gray-200 sm:grid-cols-2">
                                {PREFERENCE_OPTIONS.filter((option) => draftTodayPreferences.includes(option.key)).map((option) => (
                                    <p key={option.key}>- {option.guide}</p>
                                ))}
                                {draftTodayPreferences.length === 0 && (
                                    <p>- 선택한 방향이 없으면 균형형 기본 식단을 보여드려요.</p>
                                )}
                            </div>

                            <div className="mt-4 flex flex-wrap gap-2">
                                <button
                                    type="button"
                                    onClick={applyRecentRecordRecommendation}
                                    className="uiButton uiButton--secondary"
                                >
                                    추천 적용
                                </button>
                                <button
                                    type="button"
                                    onClick={requestTodayProposal}
                                    className="uiButton uiButton--secondary"
                                >
                                    변경 내용 보기
                                </button>
                                <button
                                    type="button"
                                    onClick={confirmTodayPlanChange}
                                    className="uiButton uiButton--primary"
                                >
                                    이대로 식단 바꾸기
                                </button>
                            </div>

                            {proposalRequested &&
                                (proposedTodayOptimization.notes.length > 0 || proposalWarnings.length > 0) && (
                                    <div className="mt-3 space-y-2">
                                        {proposedTodayOptimization.notes.length > 0 && (
                                            <div className="rounded-lg border border-[var(--ui-border)] bg-[var(--ui-accent-soft)] p-3 text-sm text-[var(--ui-accent)]">
                                                <p className="font-semibold">당일 수정 제안</p>
                                                {proposedTodayOptimization.notes.map((note) => (
                                                    <p key={note}>- {note}</p>
                                                ))}
                                            </div>
                                        )}
                                        {proposalWarnings.length > 0 && (
                                            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                                                <p className="font-semibold">주의할 점(최근 2주 기준)</p>
                                                {proposalWarnings.map((warning) => (
                                                    <p key={warning}>- {warning}</p>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}

                            <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs text-gray-600 dark:border-gray-800 dark:bg-gray-950/40 dark:text-gray-300">
                                <p>
                                    최근 기록 추천:{' '}
                                    {recentRecordRecommendations.length > 0
                                        ? recentRecordRecommendations.map((item) => preferenceLabel(item)).join(', ')
                                        : '없음'}
                                </p>
                                <p>
                                    현재 확정된 오늘 방향:{' '}
                                    {confirmedTodayPreferences.length > 0
                                        ? confirmedTodayPreferences.map((key) => preferenceLabel(key)).join(', ')
                                        : '없음'}
                                </p>
                                <p className="mt-1">안내: 방향 선택은 날짜별로 기록되고 다음 날에는 기본값(미선택)으로 시작해요.</p>
                            </div>
                        </>
                    )}
                </section>
            )}

            {openRecordView && (
                <>
                    <section id="today-record-section" className="recordDateSection" aria-label="기록 날짜">
                        <div className="recordDateBar">
                            <button type="button" className="uiIconButton" aria-label="이전 날짜 기록" disabled={selectedDate <= accountStartDateKey} onClick={() => selectRecordDate(offsetDateKey(selectedDate, -1))}><ChevronLeft size={18} /></button>
                            <input id="record-date" type="date" value={selectedDate} max={todayKey} onChange={(event) => selectRecordDate(event.target.value)} aria-label="기록 날짜 선택" />
                            <button type="button" className="uiIconButton" aria-label="다음 날짜 기록" disabled={selectedDate >= todayKey} onClick={() => selectRecordDate(offsetDateKey(selectedDate, 1))}><ChevronRight size={18} /></button>
                        </div>
                        <div className="recordHistoryLinks">
                            {selectedDate !== todayKey && <button type="button" className="uiButton uiButton--ghost uiButton--small" onClick={() => selectRecordDate(todayKey)}>오늘로</button>}
                            <Link href="/diet/calendar" className="uiButton uiButton--ghost uiButton--small">달력</Link>
                            <Link href="/diet/report" className="uiButton uiButton--ghost uiButton--small">리포트</Link>
                        </div>
                    </section>

                    {showRecordPlanModal && (
                        <div
                            className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/50 p-3 sm:p-4"
                            onClick={() => {
                                setShowRecordPlanModal(false);
                                setOpenRecordPortionSlot(null);
                            }}
                        >
                            <section
                                className="w-full max-w-3xl rounded-xl border border-gray-200 bg-white p-5 shadow-xl max-h-[70dvh] overflow-y-auto overscroll-contain dark:border-gray-800 dark:bg-gray-900"
                                onClick={(event) => event.stopPropagation()}
                                role="dialog" aria-modal="true" aria-label="기록일 식단 보기" tabIndex={-1}
                            >
                                <div className="galaxySafeHeader">
                                    <div className="galaxySafeHeader__main">
                                        <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                                            {selectedDateLabel} 식단 보기
                                        </h3>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowRecordPlanModal(false);
                                            setOpenRecordPortionSlot(null);
                                        }}
                                        className="uiButton uiButton--secondary uiButton--small"
                                    >
                                        닫기
                                    </button>
                                </div>

                                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                    {(['breakfast', 'lunch', 'dinner', 'snack'] as MealSlot[]).map((slot) => {
                                        const meal =
                                            slot === 'breakfast'
                                                ? selectedPlan.breakfast
                                                : slot === 'lunch'
                                                  ? selectedPlan.lunch
                                                  : slot === 'dinner'
                                                    ? selectedPlan.dinner
                                                    : selectedPlan.snack;
                                        const isRecordPortionOpen = openRecordPortionSlot === slot;
                                        return (
                                            <article
                                                key={`record-plan-${slot}`}
                                                className="rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-gray-950/40"
                                            >
                                                <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">{mealTypeLabel(slot)}</p>
                                                <p className="mt-1 text-sm text-gray-800 dark:text-gray-100">{meal.summary || '식사 구성 확인 필요'}</p>
                                                {slot !== 'snack' && (
                                                    <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">반찬: {meal.sides.join(', ')}</p>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => setOpenRecordPortionSlot((prev) => (prev === slot ? null : slot))}
                                                    className="uiButton uiButton--secondary mt-3 w-full"
                                                >
                                                    식사량 참고
                                                </button>
                                                {isRecordPortionOpen && (
                                                    <div className="mt-2 rounded-lg border border-gray-200 bg-white p-2 text-sm text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100">
                                                        <PersonalizedPortionGuide guide={selectedPortions} slot={slot} />
                                                    </div>
                                                )}
                                                <details className="mt-2">
                                                    <summary className="cursor-pointer py-3 text-sm font-semibold">추천 식단 영양 구성</summary>
                                                    <MealNutrition meal={meal} portionsByFood={selectedPortions.status === 'ready' ? selectedPortions.meals[slot].gramsByFood : undefined} />
                                                </details>
                                            </article>
                                        );
                                    })}
                                </div>
                            </section>
                        </div>
                    )}

                    <section className="uiCard recordCard">
                        <div className="recordCardHeading">
                            <h2 className="text-lg font-semibold">먹은 음식 체크</h2>
                            <button type="button" onClick={() => { setOpenRecordPortionSlot(null); setShowRecordPlanModal(true); }} className="uiButton uiButton--ghost uiButton--small">추천 식단 보기</button>
                        </div>
                        <div className="uiSegmented uiMealTabs mt-5" role="group" aria-label="기록할 식사 선택">
                            {SLOT_ORDER.map((slot) => <button key={slot} type="button" aria-pressed={activeRecordSlot === slot} onClick={() => changeRecordSelection(selectedDate, slot)}><span>{mealTypeLabel(slot)}</span>{selectedLog.meals[slot].some((item) => item.eaten) && <><Check size={13} aria-hidden="true" /><span className="sr-only">기록 있음</span></>}</button>)}
                        </div>

                        <form onSubmit={saveRecord} className="mt-4 space-y-4">
                            <div>
                                {[activeRecordSlot].map((slot) => {
                                    const items = selectedLog.meals[slot];
                                    const recordedCount = items.filter((item) => item.eaten).length;

                                    return (
                                        <article
                                            key={slot}
                                            className="space-y-3"
                                        >
                                            <details ref={foodAddRef} className="foodAddDisclosure">
                                                <summary><Plus size={17} aria-hidden="true" /> 다른 음식 추가</summary>
                                            <div className="flex items-stretch gap-2">
                                                <input
                                                    type="search"
                                                    aria-label={`${mealTypeLabel(slot)} 먹은 음식 검색`}
                                                    aria-describedby={`food-entry-help-${slot}`}
                                                    aria-controls={newItemBySlot[slot].trim() ? `food-results-${slot}` : undefined}
                                                    autoComplete="off"
                                                    autoCapitalize="none"
                                                    autoCorrect="off"
                                                    spellCheck={false}
                                                    enterKeyHint="done"
                                                    maxLength={60}
                                                    value={newItemBySlot[slot]}
                                                    onChange={(event) => setTypedFoods((prev) => ({
                                                        ...prev,
                                                        [`${selectedDate}|${slot}`]: event.target.value,
                                                    }))}
                                                    onKeyDown={(event) => {
                                                        if (event.key !== 'Enter') {
                                                            return;
                                                        }
                                                        if (event.nativeEvent.isComposing || event.repeat) {
                                                            return;
                                                        }
                                                        event.preventDefault();
                                                        event.stopPropagation();
                                                        addMealItem(slot);
                                                    }}
                                                    placeholder="먹은 음식 추가"
                                                    className="min-h-13 min-w-0 flex-1 rounded-xl border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] px-4 py-3 text-base text-[var(--ui-ink)] outline-none focus:border-[var(--ui-accent)] focus:ring-2 focus:ring-[var(--ui-accent-soft)]"
                                                />
                                                <button
                                                    type="button"
                                                    onClick={() => addMealItem(slot)}
                                                    disabled={!newItemBySlot[slot].trim()}
                                                    className="uiButton uiButton--primary shrink-0"
                                                >
                                                    <Plus size={17} aria-hidden="true" /> 추가
                                                </button>
                                            </div>
                                            {newItemBySlot[slot].trim().length > 0 && (
                                                <div id={`food-results-${slot}`} className="mt-2 rounded-xl border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-900">
                                                    <p className="text-sm font-semibold text-gray-800 dark:text-gray-100" aria-live="polite">
                                                        {manualMatchCandidatesBySlot[slot].some((candidate) => candidate.matchType === 'exact' || candidate.matchType === 'alias')
                                                            ? '찾은 음식과 비슷한 메뉴'
                                                            : '비슷한 이름의 음식'}
                                                    </p>
                                                    {manualMatchCandidatesBySlot[slot].length > 0 ? (
                                                        <div className="mt-2 grid max-h-72 grid-cols-1 gap-2 overflow-y-auto overscroll-contain sm:grid-cols-2">
                                                            {manualMatchCandidatesBySlot[slot].map((candidate) => (
                                                                <button
                                                                    key={`${slot}-${candidate.name}`}
                                                                    type="button"
                                                                    onClick={() => addMealItem(slot, candidate.name)}
                                                                    className="flex min-h-14 w-full flex-col justify-center gap-1 rounded-xl border border-[var(--ui-border)] px-3 py-3 text-left transition hover:bg-[var(--ui-accent-soft)]"
                                                                >
                                                                    <span className="block break-words text-sm font-semibold text-gray-900 dark:text-gray-100">{candidate.name}</span>
                                                                    <span className="block text-xs text-gray-600 dark:text-gray-300">
                                                                        {candidate.reason}
                                                                        {matchesAvoidedIngredient(candidate.name, foodPersonalization.avoidedIngredients) ? ' · 피할 재료 확인' : ''}
                                                                    </span>
                                                                </button>
                                                            ))}
                                                        </div>
                                                    ) : (
                                                        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
                                                            음식 이름이나 재료로 다시 찾아 보세요. 입력한 이름 그대로 추가할 수도 있어요.
                                                        </p>
                                                    )}
                                                    <p className="mt-2 text-xs leading-relaxed text-[var(--ui-muted)] dark:text-gray-400">비슷한 메뉴는 영양성분이 같다는 뜻이 아니에요. 실제 먹은 음식을 골라 주세요.</p>
                                                </div>
                                            )}
                                            <p id={`food-entry-help-${slot}`} className="mt-2 text-xs leading-relaxed text-[var(--ui-muted)] dark:text-gray-400">
                                                검색에 없어도 이름을 적어 추가할 수 있어요.
                                            </p>
                                            </details>
                                            <div className="flex items-center justify-between gap-2">
                                                <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                                                    먹은 음식만 체크해요
                                                </p>
                                                <span className="uiBadge">
                                                    {recordedCount}개 먹었어요
                                                </span>
                                            </div>
                                            <p className="recordListHint">다르게 먹었다면 ‘변경’을 눌러 주세요.</p>
                                            {items.length === 0 && <div className="uiEmptyState py-7"><Search size={24} className="mx-auto mb-3 text-[var(--ui-accent)]" aria-hidden="true" /><p className="text-sm text-[var(--ui-muted)]">먹은 음식을 검색해서 추가해 주세요.</p></div>}
                                            <div className="mt-3 space-y-2">
                                                {items.map((item) => {
                                                    const isSubstitutePanelOpen =
                                                        openSubstituteTarget?.slot === slot &&
                                                        openSubstituteTarget.itemId === item.id;
                                                    const substituteCandidates = isSubstitutePanelOpen
                                                        ? buildSubstituteCandidates(item.name, slot, manualFoodCandidates, foodPersonalization.avoidedIngredients)
                                                        : null;
                                                    const displayFoodName = stripPortionLabel(item.name);

                                                    return (
                                                        <div key={item.id} className="foodRecordItem">
                                                            <div className="foodRecordRow" data-eaten={item.eaten}>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => toggleMealItem(slot, item.id)}
                                                                    aria-pressed={item.eaten}
                                                                    aria-label={`${displayFoodName} 먹었어요${item.notEaten ? ' (현재 안 먹음으로 기록됨)' : ''}`}
                                                                    className="foodRecordCheck"
                                                                >
                                                                    <span className="foodCheckBox" aria-hidden="true">{item.eaten && <Check size={17} strokeWidth={2.5} />}</span>
                                                                    <span className="foodRecordName">{displayFoodName}{item.notEaten && <small>안 먹음</small>}</span>
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    id={`food-change-trigger-${slot}-${item.id}`}
                                                                    onClick={() => toggleMealSubstitutePanel(slot, item.id)}
                                                                    aria-expanded={isSubstitutePanelOpen}
                                                                    aria-controls={`food-change-${slot}-${item.id}`}
                                                                    aria-label={`${displayFoodName} 변경`}
                                                                    className="foodChangeButton"
                                                                >
                                                                    {isSubstitutePanelOpen ? '닫기' : '변경'}
                                                                </button>
                                                            </div>
                                                            {isSubstitutePanelOpen && (
                                                                <div id={`food-change-${slot}-${item.id}`} className="foodChangePanel">
                                                                    <p className="font-semibold text-sm">대신 먹은 음식</p>
                                                                    <p className="mt-1 text-xs text-[var(--ui-muted)]">실제로 먹은 메뉴를 골라 주세요. 영양과 양은 다를 수 있어요.</p>
                                                                    {substituteCandidates && substituteCandidates.options.length > 0 ? (
                                                                        <div className="foodChangeOptions">
                                                                            {substituteCandidates.options.map((candidate) => (
                                                                                <button
                                                                                    key={`${item.id}-${candidate}`}
                                                                                    type="button"
                                                                                    onClick={() => applyMealSubstitute(slot, item.id, item.name, candidate)}
                                                                                    className="uiButton uiButton--secondary uiButton--small"
                                                                                >{candidate}</button>
                                                                            ))}
                                                                        </div>
                                                                    ) : <p className="mt-2 text-sm text-[var(--ui-muted)]">위 검색창에서 먹은 음식을 추가해 주세요.</p>}
                                                                    <button type="button" className="foodSkipButton" aria-pressed={Boolean(item.notEaten)} onClick={() => { markMealAsNotEaten(slot, item.id); closeMealSubstitutePanel(slot, item.id); }}>
                                                                        {item.notEaten ? '안 먹음 표시 취소' : '이 음식은 안 먹었어요'}
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                            {items.length > 0 && <details className="recordBatchActions">
                                                <summary>한 번에 체크하기</summary>
                                                <div className="flex flex-wrap gap-2 pb-2">
                                                    <button type="button" className="uiButton uiButton--secondary uiButton--small" onClick={() => setMealSlotStatus(slot, 'eaten')}>모두 먹었어요</button>
                                                    <button type="button" className="uiButton uiButton--ghost uiButton--small" onClick={() => setMealSlotStatus(slot, 'not_eaten')}>모두 안 먹었어요</button>
                                                    <button type="button" className="uiButton uiButton--ghost uiButton--small" onClick={() => setMealSlotStatus(slot, 'reset')}>체크 해제</button>
                                                </div>
                                            </details>}

                                        </article>
                                    );
                                })}
                            </div>

                            <div className="recordSaveBar">
                            {error && <p role="alert" className="mb-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p>}
                            <button
                                type="submit"
                                disabled={saving}
                                className="uiButton uiButton--primary w-full"
                            >
                                {saving ? '저장 중…' : '기록 저장'}
                            </button>
                            </div>
                        </form>

                    </section>

                    <details ref={medicationListRef} data-date={selectedDate} className="uiCard px-5 pb-4">
                        <summary className="cursor-pointer py-4 text-sm font-semibold">복용 약 체크</summary>
                        {sortedMedicationSchedules.length === 0 ? (
                            <Link href="/medicine" className="uiButton uiButton--secondary mt-2 w-full">드시는 약 넣기</Link>
                        ) : selectedDateMedications.length === 0 ? (
                            <p className="mt-2 text-base text-[var(--ui-muted)]">이날은 드실 약이 없어요.</p>
                        ) : (
                            <MedicationChecklist
                                medications={selectedDateMedications}
                                onTakenChange={(id, taken) => { void changeMedicationTakenForDate(selectedDate, id, taken); }}
                                notice={medicationFeedback[selectedDate]?.notice}
                                error={medicationErrorForDate(selectedDate)}
                            />
                        )}
                    </details>
                </>
            )}

            <details className="recommendationDisclosure">
                <summary className="cursor-pointer py-4 text-sm font-semibold">식사 도움말</summary>
            <details className="rounded-xl border border-gray-200 bg-white px-5 pb-4 dark:border-gray-800 dark:bg-gray-900">
                <summary className="cursor-pointer py-4 text-base font-semibold text-gray-900 dark:text-gray-100">치료 중 음식 선택 도움말</summary>
                <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="infoTileMono infoTileMono--good">
                        <p className="infoTileMono__title text-sm">
                            <span className="infoTileMono__badge" aria-hidden="true"></span>
                            도움되는 음식
                        </p>
                        <ul className="infoTileMono__list">
                            {foodGuides.help.map((item) => (
                                <li key={item} className="infoTileMono__item">{item}</li>
                            ))}
                        </ul>
                    </div>
                    <div className="infoTileMono infoTileMono--caution">
                        <p className="infoTileMono__title text-sm">
                            <span className="infoTileMono__badge" aria-hidden="true"></span>
                            주의 음식
                        </p>
                        <ul className="infoTileMono__list">
                            {foodGuides.caution.map((item) => (
                                <li key={item} className="infoTileMono__item">{item}</li>
                            ))}
                        </ul>
                    </div>
                </div>
            </details>

            <details className="rounded-xl border border-gray-200 bg-white px-5 pb-4 text-sm text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200">
                <summary className="cursor-pointer py-4 text-base font-semibold">내 정보가 어떻게 반영됐나요?</summary>
                <div className="mt-2 space-y-1">
                    {personalizationSummary.map((item) => (
                        <p key={item}>- {item}</p>
                    ))}
                </div>
            </details>

            </details>
            {!openRecordView && (
                <details className="recommendationDisclosure">
                    <summary>건강 소식</summary>
                    <HealthNewsFeed />
                </details>
            )}
            <p className="dietDisclaimer">{DISCLAIMER_TEXT}</p>
        </main>
    );
}
