import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GraduationCap, Keyboard, Loader2, Mic, Play, Sparkles, TriangleAlert, Volume2, X } from 'lucide-react';
import type { PracticeOptions } from '../../../../electron/services/practice/practiceApi';
import type { PracticeRequest } from '../../../../electron/services/practice/practiceRunner';
import { useT } from '../../../i18n';
import { savedMeetingAudio } from '../../../lib/startMeetingRequest';
import { ConnectorSelect } from '../connectors/parts';
import {
    SETTINGS_BTN,
    SETTINGS_CARD,
    SETTINGS_FIELD_LABEL,
    SettingsNotice,
    SettingsRow,
    SettingsSectionHeading,
    SettingsSwitch,
    useSettingsTones,
} from '../SettingsRow';

// Settings > Interview > Practice (electron/services/practice): the setup. The
// interview itself runs in the overlay (components/practice/PracticeBar.tsx).

type Setup = Omit<PracticeRequest, 'audio'>;

const COUNTS = [3, 5, 8, 10];
const SAVED = 'natively_practice_setup';
const DEFAULTS: Setup = { source: 'starter', role: 'unity', count: 5, voice: true, speak: true, showAnswers: false };

/** The last setup used, read as text that may be anything. */
function savedSetup(): Setup {
    try {
        const raw = JSON.parse(localStorage.getItem(SAVED) ?? '{}') as Partial<Setup> | null;
        const flag = (key: 'voice' | 'speak' | 'showAnswers') => (typeof raw?.[key] === 'boolean' ? raw[key] as boolean : DEFAULTS[key]);
        return {
            source: raw?.source === 'bank' || raw?.source === 'brief' ? raw.source : 'starter',
            role: typeof raw?.role === 'string' ? raw.role : DEFAULTS.role,
            count: COUNTS.includes(raw?.count as number) ? raw!.count as number : DEFAULTS.count,
            voice: flag('voice'), speak: flag('speak'), showAnswers: flag('showAnswers'),
        };
    } catch {
        return DEFAULTS;
    }
}

export const PracticeSettings: React.FC = () => {
    const t = useT();
    const tones = useSettingsTones();
    const [options, setOptions] = useState<PracticeOptions | null>(null);
    const [setup, setSetup] = useState<Setup>(savedSetup);
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const busy = useRef(false);

    const load = useCallback(() => {
        const api = window.electronAPI?.practice;
        if (!api) { setOptions({ success: false }); return; }
        api.options().then(setOptions).catch(() => setOptions({ success: false }));
    }, []);

    // Read again when something it depends on may have changed: another page, the bank's file, a meeting.
    useEffect(() => {
        load();
        window.addEventListener('focus', load);
        const off = window.electronAPI?.onMeetingStateChanged?.(load);
        return () => { window.removeEventListener('focus', load); off?.(); };
    }, [load]);

    const change = (patch: Partial<Setup>) => {
        const next = { ...setup, ...patch };
        setSetup(next);
        setError(null);
        try { localStorage.setItem(SAVED, JSON.stringify(next)); } catch { /* it is only remembered for next time */ }
    };

    const loaded = options?.success === true;
    const roles = options?.roles ?? [];
    const role = roles.some((r) => r.id === setup.role) ? setup.role : roles[0]?.id ?? setup.role;
    const voice = setup.voice && options?.canListen === true;
    const missing = !loaded ? null
        : setup.source === 'bank' && !options.bankTopics ? t('Your answer bank is empty. Add topics above, or choose other questions.')
            : setup.source === 'brief' && !options.hasBrief ? t('No interview brief is active. Write one above, or choose other questions.')
                : null;

    const message = (code?: string): string => {
        switch (code) {
            case 'meeting_active': return t('A meeting is running. Stop it first, then start the practice.');
            case 'busy': return t('A practice is already running or being prepared.');
            case 'no_brief': return t('No interview brief is active. Write one above, or choose other questions.');
            case 'no_questions': return t('No questions were found there. Choose other questions.');
            case 'private': return t('Your privacy settings keep your brief from this AI model. Choose a local model, or change this in AI Providers.');
            case 'model_failed': return t('The AI model did not write usable questions. Check it in AI Providers, or choose other questions.');
            case 'mic_denied': return t('Natively may not use the microphone. Allow it in your system settings, or turn off Answer out loud.');
            default: return t('The practice could not be started. Try again.');
        }
    };

    const start = async () => {
        const api = window.electronAPI?.practice;
        if (busy.current || !api) return;
        busy.current = true;
        setStarting(true);
        setError(null);
        try {
            const result = await api.start({ ...setup, role, voice, showAnswers: setup.showAnswers && options?.canShowAnswers === true, audio: savedMeetingAudio() });
            if (!result.success && result.error !== 'cancelled') setError(message(result.error));
        } catch {
            setError(message());
        } finally {
            busy.current = false;
            setStarting(false);
            load();
        }
    };

    return (
        <div>
            <SettingsSectionHeading
                title={t('Practice interview')}
                subtitle={t('Natively asks the questions and follow-ups, you answer, and you get short feedback at the end. Saved with your meetings, and kept out of meeting memory.')}
            />
            {options && !loaded && (
                <SettingsNotice tone={tones.danger} icon={<TriangleAlert size={14} />} alert>
                    {t('Practice could not be loaded.')}{' '}
                    <button type="button" className="underline" onClick={load}>{t('Try again')}</button>
                </SettingsNotice>
            )}
            <div className={`${SETTINGS_CARD} py-1`}>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3">
                    <div className="min-w-0">
                        <span className={`${SETTINGS_FIELD_LABEL} mb-1.5`} aria-hidden="true">{t('Questions from')}</span>
                        <ConnectorSelect
                            label={t('Questions from')}
                            value={setup.source}
                            disabled={starting}
                            onChange={(source) => change({ source: source as Setup['source'] })}
                            options={[
                                { id: 'starter', name: t('Starter questions') },
                                { id: 'bank', name: t('My answer bank') },
                                { id: 'brief', name: t('My interview brief, written by AI') },
                            ]}
                        />
                    </div>
                    <div className="min-w-0">
                        <span className={`${SETTINGS_FIELD_LABEL} mb-1.5`} aria-hidden="true">{t('Number of questions')}</span>
                        <ConnectorSelect
                            label={t('Number of questions')}
                            value={String(setup.count)}
                            disabled={starting}
                            onChange={(count) => change({ count: Number(count) })}
                            options={COUNTS.map((n) => ({ id: String(n), name: String(n) }))}
                        />
                    </div>
                    {setup.source === 'starter' && roles.length > 0 && (
                        <div className="col-span-2 min-w-0">
                            <span className={`${SETTINGS_FIELD_LABEL} mb-1.5`} aria-hidden="true">{t('Role')}</span>
                            <ConnectorSelect
                                label={t('Role')}
                                value={role}
                                disabled={starting}
                                onChange={(id) => change({ role: id as Setup['role'] })}
                                options={roles.map((r) => ({ id: r.id, name: t(r.label) }))}
                            />
                        </div>
                    )}
                </div>
                <SettingsRow
                    icon={<Volume2 size={20} />}
                    title={t('Read questions aloud')}
                    description={t('With a voice on this computer. The question is always shown too.')}
                    control={<SettingsSwitch checked={setup.speak} disabled={starting} label={t('Read questions aloud')} onChange={() => change({ speak: !setup.speak })} />}
                />
                <SettingsRow
                    icon={voice ? <Mic size={20} /> : <Keyboard size={20} />}
                    title={t('Answer out loud')}
                    description={!loaded || options.canListen
                        ? t('Off: you type your answers and the microphone stays off.')
                        : t('Not available: set up transcription in Settings → Audio and turn off Ambient AI Chat. You can type your answers.')}
                    control={<SettingsSwitch checked={voice} disabled={starting || !options?.canListen} label={t('Answer out loud')} onChange={() => change({ voice: !setup.voice })} />}
                />
                <SettingsRow
                    icon={<Sparkles size={20} />}
                    title={t('Show suggested answers')}
                    description={!loaded || options.canShowAnswers
                        ? t('As hands-free answers do in a call. Off: only when you press What to Answer.')
                        : t('Not in this version. Press What to Answer during the practice to see one.')}
                    control={<SettingsSwitch checked={setup.showAnswers && options?.canShowAnswers === true} disabled={starting || !options?.canShowAnswers} label={t('Show suggested answers')} onChange={() => change({ showAnswers: !setup.showAnswers })} />}
                />
                <SettingsRow
                    icon={<GraduationCap size={20} />}
                    title={starting && setup.source === 'brief' ? t('Writing your questions…') : t('Ready to practise')}
                    description={options?.meetingActive && !starting
                        ? t('A meeting is running. Stop it first, then start the practice.')
                        : t('Opens the overlay. Follow-ups and feedback use the AI model you chose.')}
                    control={starting && setup.source === 'brief' ? (
                        <button type="button" className={SETTINGS_BTN} onClick={() => { void window.electronAPI?.practice?.cancel().catch(() => { }); }}>
                            <X size={14} aria-hidden="true" />{t('Cancel')}
                        </button>
                    ) : (
                        <button type="button" className={SETTINGS_BTN} disabled={starting || !loaded || missing !== null || options.meetingActive === true} onClick={() => { void start(); }}>
                            {starting ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                            {t('Start practice')}
                        </button>
                    )}
                >
                    {(error || missing) && (
                        <SettingsNotice tone={error ? tones.danger : tones.warn} icon={<TriangleAlert size={14} />} alert={!!error} shakeKey={error ?? undefined}>
                            {error ?? missing}
                        </SettingsNotice>
                    )}
                </SettingsRow>
            </div>
        </div>
    );
};
