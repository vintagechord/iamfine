'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import HealthConcerns from '@/components/HealthConcerns';
import LoadFailed from '@/components/LoadFailed';
import { patchAccountMetadata, readAccount, readAccountScope } from '@/lib/accountMetadata';
import {
    matchConditionByName,
    parseAdditionalConditionsFromUnknown,
    searchConditionCatalog,
    type AdditionalCondition,
    type ConditionCatalogItem,
} from '@/lib/additionalConditions';
import { otherConditions, setHealthConcern, type HealthConcernKey } from '@/lib/healthConcerns';
import { isSignedOut } from '@/lib/authErrors';
import { changedFields } from '@/lib/changedFields';
import { ignoreRepeatedTap } from '@/lib/repeatedTap';
import { findLoginProblem, hasSupabaseEnv, supabase } from '@/lib/supabaseClient';
import { changeActiveStage, settleActiveStage } from '@/lib/treatmentStages';
import {
    AVOIDED_INGREDIENT_OPTIONS,
    EATING_SYMPTOM_OPTIONS,
    PERSONALIZATION_GUIDANCE_URL,
    describeFoodPersonalization,
    foodChoices,
    parseFoodPersonalization,
    readFoodPersonalization,
    withFoodChoices,
    type FoodPersonalization,
} from '@/lib/personalization';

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

type StageType =
    | 'diagnosis'
    | 'chemo'
    | 'chemo_2nd'
    | 'radiation'
    | 'targeted'
    | 'immunotherapy'
    | 'hormone_therapy'
    | 'surgery'
    | 'medication'
    | 'other';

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

type ProfileTab = 'concerns' | 'food' | 'health' | 'treatment';

type Feedback = {
    type: 'success' | 'error';
    text: string;
} | null;

type DiseaseSearchApiResponse = {
    items?: ConditionCatalogItem[];
};

const TREATMENT_META_PREFIX = 'treatment-meta-v1';
const EMPTY_STAGE_LABEL = '미입력';
const PROFILE_COLUMNS = 'user_id, nickname, birth_year, sex, height_cm, weight_kg, ethnicity';
/** What the form shows for someone who has no profile yet. */
const EMPTY_PROFILE: ProfileRow = { user_id: '', nickname: '', birth_year: null, sex: 'unknown', height_cm: null, weight_kg: null, ethnicity: null };
const PROFILE_TABS: Array<{ key: ProfileTab; label: string }> = [
    { key: 'concerns', label: '건강 상태' },
    { key: 'food', label: '식사 맞춤' },
    { key: 'health', label: '기본 정보' },
    { key: 'treatment', label: '치료 정보' },
];
const STAGE_TYPE_OPTIONS: StageType[] = [
    'diagnosis',
    'chemo',
    'chemo_2nd',
    'radiation',
    'targeted',
    'immunotherapy',
    'hormone_therapy',
    'surgery',
    'medication',
    'other',
];
const STAGE_TYPE_LABELS: Record<StageType, string> = {
    diagnosis: '진단',
    chemo: '항암치료',
    chemo_2nd: '항암치료(2차)',
    radiation: '방사선치료',
    targeted: '표적치료',
    immunotherapy: '면역치료',
    hormone_therapy: '호르몬치료',
    surgery: '수술',
    medication: '약물치료',
    other: '기타',
};
const STAGE_STATUS_OPTIONS: StageStatus[] = ['planned', 'active', 'completed'];
const STAGE_STATUS_LABELS: Record<StageStatus, string> = {
    planned: '예정',
    active: '진행중',
    completed: '완료',
};
const BACKGROUND_COUNTRY_OPTIONS = [
    '한국',
    '미국',
    '일본',
    '중국',
    '대만',
    '홍콩',
    '싱가포르',
    '태국',
    '베트남',
    '필리핀',
    '인도',
    '인도네시아',
    '말레이시아',
    '호주',
    '캐나다',
    '영국',
    '프랑스',
    '독일',
    '스페인',
    '브라질',
] as const;

function normalizeNickname(input: string) {
    const trimmed = input.trim();
    return trimmed.replace(/[^a-zA-Z0-9_가-힣]/g, '');
}

function normalizeConditionSearchText(value: string) {
    return value.toLowerCase().replace(/\s+/g, '').trim();
}

function isConditionCatalogItem(item: unknown): item is ConditionCatalogItem {
    if (!item || typeof item !== 'object') {
        return false;
    }

    const candidate = item as Partial<ConditionCatalogItem>;
    return (
        typeof candidate.name === 'string' &&
        typeof candidate.code === 'string' &&
        typeof candidate.category === 'string' &&
        Array.isArray(candidate.aliases)
    );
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
            cancerType: parsed.cancerType,
            cancerStage: typeof parsed.cancerStage === 'string' ? parsed.cancerStage : '',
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

function readIamfineMetadata(raw: unknown) {
    const scoped = readAccountScope(raw);
    return {
        treatmentMeta: parseTreatmentMetaFromUnknown(scoped.treatmentMeta),
        additionalConditions: parseAdditionalConditionsFromUnknown(scoped.additionalConditions),
    };
}

function toStageText(cancerStage = '') {
    return cancerStage === EMPTY_STAGE_LABEL ? '' : cancerStage;
}

function toFriendlyError(code?: string, message?: string) {
    if (code === '23505' || message?.includes('duplicate key')) {
        return '이미 사용 중인 닉네임이에요.';
    }
    if (
        code === '42501' ||
        message?.includes('row-level security') ||
        message?.includes('permission denied')
    ) {
        return '권한이 없어요. 다시 로그인해 주세요.';
    }
    return '요청 처리 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.';
}

export default function ProfilePage() {
    const [loading, setLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [userId, setUserId] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<ProfileTab>(() =>
        typeof window !== 'undefined' && window.location.hash === '#food-personalization' ? 'food' : 'concerns'
    );

    const [foodPersonalization, setFoodPersonalization] = useState<FoodPersonalization>(() => parseFoodPersonalization(null));
    const [savedFoodPersonalization, setSavedFoodPersonalization] = useState<FoodPersonalization>(() => parseFoodPersonalization(null));
    const [savingFoodPersonalization, setSavingFoodPersonalization] = useState(false);

    const [profile, setProfile] = useState<ProfileRow | null>(null);
    const [nickname, setNickname] = useState('');
    const [birthYear, setBirthYear] = useState('');
    const [sex, setSex] = useState<ProfileRow['sex']>('unknown');
    const [heightCm, setHeightCm] = useState('');
    const [weightKg, setWeightKg] = useState('');
    const [ethnicity, setEthnicity] = useState('');
    const [cancerType, setCancerType] = useState('');
    const [cancerStage, setCancerStage] = useState('');
    const [treatmentStages, setTreatmentStages] = useState<TreatmentStageRow[]>([]);
    const [addStageType, setAddStageType] = useState<StageType>('diagnosis');
    const [addStageLabel, setAddStageLabel] = useState('');
    // null follows the next free order until the person types their own.
    const [addStageOrder, setAddStageOrder] = useState<string | null>(null);
    const [addStageStatus, setAddStageStatus] = useState<StageStatus>('planned');
    const [additionalConditions, setAdditionalConditions] = useState<AdditionalCondition[]>([]);
    const [additionalConditionDraft, setAdditionalConditionDraft] = useState('');
    const [remoteConditionSuggestions, setRemoteConditionSuggestions] = useState<ConditionCatalogItem[]>([]);
    const [loadingConditionSuggestions, setLoadingConditionSuggestions] = useState(false);
    const [conditionSearchFailed, setConditionSearchFailed] = useState(false);
    const [isConditionComposing, setIsConditionComposing] = useState(false);
    const [feedback, setFeedback] = useState<Feedback>(null);

    const [checking, setChecking] = useState(false);
    const [saving, setSaving] = useState(false);
    const [savingTreatmentInfo, setSavingTreatmentInfo] = useState(false);
    const [savingConditionCount, setSavingConditionCount] = useState(0);
    const [conditionsSaved, setConditionsSaved] = useState(false);
    const confirmedConditionsRef = useRef<AdditionalCondition[]>([]);
    const removedConditionsRef = useRef<AdditionalCondition[]>([]);
    const [savedTreatment, setSavedTreatment] = useState<TreatmentMeta | null>(null);
    /** Fields that were sent without a confirmed answer. */
    const sentHealthRef = useRef(new Set<string>());
    const sentTreatmentRef = useRef(new Set<string>());
    const sentFoodRef = useRef(new Set<string>());
    const stageAddedAtRef = useRef(0);
    const feedbackRef = useRef<HTMLElement>(null);

    // The buttons are far below this message, where a failure would go unnoticed.
    useEffect(() => {
        if (feedback?.type === 'error') feedbackRef.current?.scrollIntoView({ block: 'center' });
    }, [feedback]);
    const pendingConditionSavesRef = useRef(0);
    const [addingTreatmentStage, setAddingTreatmentStage] = useState(false);
    const [deletingTreatmentStageId, setDeletingTreatmentStageId] = useState<string | null>(null);
    const [isAvailable, setIsAvailable] = useState<boolean | null>(null);

    const normalized = useMemo(() => normalizeNickname(nickname), [nickname]);
    const hasCustomEthnicityValue = useMemo(
        () => Boolean(ethnicity.trim()) && !BACKGROUND_COUNTRY_OPTIONS.includes(ethnicity.trim() as (typeof BACKGROUND_COUNTRY_OPTIONS)[number]),
        [ethnicity]
    );
    const nextTreatmentStageOrder = useMemo(
        () =>
            Math.max(
                0,
                ...treatmentStages.map((stage) =>
                    Number.isInteger(stage.stage_order) ? stage.stage_order : Number(stage.stage_order) || 0
                )
            ) + 1,
        [treatmentStages]
    );
    const treatmentStagesForDisplay = useMemo(() => {
        const statusPriority: Record<StageStatus, number> = {
            active: 0,
            planned: 1,
            completed: 2,
        };

        return [...treatmentStages].sort((a, b) => {
            const statusDiff = statusPriority[a.status] - statusPriority[b.status];
            if (statusDiff !== 0) {
                return statusDiff;
            }

            const orderDiff = Number(a.stage_order) - Number(b.stage_order);
            if (orderDiff !== 0) {
                return orderDiff;
            }

            return a.created_at.localeCompare(b.created_at);
        });
    }, [treatmentStages]);
    const localConditionSuggestions = useMemo(
        () => searchConditionCatalog(additionalConditionDraft.trim(), 8),
        [additionalConditionDraft]
    );
    const conditionSuggestions = useMemo(() => {
        // Plain everyday names first: the official list has many longer names around the same word.
        const merged = [...localConditionSuggestions, ...remoteConditionSuggestions];
        const deduped: ConditionCatalogItem[] = [];
        const used = new Set<string>();

        merged.forEach((item) => {
            const key = `${item.code}::${item.name}`;
            if (used.has(key)) {
                return;
            }
            used.add(key);
            deduped.push(item);
        });

        return deduped.slice(0, 24);
    }, [remoteConditionSuggestions, localConditionSuggestions]);
    const conditionSearchNote = loadingConditionSuggestions
        ? '찾고 있어요…'
        : conditionSearchFailed
            ? '지금은 병 이름을 더 찾지 못해요. 잠시 뒤 다시 적어 주세요.'
            : conditionSuggestions.length === 0 ? '찾는 병이 없어요. 다른 이름으로 적어 보세요.' : '';

    useEffect(() => {
        const query = additionalConditionDraft.trim();
        setConditionSearchFailed(false);
        if (!query) {
            setRemoteConditionSuggestions([]);
            setLoadingConditionSuggestions(false);
            return;
        }

        const controller = new AbortController();
        setLoadingConditionSuggestions(true);
        const timer = window.setTimeout(async () => {
            try {
                const response = await fetch(`/api/diseases/search?q=${encodeURIComponent(query)}`, {
                    signal: controller.signal,
                });
                if (!response.ok) {
                    setRemoteConditionSuggestions([]);
                    setConditionSearchFailed(true);
                    return;
                }

                const payload = (await response.json()) as DiseaseSearchApiResponse;
                const items = Array.isArray(payload.items)
                    ? payload.items.filter((item): item is ConditionCatalogItem => isConditionCatalogItem(item))
                    : [];
                setRemoteConditionSuggestions(items);
            } catch (error) {
                if (controller.signal.aborted) {
                    return;
                }
                console.error('질병 검색 API 호출 실패', error);
                setRemoteConditionSuggestions([]);
                setConditionSearchFailed(true);
            } finally {
                if (!controller.signal.aborted) {
                    setLoadingConditionSuggestions(false);
                }
            }
        }, 180);

        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [additionalConditionDraft]);

    const loadTreatmentStages = useCallback(async (uid: string) => {
        if (!supabase) return null;

        await settleActiveStage(supabase, uid);
        const { data, error: stageError } = await supabase
            .from('treatment_stages')
            .select(
                'id, user_id, stage_type, stage_label, stage_order, status, started_at, ended_at, notes, created_at, updated_at'
            )
            .eq('user_id', uid)
            .order('stage_order', { ascending: true })
            .order('created_at', { ascending: true });

        if (stageError) {
            setFeedback({
                type: 'error',
                text: '치료 단계 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.',
            });
            return null;
        }

        const rows = (data as TreatmentStageRow[] | null) ?? [];
        setTreatmentStages(rows);
        return rows;
    }, []);

    useEffect(() => {
        const run = async () => {
            setLoading(true);
            setFeedback(null);

            if (!hasSupabaseEnv || !supabase) {
                setUserId(null);
                setProfile(null);
                setLoading(false);
                return;
            }

            try {
                const { user: authUser, error: authError, metadataSource } = await readAccount();
                if (authError || !authUser) {
                    setUserId(null);
                    setProfile(null);
                    setLoadFailed(!isSignedOut(authError));
                    return;
                }

                const uid = authUser.id;
                setUserId(uid);

                const { data: prof, error: profError } = await supabase
                    .from('profiles')
                    .select(PROFILE_COLUMNS)
                    .eq('user_id', uid)
                    .maybeSingle();
                const stagesLoaded = await loadTreatmentStages(uid);
                // Saving a form that opened empty or old would erase what is stored, so do not show it.
                if (metadataSource !== 'server' || profError || !stagesLoaded) {
                    setLoadFailed(true);
                    return;
                }

                const metadata = readIamfineMetadata(authUser.user_metadata);
                const foodSettings = readFoodPersonalization(authUser.user_metadata);
                setFoodPersonalization(foodSettings);
                setSavedFoodPersonalization(foodSettings);
                const localTreatmentMeta = parseTreatmentMeta(localStorage.getItem(getTreatmentMetaKey(uid)));
                const treatmentMeta = metadata.treatmentMeta ?? localTreatmentMeta;
                setSavedTreatment(treatmentMeta);
                setCancerType(treatmentMeta?.cancerType ?? '');
                setCancerStage(toStageText(treatmentMeta?.cancerStage));
                setAdditionalConditions(metadata.additionalConditions);
                confirmedConditionsRef.current = metadata.additionalConditions;
                if (!metadata.treatmentMeta && localTreatmentMeta) {
                    void patchAccountMetadata(uid, (scoped) => scoped.treatmentMeta ? {} : { treatmentMeta: localTreatmentMeta });
                }
                if (!localTreatmentMeta && metadata.treatmentMeta) {
                    localStorage.setItem(getTreatmentMetaKey(uid), JSON.stringify(metadata.treatmentMeta));
                }

                const nextProfile = (prof as ProfileRow | null) ?? null;
                setProfile(nextProfile);
                setNickname(nextProfile?.nickname ?? '');
                setBirthYear(nextProfile?.birth_year ? String(nextProfile.birth_year) : '');
                setSex(nextProfile?.sex ?? 'unknown');
                setHeightCm(nextProfile?.height_cm ? String(nextProfile.height_cm) : '');
                setWeightKg(nextProfile?.weight_kg ? String(nextProfile.weight_kg) : '');
                setEthnicity(nextProfile?.ethnicity ?? '');
            } catch (loadError) {
                console.error('내 정보 불러오기 실패', loadError);
                setLoadFailed(true);
            } finally {
                setLoading(false);
            }
        };

        void run();
    }, [loadTreatmentStages]);

    const isLoginMissing = async () => {
        const problem = await findLoginProblem();
        if (problem) setFeedback({ type: 'error', text: problem });
        return problem !== null;
    };

    /** An update that matches no row ends without an error, so a missing profile is created instead. */
    const saveProfile = async (payload: Partial<Omit<ProfileRow, 'user_id'>>) => {
        if (!supabase || !userId) return { saved: null, error: { code: undefined, message: undefined } };
        const rows = supabase.from('profiles');
        const update = async () => Object.keys(payload).length > 0
            ? await rows.update(payload).eq('user_id', userId).select(PROFILE_COLUMNS)
            : await rows.select(PROFILE_COLUMNS).eq('user_id', userId);
        const isDone = ({ data, error }: Awaited<ReturnType<typeof update>>) => error !== null || data.length > 0;
        let result = await update();
        if (!isDone(result)) result = await rows.insert({ user_id: userId, sex: 'unknown', ...payload }).select(PROFILE_COLUMNS);
        if (result.error?.code === '23505') {
            // Not only a taken name is refused: a browser sends a request again when its connection drops, and then the profile is there.
            const again = await update();
            if (isDone(again)) result = again;
        }
        return { saved: result.error ? null : (result.data as ProfileRow[])[0] ?? null, error: result.error };
    };

    const validateNickname = () => {
        if (!nickname.trim() || normalized.length < 2) {
            setFeedback({ type: 'error', text: '닉네임을 입력해 주세요.' });
            return false;
        }

        if (normalized.length > 20) {
            setFeedback({ type: 'error', text: '닉네임은 20자 이하로 입력해 주세요.' });
            return false;
        }

        return true;
    };

    const checkAvailability = async () => {
        setFeedback(null);
        setIsAvailable(null);

        if (!hasSupabaseEnv || !supabase) {
            setFeedback({ type: 'error', text: '서비스 연결을 확인하고 있어요. 잠시 후 다시 이용해 주세요.' });
            return;
        }

        if (!userId) {
            setFeedback({ type: 'error', text: '로그인이 필요해요.' });
            return;
        }

        if (!validateNickname()) {
            return;
        }

        if (normalized !== nickname.trim()) {
            setNickname(normalized);
            setFeedback({
                type: 'error',
                text: '한글, 영문, 숫자, 밑줄(_)만 사용할 수 있어요. 입력값을 자동으로 정리했어요.',
            });
            return;
        }

        if (profile && normalized === profile.nickname) {
            setIsAvailable(true);
            setFeedback({ type: 'success', text: '현재 사용 중인 닉네임이에요.' });
            return;
        }

        setChecking(true);

        const { data, error } = await supabase
            .from('profiles')
            .select('user_id')
            .eq('nickname', normalized)
            .neq('user_id', userId)
            .limit(1);

        setChecking(false);

        if (error) {
            setFeedback({ type: 'error', text: toFriendlyError(error.code, error.message) });
            return;
        }

        const taken = (data ?? []).length > 0;
        setIsAvailable(!taken);
        setFeedback({
            type: taken ? 'error' : 'success',
            text: taken ? '이미 사용 중인 닉네임이에요.' : '사용할 수 있는 닉네임이에요.',
        });
    };

    const saveNickname = async () => {
        setFeedback(null);

        if (!hasSupabaseEnv || !supabase) {
            setFeedback({ type: 'error', text: '서비스 연결을 확인하고 있어요. 잠시 후 다시 이용해 주세요.' });
            return;
        }

        if (!userId) {
            setFeedback({ type: 'error', text: '로그인이 필요해요.' });
            return;
        }

        if (!validateNickname()) {
            return;
        }

        if (normalized !== nickname.trim()) {
            setNickname(normalized);
            setFeedback({
                type: 'error',
                text: '한글, 영문, 숫자, 밑줄(_)만 사용할 수 있어요. 입력값을 자동으로 정리했어요.',
            });
            return;
        }

        setSaving(true);
        if (await isLoginMissing()) return setSaving(false);

        const { data: exists, error: existsError } = await supabase
            .from('profiles')
            .select('user_id')
            .eq('nickname', normalized)
            .neq('user_id', userId)
            .limit(1);

        if (existsError) {
            setSaving(false);
            setFeedback({
                type: 'error',
                text: toFriendlyError(existsError.code, existsError.message),
            });
            return;
        }

        const takenByOther = (exists ?? []).length > 0;
        if (takenByOther) {
            setSaving(false);
            setIsAvailable(false);
            setFeedback({ type: 'error', text: '이미 사용 중인 닉네임이에요.' });
            return;
        }

        const { error: updateError } = await saveProfile({ nickname: normalized });

        setSaving(false);

        if (updateError) {
            setFeedback({ type: 'error', text: toFriendlyError(updateError.code, updateError.message) });
            return;
        }

        // The other fields still show what this form was opened with, so only the name moves on.
        setProfile((current) => ({ ...current ?? EMPTY_PROFILE, nickname: normalized }));
        setIsAvailable(true);
        setFeedback({ type: 'success', text: '저장했어요.' });
    };

    const saveHealthInfo = async () => {
        setFeedback(null);

        if (!hasSupabaseEnv || !supabase) {
            setFeedback({ type: 'error', text: '서비스 연결을 확인하고 있어요. 잠시 후 다시 이용해 주세요.' });
            return;
        }

        if (!userId) {
            setFeedback({ type: 'error', text: '로그인이 필요해요.' });
            return;
        }

        const parsedBirthYear = birthYear.trim() ? Number(birthYear) : null;
        const parsedHeightCm = heightCm.trim() ? Number(heightCm) : null;
        const parsedWeightKg = weightKg.trim() ? Number(weightKg) : null;

        if (parsedBirthYear !== null && (!Number.isInteger(parsedBirthYear) || parsedBirthYear < 1900 || parsedBirthYear > new Date().getFullYear())) {
            setFeedback({ type: 'error', text: '출생연도는 올바른 숫자로 입력해 주세요.' });
            return;
        }

        if (parsedHeightCm !== null && (!Number.isFinite(parsedHeightCm) || parsedHeightCm <= 0)) {
            setFeedback({ type: 'error', text: '키는 1 이상 숫자로 입력해 주세요.' });
            return;
        }

        if (parsedWeightKg !== null && (!Number.isFinite(parsedWeightKg) || parsedWeightKg <= 0)) {
            setFeedback({ type: 'error', text: '몸무게는 1 이상 숫자로 입력해 주세요.' });
            return;
        }

        setSaving(true);
        if (await isLoginMissing()) return setSaving(false);

        const entered = {
            birth_year: parsedBirthYear,
            sex,
            height_cm: parsedHeightCm,
            weight_kg: parsedWeightKg,
            ethnicity: ethnicity.trim() || null,
        };
        const { saved, error: updateError } = await saveProfile(changedFields(entered, profile ?? EMPTY_PROFILE, sentHealthRef.current));

        setSaving(false);

        if (updateError) {
            setFeedback({ type: 'error', text: toFriendlyError(updateError.code, updateError.message) });
            return;
        }

        sentHealthRef.current.clear();
        if (saved) {
            setProfile(saved);
            // Show what is stored now, except where typing went on while saving.
            const refresh = (submitted: string, value: string | number | null) => (current: string) => current === submitted ? String(value ?? '') : current;
            setBirthYear(refresh(birthYear, saved.birth_year));
            setSex((current) => current === sex ? saved.sex ?? 'unknown' : current);
            setHeightCm(refresh(heightCm, saved.height_cm));
            setWeightKg(refresh(weightKg, saved.weight_kg));
            setEthnicity(refresh(ethnicity, saved.ethnicity));
        }
        setFeedback({ type: 'success', text: '기본 정보를 저장했어요.' });
    };

    const saveTreatmentInfo = async () => {
        setFeedback(null);

        if (!hasSupabaseEnv || !supabase) {
            setFeedback({ type: 'error', text: '서비스 연결을 확인하고 있어요. 잠시 후 다시 이용해 주세요.' });
            return;
        }

        if (!userId) {
            setFeedback({ type: 'error', text: '로그인이 필요해요.' });
            return;
        }

        const nextCancerType = cancerType.trim();
        if (!nextCancerType) {
            setFeedback({ type: 'error', text: '암 종류는 필수 입력이에요.' });
            return;
        }

        const entered = { cancerType: nextCancerType, cancerStage: cancerStage.trim() || EMPTY_STAGE_LABEL };
        const shown = { cancerType: savedTreatment?.cancerType, cancerStage: savedTreatment?.cancerStage || EMPTY_STAGE_LABEL };
        const changed = changedFields(entered, shown, sentTreatmentRef.current);
        setSavingTreatmentInfo(true);

        try {
            const saved = readIamfineMetadata(await patchAccountMetadata(userId, (scoped) => ({
                treatmentMeta: { ...entered, ...parseTreatmentMetaFromUnknown(scoped.treatmentMeta), ...changed, updatedAt: new Date().toISOString() },
            }))).treatmentMeta;
            if (!saved) {
                setFeedback({ type: 'error', text: '치료 정보를 서버에 저장하지 못했어요. 다시 시도해 주세요.' });
                return;
            }

            sentTreatmentRef.current.clear();
            setSavedTreatment(saved);
            localStorage.setItem(getTreatmentMetaKey(userId), JSON.stringify(saved));
            // Text typed while saving stays in its box.
            setCancerType((current) => current === cancerType ? saved.cancerType : current);
            setCancerStage((current) => current === cancerStage ? toStageText(saved.cancerStage) : current);
            setFeedback({ type: 'success', text: '치료 정보를 저장했어요.' });
        } finally {
            setSavingTreatmentInfo(false);
        }
    };

    const addTreatmentStage = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        // The second tap of a double tap finds the form already emptied.
        if (!addStageLabel && Date.now() - stageAddedAtRef.current < 1000) return;
        setFeedback(null);

        if (!hasSupabaseEnv || !supabase) {
            setFeedback({ type: 'error', text: '서비스 연결을 확인하고 있어요. 잠시 후 다시 이용해 주세요.' });
            return;
        }

        if (!userId) {
            setFeedback({ type: 'error', text: '로그인이 필요해요.' });
            return;
        }

        if (!addStageLabel.trim()) {
            setFeedback({ type: 'error', text: '단계 이름을 입력해 주세요.' });
            return;
        }

        const parsedOrder = Number(addStageOrder?.trim() || nextTreatmentStageOrder);
        if (!Number.isInteger(parsedOrder) || parsedOrder < 1) {
            setFeedback({ type: 'error', text: '순서는 1 이상의 숫자로 입력해 주세요.' });
            return;
        }

        if (treatmentStages.some((stage) => Number(stage.stage_order) === parsedOrder)) {
            setFeedback({ type: 'error', text: `이미 같은 순서가 있어요. 추천 순서: ${nextTreatmentStageOrder}` });
            return;
        }

        setAddingTreatmentStage(true);
        if (await isLoginMissing()) return setAddingTreatmentStage(false);

        const client = supabase;
        const insertStage = () => client.from('treatment_stages').insert({
            user_id: userId,
            stage_type: addStageType,
            stage_label: addStageLabel.trim(),
            stage_order: parsedOrder,
            status: addStageStatus,
        });
        const { error: insertError } = addStageStatus === 'active'
            ? await changeActiveStage(client, userId, insertStage)
            : await insertStage();

        // When only the answer got lost, the list already holds this stage and it must not be added again.
        const listed = await loadTreatmentStages(userId);
        const isAdded = !insertError || listed?.some((stage) =>
            Number(stage.stage_order) === parsedOrder && stage.stage_type === addStageType && stage.stage_label === addStageLabel.trim() && stage.status === addStageStatus);

        if (insertError && !isAdded) {
            const isOrderTaken = insertError.code === '23505' || insertError.message?.includes('treatment_stages_user_order_uniq');
            setFeedback({
                type: 'error',
                text: !isOrderTaken ? toFriendlyError(insertError.code, insertError.message)
                    : listed ? '단계 목록이 바뀌어 새로 불러왔어요. 확인하고 다시 눌러 주세요.' : '이미 같은 순서의 단계가 있어요. 다른 숫자를 입력해 주세요.',
            });
            setAddingTreatmentStage(false);
            return;
        }

        stageAddedAtRef.current = Date.now();
        setAddStageLabel('');
        setAddStageOrder(null);
        setAddStageStatus('planned');
        setFeedback(listed
            ? { type: 'success', text: '치료 단계를 추가했어요.' }
            : { type: 'error', text: '치료 단계는 추가했지만 목록을 새로 불러오지 못했어요. 잠시 후 이 화면을 다시 열어 주세요.' });
        setAddingTreatmentStage(false);
    };

    const deleteTreatmentStage = async (stageId: string) => {
        setFeedback(null);

        if (!hasSupabaseEnv || !supabase) {
            setFeedback({ type: 'error', text: '서비스 연결을 확인하고 있어요. 잠시 후 다시 이용해 주세요.' });
            return;
        }

        if (!userId) {
            setFeedback({ type: 'error', text: '로그인이 필요해요.' });
            return;
        }

        setDeletingTreatmentStageId(stageId);
        if (await isLoginMissing()) return setDeletingTreatmentStageId(null);

        const { error: deleteError } = await supabase
            .from('treatment_stages')
            .delete()
            .eq('id', stageId)
            .eq('user_id', userId);

        if (deleteError) {
            setFeedback({ type: 'error', text: toFriendlyError(deleteError.code, deleteError.message) });
            setDeletingTreatmentStageId(null);
            return;
        }

        // It is gone even when the list cannot be read again.
        setTreatmentStages((current) => current.filter((stage) => stage.id !== stageId));
        ignoreRepeatedTap();
        await loadTreatmentStages(userId);
        setFeedback({ type: 'success', text: '치료 단계를 삭제했어요.' });
        setDeletingTreatmentStageId(null);
    };

    /** Show the tap at once, save in order, and fall back to the last saved list on failure. */
    const changeConditions = async (update: (current: AdditionalCondition[]) => AdditionalCondition[]) => {
        if (!userId) return;
        setFeedback(null);
        setConditionsSaved(false);
        setAdditionalConditions(update);
        pendingConditionSavesRef.current += 1;
        setSavingConditionCount(pendingConditionSavesRef.current);
        const metadata = await patchAccountMetadata(userId, (scoped) => ({
            additionalConditions: update(parseAdditionalConditionsFromUnknown(scoped.additionalConditions)),
        }));
        pendingConditionSavesRef.current -= 1;
        setSavingConditionCount(pendingConditionSavesRef.current);
        if (metadata) {
            confirmedConditionsRef.current = readIamfineMetadata(metadata).additionalConditions;
        } else {
            setFeedback({ type: 'error', text: '저장하지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.' });
        }
        if (pendingConditionSavesRef.current === 0) {
            setAdditionalConditions(confirmedConditionsRef.current);
            setConditionsSaved(Boolean(metadata));
        }
    };

    const toggleHealthConcern = (key: HealthConcernKey, selected: boolean) => {
        const removedBefore = removedConditionsRef.current;
        if (!selected) {
            removedConditionsRef.current = [...additionalConditions, ...removedBefore.filter((old) => !additionalConditions.some((item) => item.id === old.id))];
        }
        void changeConditions((current) => setHealthConcern(current, key, selected, undefined, removedBefore));
    };

    const addAdditionalConditionByCatalog = (item: ConditionCatalogItem) => {
        setFeedback(null);
        const duplicated = additionalConditions.some((condition) => condition.code === item.code);
        if (duplicated) {
            setFeedback({ type: 'error', text: '이미 넣은 병이에요.' });
            return;
        }

        const nextCondition: AdditionalCondition = {
            id: `condition-${item.code}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: item.name,
            code: item.code,
            category: item.category,
            addedAt: new Date().toISOString(),
        };

        void changeConditions((current) => current.some((condition) => condition.code === item.code) ? current : [...current, nextCondition]);
        setAdditionalConditionDraft('');
    };

    const addAdditionalConditionFromDraft = () => {
        setFeedback(null);
        const input = additionalConditionDraft.trim();
        if (!input) {
            setFeedback({ type: 'error', text: '병 이름을 적어 주세요.' });
            return;
        }

        const normalizedInput = normalizeConditionSearchText(input);
        const matchedFromSuggestions = conditionSuggestions.find((item) => {
            if (normalizeConditionSearchText(item.name) === normalizedInput) {
                return true;
            }
            if (normalizeConditionSearchText(item.code) === normalizedInput) {
                return true;
            }
            return item.aliases.some((alias) => normalizeConditionSearchText(alias) === normalizedInput);
        });
        const matched = matchedFromSuggestions ?? matchConditionByName(input);
        if (!matched) {
            setFeedback({
                type: 'error',
                text: loadingConditionSuggestions || conditionSuggestions.length > 0
                    ? '똑같은 이름을 찾지 못했어요. 아래에서 골라 주세요.'
                    : conditionSearchNote,
            });
            return;
        }

        addAdditionalConditionByCatalog(matched);
    };

    const removeCondition = (targetId: string) => {
        void changeConditions((current) => current.filter((item) => item.id !== targetId));
    };

    const saveFoodPersonalization = async () => {
        if (!supabase || !userId || savingFoodPersonalization) return;
        setSavingFoodPersonalization(true);
        setFeedback(null);
        try {
            const changed = changedFields(foodChoices(foodPersonalization), foodChoices(savedFoodPersonalization), sentFoodRef.current);
            const metadata = await patchAccountMetadata(userId, (scoped) => ({
                foodPersonalization: { ...withFoodChoices(parseFoodPersonalization(scoped.foodPersonalization), changed), updatedAt: new Date().toISOString() },
            }));
            if (!metadata) {
                // It may have arrived all the same, so keep the button usable even when the old choices are put back.
                setSavedFoodPersonalization((current) => ({ ...current, updatedAt: '' }));
                setFeedback({ type: 'error', text: '식사 맞춤을 저장하지 못했어요. 다시 시도해 주세요.' });
                return;
            }
            sentFoodRef.current.clear();
            setFoodPersonalization(readFoodPersonalization(metadata));
            setSavedFoodPersonalization(readFoodPersonalization(metadata));
            setFeedback({ type: 'success', text: '저장했어요. 식단에서 맞춤 추천을 확인해 보세요.' });
        } finally {
            setSavingFoodPersonalization(false);
        }
    };
    const foodPersonalizationChanged = JSON.stringify(foodPersonalization) !== JSON.stringify(savedFoodPersonalization);
    const foodPersonalizationSummary = describeFoodPersonalization(foodPersonalization);

    const isAnyProfileActionBusy =
        savingFoodPersonalization ||
        checking ||
        saving ||
        savingTreatmentInfo ||
        savingConditionCount > 0 ||
        addingTreatmentStage ||
        deletingTreatmentStageId !== null;

    if (loading) {
        return (
            <main className="profilePage mx-auto w-full max-w-3xl space-y-6">
                <section className="uiCard profileSection">
                    <h1 className="text-2xl font-bold text-[var(--ui-ink)]">내 정보</h1>
                    <p className="mt-2 text-sm text-[var(--ui-muted)]">불러오는 중이에요…</p>
                </section>
            </main>
        );
    }

    if (!hasSupabaseEnv || !supabase) {
        return (
            <main className="profilePage mx-auto w-full max-w-3xl space-y-6">
                <section className="uiCard profileSection">
                    <h1 className="text-2xl font-bold text-[var(--ui-ink)]">내 정보</h1>
                    <p className="mt-2 text-sm text-[var(--ui-muted)]">
                        서비스 연결을 확인하고 있어요. 잠시 후 다시 이용해 주세요.
                    </p>
                </section>
            </main>
        );
    }

    if (loadFailed) {
        return <LoadFailed title="내 정보를 불러오지 못했어요" />;
    }

    if (!userId) {
        return (
            <main className="profilePage mx-auto w-full max-w-3xl space-y-6">
                <section className="uiCard profileSection">
                    <h1 className="text-2xl font-bold text-[var(--ui-ink)]">내 정보</h1>
                    <p className="mt-2 text-sm text-[var(--ui-muted)]">로그인이 필요해요.</p>
                    <p className="mt-2 text-sm text-[var(--ui-muted)]">
                        <Link href="/auth" className="uiButton uiButton--primary mt-3">
                            로그인하기
                        </Link>
                    </p>
                </section>
            </main>
        );
    }

    return (
        <main className="profilePage mx-auto w-full max-w-3xl space-y-6">
            <header className="uiPageHeader">
                <h1>내 정보</h1>
                <p>누른 내용에 맞춰 식단이 바뀌어요.</p>
            </header>

            {feedback && (
                <section
                    ref={feedbackRef}
                    role={feedback.type === 'error' ? 'alert' : 'status'}
                    className={
                        feedback.type === 'error'
                            ? 'rounded-xl border border-red-200 bg-red-50 p-4 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200'
                            : 'rounded-xl border border-[var(--ui-border)] bg-[var(--ui-accent-soft)] p-5 text-[var(--ui-ink)]'
                    }
                >
                    <p className="text-sm font-medium">{feedback.text}</p>
                </section>
            )}

            <nav aria-label="내 정보 항목" className="uiSegmented profileTabs grid grid-cols-2 gap-2 sm:grid-cols-4">
                {PROFILE_TABS.map((tab) => {
                    const selected = activeTab === tab.key;
                    return (
                        <button
                            key={tab.key}
                            type="button"
                            onClick={() => { setActiveTab(tab.key); setFeedback(null); }}
                            aria-pressed={selected}
                            className="uiButton uiButton--ghost whitespace-nowrap"
                        >
                            {tab.label}
                        </button>
                    );
                })}
            </nav>

            {activeTab === 'food' && (
                <section className="uiCard profileSection space-y-8">
                    <div>
                        <h2 className="text-xl font-bold text-[var(--ui-ink)]">나에게 편한 식사</h2>
                        <p className="mt-2 text-sm text-[var(--ui-muted)]">해당하는 것만 선택해 주세요. 몸 상태가 바뀌면 다시 바꿀 수 있어요.</p>
                    </div>
                    <fieldset className="profileFieldGroup" disabled={savingFoodPersonalization}>
                        <legend className="font-semibold text-[var(--ui-ink)]">지금 식사할 때 불편한 점이 있나요?</legend>
                        <div className="mt-4 grid gap-3 sm:grid-cols-2">
                            {EATING_SYMPTOM_OPTIONS.map((option) => (
                                <label key={option.value} className="profileChoice flex cursor-pointer items-center gap-3 rounded-xl border text-base" data-selected={foodPersonalization.symptoms.includes(option.value)}>
                                    <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--ui-accent)]" checked={foodPersonalization.symptoms.includes(option.value)} onChange={(event) => {
                                        const checked = event.target.checked;
                                        setFoodPersonalization((previous) => ({ ...previous, symptoms: checked ? [...previous.symptoms, option.value] : previous.symptoms.filter((value) => value !== option.value) }));
                                    }} />
                                    {option.label}
                                </label>
                            ))}
                        </div>
                        {foodPersonalization.symptoms.length > 0 && (
                            <p className="mt-3 text-sm text-[var(--ui-muted)]">먹거나 마시기 어렵거나 체중이 줄면 담당 의료진에게 알려 주세요.</p>
                        )}
                    </fieldset>
                    <fieldset className="profileFieldGroup" disabled={savingFoodPersonalization}>
                        <legend className="font-semibold text-[var(--ui-ink)]">어떤 식감이 편한가요?</legend>
                        <div className="mt-4 grid gap-3 sm:grid-cols-2">
                            {([{ value: 'regular', label: '보통 식사' }, { value: 'soft', label: '부드러운 식사' }] as const).map((option) => (
                                <label key={option.value} className="profileChoice flex cursor-pointer items-center gap-3 rounded-xl border text-base" data-selected={foodPersonalization.texture === option.value}>
                                    <input type="radio" name="food-texture" value={option.value} className="h-5 w-5 shrink-0 accent-[var(--ui-accent)]" checked={foodPersonalization.texture === option.value} onChange={() => setFoodPersonalization((previous) => ({ ...previous, texture: option.value }))} />
                                    {option.label}
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <fieldset className="profileFieldGroup" disabled={savingFoodPersonalization}>
                        <legend className="font-semibold text-[var(--ui-ink)]">피하고 싶은 재료가 있나요?</legend>
                        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                            {AVOIDED_INGREDIENT_OPTIONS.map((option) => (
                                <label key={option.value} className="profileChoice flex cursor-pointer items-center gap-3 rounded-xl border text-base" data-selected={foodPersonalization.avoidedIngredients.includes(option.value)}>
                                    <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--ui-accent)]" checked={foodPersonalization.avoidedIngredients.includes(option.value)} onChange={(event) => {
                                        const checked = event.target.checked;
                                        setFoodPersonalization((previous) => ({ ...previous, avoidedIngredients: checked ? [...previous.avoidedIngredients, option.value] : previous.avoidedIngredients.filter((value) => value !== option.value) }));
                                    }} />
                                    {option.label}
                                </label>
                            ))}
                        </div>
                        <p className="mt-3 text-sm text-[var(--ui-muted)]">메뉴 이름을 기준으로 반영해요. 알레르기가 있다면 양념·육수와 제품의 원재료도 꼭 확인해 주세요.</p>
                    </fieldset>
                    <div className="profileSummary">
                        <p className="text-base font-semibold text-[var(--ui-ink)]">{foodPersonalizationChanged ? '저장하면 반영돼요' : '현재 식사 맞춤'}</p>
                        <p className="mt-2 text-sm text-[var(--ui-muted)]">{foodPersonalizationSummary.length > 0 ? foodPersonalizationSummary.join(' · ') : '선택한 항목이 없어요. 기본 식단을 추천해요.'}</p>
                        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                            <button type="button" onClick={saveFoodPersonalization} disabled={isAnyProfileActionBusy || (!foodPersonalizationChanged && !!savedFoodPersonalization.updatedAt)} className="uiButton uiButton--primary flex-1">
                                {savingFoodPersonalization ? '저장 중…' : '식사 맞춤 저장'}
                            </button>
                            <Link href="/diet" className="uiButton uiButton--secondary flex-1">식단 제안 보기</Link>
                        </div>
                        <button type="button" disabled={isAnyProfileActionBusy} onClick={() => setFoodPersonalization(parseFoodPersonalization(null))} className="uiButton uiButton--ghost uiButton--small mt-2">선택 모두 지우기</button>
                    </div>
                    <details className="profileGuidance text-sm text-[var(--ui-muted)]">
                        <summary className="flex min-h-12 cursor-pointer items-center font-semibold">정보 사용과 추천 기준</summary>
                        <p className="mt-2">선택한 정보는 계정에 저장되어 식사 추천에 사용돼요. 선택을 지운 뒤 저장하면 추천에서도 해제돼요.</p>
                        <p className="mt-2">치료별 제한식은 담당 의료진의 안내를 우선해 주세요. 증상별 식사 안내는 <a href={PERSONALIZATION_GUIDANCE_URL} target="_blank" rel="noopener noreferrer" className="underline">미국 국립암연구소(NCI)</a>의 환자 자료를 참고했어요.</p>
                    </details>
                </section>
            )}

            {activeTab === 'health' && (
                <section className="uiCard profileSection">
                    <h2 className="text-xl font-bold tracking-tight text-[var(--ui-ink)]">기본 정보</h2>
                    <p className="mt-2 text-sm text-[var(--ui-muted)]">
                        출생연도, 키와 몸무게는 선택 사항이에요.
                    </p>

                    <div className="profileFieldGroup mt-7">
                        <label className="block text-base font-semibold text-[var(--ui-ink)]" htmlFor="nickname">
                            닉네임
                        </label>
                        <input
                            id="nickname"
                            aria-label="닉네임"
                            autoComplete="nickname"
                            spellCheck={false}
                            maxLength={20}
                            enterKeyHint="next"
                            value={nickname}
                            onChange={(event) => {
                                setNickname(event.target.value);
                                setIsAvailable(null);
                                setFeedback(null);
                            }}
                            placeholder="닉네임을 입력해 주세요"
                            className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2 max-w-md"
                        />
                        <p className="mt-2 text-sm text-[var(--ui-muted)]">
                            한글·영문·숫자·밑줄, 2~20자
                        </p>
                        <div className="mt-4 flex flex-wrap gap-2">
                            <button
                                type="button"
                                onClick={checkAvailability}
                                disabled={checking || saving}
                                className="uiButton uiButton--secondary"
                            >
                                {checking ? '확인 중…' : '중복 확인'}
                            </button>
                            <button
                                type="button"
                                onClick={saveNickname}
                                disabled={checking || saving}
                                className="uiButton uiButton--primary"
                            >
                                {saving ? '저장 중…' : '닉네임 저장'}
                            </button>
                        </div>
                        {isAvailable !== null && (
                            <p className="mt-3 text-sm text-[var(--ui-ink)]">
                                확인 결과: {isAvailable ? '사용할 수 있어요.' : '사용할 수 없어요.'}
                            </p>
                        )}
                    </div>

                    <div className="profileFieldGroup mt-8 border-t border-[var(--ui-border)] pt-8">
                        <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                            <label className="text-base font-semibold text-[var(--ui-ink)]">
                                출생연도
                                <input
                                    aria-label="출생연도"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    autoComplete="bday-year"
                                    maxLength={4}
                                    enterKeyHint="next"
                                    value={birthYear}
                                    onChange={(event) => setBirthYear(event.target.value)}
                                    placeholder="예: 1988"
                                    className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                                />
                            </label>
                            <label className="text-base font-semibold text-[var(--ui-ink)]">
                                성별
                                <select
                                    aria-label="성별"
                                    value={sex}
                                    onChange={(event) => setSex(event.target.value as ProfileRow['sex'])}
                                    className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                                >
                                    <option value="unknown">미입력</option>
                                    <option value="female">여성</option>
                                    <option value="male">남성</option>
                                    <option value="other">기타</option>
                                </select>
                            </label>
                            <label className="text-base font-semibold text-[var(--ui-ink)]">
                                키(cm)
                                <input
                                    aria-label="키"
                                    inputMode="decimal"
                                    enterKeyHint="next"
                                    value={heightCm}
                                    onChange={(event) => setHeightCm(event.target.value)}
                                    placeholder="예: 165"
                                    className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                                />
                            </label>
                            <label className="text-base font-semibold text-[var(--ui-ink)]">
                                몸무게(kg)
                                <input
                                    aria-label="몸무게"
                                    inputMode="decimal"
                                    enterKeyHint="done"
                                    value={weightKg}
                                    onChange={(event) => setWeightKg(event.target.value)}
                                    placeholder="예: 58"
                                    className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                                />
                            </label>
                        </div>
                        <label className="mt-6 block text-base font-semibold text-[var(--ui-ink)]">
                            국가·문화 배경(선택)
                            <select
                                value={ethnicity}
                                onChange={(event) => setEthnicity(event.target.value)}
                                className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                            >
                                <option value="">선택 안함</option>
                                {BACKGROUND_COUNTRY_OPTIONS.map((country) => (
                                    <option key={country} value={country}>
                                        {country}
                                    </option>
                                ))}
                                {hasCustomEthnicityValue && (
                                    <option value={ethnicity}>
                                        {ethnicity} (기존 저장값)
                                    </option>
                                )}
                            </select>
                        </label>
                        <button
                            type="button"
                            onClick={saveHealthInfo}
                            disabled={isAnyProfileActionBusy}
                            className="uiButton uiButton--primary mt-6 w-full sm:w-auto"
                        >
                            {saving ? '저장 중…' : '기본 정보 저장'}
                        </button>
                        <p className="mt-3 text-sm text-[var(--ui-muted)]">
                            현재 닉네임: {profile?.nickname?.trim() ? profile.nickname : '아직 없음'}
                        </p>
                    </div>
                </section>
            )}

            {activeTab === 'concerns' && (
                <HealthConcerns
                    conditions={additionalConditions}
                    saving={savingConditionCount > 0}
                    saved={conditionsSaved}
                    onToggle={toggleHealthConcern}
                >
                    <details className="profileGuidance">
                        <summary className="flex min-h-14 cursor-pointer items-center text-base font-semibold">다른 병 찾아서 넣기</summary>
                        <div className="mt-2 flex flex-col gap-3 sm:flex-row">
                            <input
                                aria-label="병 이름"
                                enterKeyHint="done"
                                value={additionalConditionDraft}
                                onChange={(event) => setAdditionalConditionDraft(event.target.value)}
                                onCompositionStart={() => setIsConditionComposing(true)}
                                onCompositionEnd={() => setIsConditionComposing(false)}
                                onKeyDown={(event) => {
                                    if (event.key !== 'Enter' || isConditionComposing || event.nativeEvent.isComposing) return;
                                    event.preventDefault();
                                    addAdditionalConditionFromDraft();
                                }}
                                placeholder="병 이름 (예: 간염)"
                                className="profileInput min-w-0 w-full flex-1"
                            />
                            <button type="button" onClick={addAdditionalConditionFromDraft} className="uiButton uiButton--secondary">넣기</button>
                        </div>
                        {additionalConditionDraft.trim() && (
                            <div className="mt-4 flex flex-wrap gap-2">
                                {conditionSearchNote && <p className="w-full text-base text-[var(--ui-muted)]" role="status">{conditionSearchNote}</p>}
                                {conditionSuggestions.slice(0, 8).map((item) => (
                                    <button key={`${item.code}-${item.name}`} type="button" onClick={() => addAdditionalConditionByCatalog(item)} className="uiButton">
                                        {item.name}
                                    </button>
                                ))}
                            </div>
                        )}
                    </details>
                    {otherConditions(additionalConditions).length > 0 && (
                        <ul className="mt-2 grid gap-2">
                            {otherConditions(additionalConditions).map((condition) => (
                                <li key={condition.id} className="profileListItem flex items-center justify-between gap-3">
                                    <span className="min-w-0 text-base font-semibold">{condition.name}</span>
                                    <button type="button" onClick={() => removeCondition(condition.id)} className="uiButton uiButton--ghost uiButton--small shrink-0">
                                        지우기<span className="sr-only">, {condition.name}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </HealthConcerns>
            )}

            {activeTab === 'treatment' && (
                <section className="uiCard profileSection">
                    <h2 className="text-xl font-bold tracking-tight text-[var(--ui-ink)]">치료 정보</h2>
                    <p className="mt-2 text-sm text-[var(--ui-muted)]">
                        진단받은 암과 현재 치료 단계를 알려 주세요.
                    </p>

                    <div className="profileFieldGroup mt-7 grid gap-x-6 gap-y-5 sm:grid-cols-2">
                        <label className="text-base font-semibold text-[var(--ui-ink)]">
                            암 종류(필수)
                            <input
                                aria-label="암 종류"
                                enterKeyHint="next"
                                value={cancerType}
                                onChange={(event) => setCancerType(event.target.value)}
                                placeholder="예: 유방암"
                                className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                            />
                        </label>
                        <label className="text-base font-semibold text-[var(--ui-ink)]">
                            기수(선택)
                            <input
                                aria-label="기수"
                                enterKeyHint="done"
                                value={cancerStage}
                                onChange={(event) => setCancerStage(event.target.value)}
                                placeholder="예: 2기"
                                className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                            />
                        </label>
                    </div>
                    <button
                        type="button"
                        onClick={saveTreatmentInfo}
                        disabled={isAnyProfileActionBusy}
                        className="uiButton uiButton--primary mt-6 w-full sm:w-auto"
                    >
                        {savingTreatmentInfo ? '저장 중…' : '치료 정보 저장'}
                    </button>

                    <div className="profileFieldGroup mt-8 border-t border-[var(--ui-border)] pt-8">
                        <h3 className="text-base font-semibold text-[var(--ui-ink)]">등록된 치료 단계</h3>
                        {treatmentStagesForDisplay.length === 0 ? (
                            <p className="mt-2 text-sm text-[var(--ui-muted)]">
                                아직 등록된 단계가 없어요. 아래에서 치료 단계를 추가해 주세요.
                            </p>
                        ) : (
                            <div className="mt-4 space-y-3">
                                {treatmentStagesForDisplay.map((stage) => (
                                    <article
                                        key={stage.id}
                                        className="profileListItem"
                                    >
                                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                            <p className="min-w-0 text-sm font-semibold text-[var(--ui-ink)]">
                                                {STAGE_TYPE_LABELS[stage.stage_type]} · {stage.stage_label?.trim() || '이름 없음'}
                                            </p>
                                            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                                                <span
                                                    className="uiBadge whitespace-nowrap"
                                                >
                                                    {STAGE_STATUS_LABELS[stage.status]}
                                                </span>
                                                <span className="whitespace-nowrap text-sm text-[var(--ui-muted)]">순서 {stage.stage_order}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => void deleteTreatmentStage(stage.id)}
                                                    disabled={addingTreatmentStage || deletingTreatmentStageId === stage.id}
                                                    className="uiButton uiButton--ghost uiButton--small"
                                                >
                                                    {deletingTreatmentStageId === stage.id ? '삭제 중…' : '삭제'}
                                                </button>
                                            </div>
                                        </div>
                                    </article>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="profileFieldGroup mt-8 border-t border-[var(--ui-border)] pt-8">
                        <h3 className="text-base font-semibold text-[var(--ui-ink)]">치료 단계 추가</h3>
                        <form onSubmit={addTreatmentStage} className="profileFieldGroup mt-7 grid gap-x-6 gap-y-5 sm:grid-cols-2">
                            <label className="text-base font-semibold text-[var(--ui-ink)]">
                                단계 유형
                                <select
                                    value={addStageType}
                                    onChange={(event) => setAddStageType(event.target.value as StageType)}
                                    disabled={addingTreatmentStage}
                                    className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                                >
                                    {STAGE_TYPE_OPTIONS.map((option) => (
                                        <option key={option} value={option}>
                                            {STAGE_TYPE_LABELS[option]}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className="text-base font-semibold text-[var(--ui-ink)]">
                                단계 이름
                                <input
                                    aria-label="단계 이름"
                                    enterKeyHint="next"
                                    value={addStageLabel}
                                    onChange={(event) => setAddStageLabel(event.target.value)}
                                    placeholder="예: 항암 1차"
                                    disabled={addingTreatmentStage}
                                    className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                                />
                            </label>
                            <label className="text-base font-semibold text-[var(--ui-ink)]">
                                순서
                                <input
                                    type="number"
                                    aria-label="단계 순서"
                                    inputMode="numeric"
                                    enterKeyHint="next"
                                    step={1}
                                    min={1}
                                    value={addStageOrder ?? String(nextTreatmentStageOrder)}
                                    onChange={(event) => setAddStageOrder(event.target.value)}
                                    disabled={addingTreatmentStage}
                                    className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                                />
                                <p className="mt-2 text-sm text-[var(--ui-muted)]">추천 순서: {nextTreatmentStageOrder}</p>
                            </label>
                            <label className="text-base font-semibold text-[var(--ui-ink)]">
                                상태
                                <select
                                    value={addStageStatus}
                                    onChange={(event) => setAddStageStatus(event.target.value as StageStatus)}
                                    disabled={addingTreatmentStage}
                                    className="profileInput min-w-0 w-full rounded-xl border px-4 py-3 text-base mt-2"
                                >
                                    {STAGE_STATUS_OPTIONS.map((option) => (
                                        <option key={option} value={option}>
                                            {STAGE_STATUS_LABELS[option]}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <div className="sm:col-span-2">
                                <button
                                    type="submit"
                                    disabled={addingTreatmentStage || deletingTreatmentStageId !== null}
                                    className="uiButton uiButton--primary"
                                >
                                    {addingTreatmentStage ? '추가 중…' : '단계 추가'}
                                </button>
                            </div>
                        </form>
                    </div>
                </section>
            )}

            <Link href="/medicine" className="uiCard flex min-h-16 items-center gap-3 px-5 py-4 text-base font-semibold">
                <span className="flex-1">드시는 약은 여기서 관리해요</span>
                <ChevronRight className="h-5 w-5 shrink-0 text-[var(--ui-muted)]" aria-hidden="true" />
            </Link>
        </main>
    );
}
