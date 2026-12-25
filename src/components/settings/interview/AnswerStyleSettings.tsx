import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, List, MessageSquareQuote, SmilePlus } from 'lucide-react';
import { useT } from '../../../i18n';
import type { AnswerStyleChoice } from '../../../types/interviewBrief';
import { SETTINGS_BTN, SETTINGS_CARD, SettingsNotice, SettingsRow, SettingsSwitch, useSettingsTones } from '../SettingsRow';

// Settings > Interview: how spoken answers are written
// (electron/services/answerStyle). All off means the app's own style. Length is
// not here: it is Settings > Overlay > Answer length.

type Option<T> = { value: T; label: string; description: string };

const FORMATS: Array<Option<AnswerStyleChoice['answerFormat']>> = [
    { value: 'off', label: 'Default', description: 'Natively picks the layout for each question.' },
    { value: 'bullets', label: 'Bullets', description: '3 to 5 short bullets to glance at.' },
    { value: 'script', label: 'Script', description: 'Full sentences to say word for word.' },
    { value: 'bullets-script', label: 'Both', description: 'Short bullets first, then the same answer in full sentences.' },
];
const TONES: Array<Option<AnswerStyleChoice['answerTone']>> = [
    { value: 'off', label: 'Default', description: 'Natively picks the tone.' },
    { value: 'formal', label: 'Formal', description: 'Polite, without slang.' },
    { value: 'casual', label: 'Casual', description: 'Relaxed, with everyday words.' },
    { value: 'simple', label: 'Simple', description: 'Simple words that are easy to say if English is not your first language.' },
];

/** A radio group as one segmented control: one tab stop, the arrows move and pick. */
function Segmented<T extends string>({ label, options, value, onPick }: { label: string; options: Array<Option<T>>; value: T; onPick: (next: T) => void }) {
    const t = useT();
    const cells = useRef<Array<HTMLButtonElement | null>>([]);
    const index = Math.max(0, options.findIndex((o) => o.value === value));
    const onKeyDown = (e: React.KeyboardEvent) => {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = (index + step + options.length) % options.length;
        cells.current[next]?.focus();
        onPick(options[next].value);
    };
    return (
        <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="grid grid-cols-4 rounded-lg border border-border-subtle bg-bg-input p-0.5">
            {options.map((o, i) => (
                <button
                    key={o.value}
                    ref={(el) => { cells.current[i] = el; }}
                    type="button"
                    role="radio"
                    aria-checked={i === index}
                    tabIndex={i === index ? 0 : -1}
                    onClick={() => onPick(o.value)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-out ${
                        i === index ? 'border-border-subtle bg-bg-component text-text-primary shadow-sm' : 'border-transparent text-text-secondary hover:text-text-primary'
                    }`}
                >
                    {t(o.label)}
                </button>
            ))}
        </div>
    );
}

export const AnswerStyleSettings: React.FC = () => {
    const t = useT();
    const tones = useSettingsTones();
    const [style, setStyle] = useState<AnswerStyleChoice | null>(null);
    const [formatSkill, setFormatSkill] = useState<string | null>(null);
    const [failed, setFailed] = useState<'load' | 'save' | null>(null);
    /** What main last confirmed: a failed save falls back to it. */
    const confirmed = useRef<AnswerStyleChoice | null>(null);
    const saving = useRef(Promise.resolve());
    const latest = useRef(0);

    const load = () => {
        window.electronAPI?.answerStyleGet?.()
            .then((res) => {
                if (!res?.success || !res.style) { setFailed('load'); return; }
                confirmed.current = res.style;
                setStyle(res.style);
                setFormatSkill(res.formatSkill ?? null);
                setFailed(null);
            })
            .catch(() => setFailed('load'));
    };
    useEffect(load, []);

    const choose = (patch: Partial<AnswerStyleChoice>) => {
        if (!style) return;
        setStyle({ ...style, ...patch }); // Optimistic
        setFailed(null);
        const seq = ++latest.current;
        // In order, so two quick picks cannot land the other way round.
        saving.current = saving.current.then(async () => {
            const res = await window.electronAPI?.answerStyleSet?.(patch).catch(() => null);
            if (res?.success && res.style) confirmed.current = res.style;
            else setFailed('save');
            if (seq === latest.current && confirmed.current) setStyle(confirmed.current);
        });
    };

    if (!style) {
        return failed ? (
            <div className={SETTINGS_CARD}>
                <SettingsRow
                    icon={<List size={20} />}
                    title={t('Answer format')}
                    description={<span role="alert">{t("These settings couldn't be loaded.")}</span>}
                    control={<button type="button" className={SETTINGS_BTN} onClick={load}>{t('Try again')}</button>}
                />
            </div>
        ) : null;
    }

    const format = FORMATS.find((o) => o.value === style.answerFormat) ?? FORMATS[0];
    const tone = TONES.find((o) => o.value === style.answerTone) ?? TONES[0];
    return (
        <div className={`${SETTINGS_CARD} divide-y divide-border-subtle`}>
            <SettingsRow
                icon={<List size={20} />}
                title={t('Answer format')}
                description={<>{t(format.description)} {t('Code keeps its own layout.')}</>}
                control={<Segmented label={t('Answer format')} options={FORMATS} value={style.answerFormat} onPick={(answerFormat) => choose({ answerFormat })} />}
            >
                {formatSkill && style.answerFormat !== 'off' && (
                    <SettingsNotice tone={tones.warn} icon={<AlertCircle size={14} />}>
                        {t('This choice is not used now. A skill that is on for every answer already sets the format, and it wins:')} <strong>{formatSkill}</strong>
                    </SettingsNotice>
                )}
            </SettingsRow>
            <SettingsRow
                icon={<SmilePlus size={20} />}
                title={t('Answer tone')}
                description={t(tone.description)}
                control={<Segmented label={t('Answer tone')} options={TONES} value={style.answerTone} onPick={(answerTone) => choose({ answerTone })} />}
            />
            <SettingsRow
                icon={<MessageSquareQuote size={20} />}
                title={t('Tell stories as situation, task, action, result')}
                description={t('For questions like "tell me about a time". Only your own facts are used. If none fits, the answer says so.')}
                control={<SettingsSwitch checked={style.starAnswers} label={t('Tell stories as situation, task, action, result')} onChange={() => choose({ starAnswers: !style.starAnswers })} />}
            >
                {failed === 'save' && <p role="alert" className={`pb-3 text-xs ${tones.text.danger}`}>{t("Couldn't save that choice. Please try again.")}</p>}
            </SettingsRow>
        </div>
    );
};
