'use client';

import { X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { ignoreRepeatedTap } from '@/lib/repeatedTap';
import styles from './Sheet.module.css';

type SheetProps = {
    title: string;
    onClose: () => void;
    children: ReactNode;
    /** Stays visible while the content scrolls. */
    footer?: ReactNode;
};

/** One task at a time: a large bottom sheet on phones, a centred dialog on wide screens. */
export default function Sheet({ title, onClose, children, footer }: SheetProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const pressedBackdropRef = useRef(false);
    const [browserCloses, setBrowserCloses] = useState(0);
    const titleId = useId();

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const scrollY = window.scrollY;
        const { body } = document;
        const previous = body.getAttribute('style');
        body.style.position = 'fixed';
        body.style.top = `${-scrollY}px`;
        body.style.width = '100%';
        body.style.overflow = 'hidden';
        if (!dialog.open) dialog.showModal();
        ignoreRepeatedTap();
        return () => {
            ignoreRepeatedTap();
            if (dialog.open) dialog.close();
            if (previous === null) body.removeAttribute('style');
            else body.setAttribute('style', previous);
            window.scrollTo({ top: scrollY, behavior: 'instant' });
            opener?.focus({ preventScroll: true });
        };
    }, []);

    // Still mounted after the browser closed it: the page is keeping the sheet, for example while saving.
    useEffect(() => {
        const dialog = dialogRef.current;
        if (browserCloses > 0 && dialog && !dialog.open) dialog.showModal();
    }, [browserCloses]);

    return (
        <dialog
            ref={dialogRef}
            className={styles.sheet}
            aria-labelledby={titleId}
            onClose={(event) => {
                // A repeated back press closes the dialog without asking, so the page has to hear about it.
                if (event.currentTarget.open) return;
                onClose();
                setBrowserCloses((count) => count + 1);
            }}
            onCancel={(event) => {
                event.preventDefault();
                onClose();
            }}
            onPointerDown={(event) => { pressedBackdropRef.current = event.target === event.currentTarget; }}
            onClick={(event) => {
                // A drag that starts inside the sheet must not discard what was entered.
                if (pressedBackdropRef.current && event.target === event.currentTarget) onClose();
                pressedBackdropRef.current = false;
            }}
        >
            <div className={styles.inner}>
                <header className={styles.header}>
                    <h2 id={titleId}>{title}</h2>
                    <button type="button" className={styles.close} onClick={onClose}>
                        <X size={20} aria-hidden="true" /> 닫기
                    </button>
                </header>
                <div className={styles.body}>{children}</div>
                {footer && <footer className={styles.footer}>{footer}</footer>}
            </div>
        </dialog>
    );
}
