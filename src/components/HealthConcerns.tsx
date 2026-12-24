'use client';

import Link from 'next/link';
import { Activity, Bean, Bone, Candy, Check, Droplet, Droplets, HeartPulse, PersonStanding } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AdditionalCondition } from '@/lib/additionalConditions';
import { detectHealthConcerns, HEALTH_CONCERNS, type HealthConcernKey } from '@/lib/healthConcerns';
import styles from './HealthConcerns.module.css';

const ICONS: Record<HealthConcernKey, typeof Bone> = {
    bone: Bone,
    cholesterol: Droplets,
    body_fat: PersonStanding,
    triglyceride: Droplet,
    blood_pressure: HeartPulse,
    blood_sugar: Candy,
    fatty_liver: Activity,
    kidney: Bean,
};

type HealthConcernsProps = {
    conditions: readonly AdditionalCondition[];
    saving: boolean;
    saved: boolean;
    onToggle: (key: HealthConcernKey, selected: boolean) => void;
    children?: ReactNode;
};

/** One tap per thing heard at the hospital; there is no separate save step. */
export default function HealthConcerns({ conditions, saving, saved, onToggle, children }: HealthConcernsProps) {
    const selected = detectHealthConcerns(conditions);
    return (
        <section className="uiCard profileSection" aria-labelledby="health-concerns-heading">
            <div className={styles.heading}>
                <h2 id="health-concerns-heading">병원에서 들은 말</h2>
                <p role="status">{saving ? '저장하는 중…' : saved ? '식단에 반영했어요' : ''}</p>
            </div>
            <p className={styles.lead}>해당하는 것을 눌러 주세요.</p>
            <div className={styles.grid}>
                {HEALTH_CONCERNS.map(({ key, label, detail, effect }) => {
                    const Icon = ICONS[key];
                    const on = selected.has(key);
                    return (
                        <button key={key} type="button" aria-pressed={on} className={styles.card} onClick={() => onToggle(key, !on)}>
                            <Icon size={28} strokeWidth={1.7} aria-hidden="true" />
                            <span className={styles.text}>
                                <strong>{label}</strong>
                                <span>{on ? effect : detail}</span>
                            </span>
                            <span className={styles.mark} aria-hidden="true">{on && <Check size={20} strokeWidth={3} />}</span>
                        </button>
                    );
                })}
            </div>
            {selected.has('kidney') && <p className={styles.kidney}>콩팥이 약하면 먹는 양을 병원에서 정해요. 그래서 식단을 자동으로 바꾸지 않아요.</p>}
            {selected.size > 0 && <Link href="/diet" className={`uiButton uiButton--primary ${styles.cta}`}>오늘 식단 보기</Link>}
            {children && <div className={styles.more}>{children}</div>}
        </section>
    );
}
