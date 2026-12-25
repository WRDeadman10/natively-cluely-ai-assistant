import React, { useEffect, useState } from 'react';
import { Laptop, X } from 'lucide-react';
import { useT } from '../../i18n';

const SHOWN_MS = 9000;

/**
 * Said when a button would have opened a mail or web page with the user's text
 * in it while "Keep everything on this computer" is on: without it the button
 * looks broken. Main sends 'on-device:refused' (services/onDevice).
 */
export const OnDeviceRefusalNotice: React.FC = () => {
    const t = useT();
    // Counts up, so a second refusal starts the time again.
    const [shown, setShown] = useState(0);
    useEffect(() => window.electronAPI?.onOnDeviceRefused?.(() => setShown((n) => n + 1)), []);
    useEffect(() => {
        if (!shown) return;
        const timer = setTimeout(() => setShown(0), SHOWN_MS);
        return () => clearTimeout(timer);
    }, [shown]);
    if (!shown) return null;
    return (
        <div role="status" className="fixed bottom-4 left-1/2 z-[10000] flex max-w-[440px] -translate-x-1/2 items-start gap-2.5 rounded-xl border border-border-subtle bg-bg-elevated px-3.5 py-2.5 text-xs leading-relaxed text-text-primary shadow-2xl">
            <Laptop size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{t('Not opened: "Keep everything on this computer" is on, and that page would have received your text. Copy it instead, or turn the switch off in Settings › General.')}</span>
            <button type="button" aria-label={t('Close')} onClick={() => setShown(0)} className="-mr-1 shrink-0 rounded p-0.5 text-text-secondary transition-colors hover:text-text-primary">
                <X size={14} aria-hidden="true" />
            </button>
        </div>
    );
};
