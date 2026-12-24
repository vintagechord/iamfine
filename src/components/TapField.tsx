import type { ReactNode } from 'react';
import styles from './TapField.module.css';

export type TapOption<T extends string> = { value: T; label: string; icon?: ReactNode };

type TapFieldProps<T extends string> = {
    legend: string;
    hint?: string;
    options: ReadonlyArray<TapOption<T>>;
    selected: readonly T[];
    onTap: (value: T) => void;
    /** Large equal tiles for the main choice; otherwise compact wrapping chips. */
    columns?: 2 | 3 | 4;
    children?: ReactNode;
};

/** A question answered by tapping; aria-pressed carries the choice to screen readers. */
export default function TapField<T extends string>({ legend, hint, options, selected, onTap, columns, children }: TapFieldProps<T>) {
    return (
        <fieldset className={styles.field}>
            <legend>{legend}{hint && <span>{hint}</span>}</legend>
            {options.length > 0 && (
                <div className={columns ? styles.grid : styles.chips} data-columns={columns}>
                    {options.map(({ value, label, icon }) => (
                        <button key={value} type="button" aria-pressed={selected.includes(value)} onClick={() => onTap(value)}>
                            {icon}
                            {label}
                        </button>
                    ))}
                </div>
            )}
            {children}
        </fieldset>
    );
}
