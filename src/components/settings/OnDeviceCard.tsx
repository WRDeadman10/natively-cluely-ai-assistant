import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Laptop, Loader2 } from 'lucide-react';
import { useT } from '../../i18n';
import type { OnDeviceArea, OnDeviceItem, OnDeviceStatus } from '../../types/onDevice';
import { SETTINGS_BTN, SETTINGS_CARD, SettingsNotice, SettingsRow, SettingsSwitch, useSettingsTones } from './SettingsRow';

// Settings › General, first card: "Keep everything on this computer"
// (electron/services/onDevice). Main decides everything; this shows the
// switch and what still has to be chosen for it to be useful.

const AREA_LABEL: Record<OnDeviceArea, string> = {
    answers: 'Answers',
    speech: 'Speech',
    search: 'Search in your meetings and documents',
    screenshots: 'Screenshots',
    sharing: 'Sharing',
};

/** Where the user fixes it by hand. */
const SETTINGS_TAB: Partial<Record<OnDeviceArea, 'ai-providers' | 'audio'>> = {
    answers: 'ai-providers',
    screenshots: 'ai-providers',
    speech: 'audio',
};

const ERRORS: Record<string, string> = {
    not_saved: 'This could not be saved, so nothing was changed. Check that the disk is not full, then try again.',
    ollama_not_started: 'Ollama did not start. Open the Ollama app from the Start menu or Applications, or install it from ollama.com.',
    not_available: 'That model is no longer there. Choose another one.',
    off_until_restart: 'It is off now, but that could not be saved: it is on again after a restart. Check that the disk is not full and that Natively may write to it.',
};
const FAILED = 'That did not work. Try again, or restart Natively.';

function describe(item: OnDeviceItem, enabled: boolean, t: (text: string) => string): string {
    const name = item.name ?? '';
    switch (item.state) {
        case 'ok':
            if (item.area === 'sharing') {
                return enabled
                    ? t('Share links, connectors, webhooks, web search and the phone view are off.')
                    : t('Share links, connectors, webhooks, web search and the phone view will be off.');
            }
            return `${name ? `${name} ` : ''}${t('runs on this computer.')}`;
        case 'off':
            return t('Speech recognition is switched off.');
        case 'cloud':
            if (item.area === 'screenshots') return t('Your answer model runs in the cloud. Screenshots need an Ollama model that reads pictures.');
            if (item.area === 'speech') {
                return `${name} ${enabled ? t('runs in the cloud, so nothing is transcribed. Choose Local Models.') : t('runs in the cloud. It would not be used; choose Local Models.')}`;
            }
            if (item.fix?.id === 'start-ollama') {
                return `${name} ${enabled ? t('runs in the cloud, so it does not answer.') : t('runs in the cloud. It would not answer.')} ${t('Start Ollama to choose a model on this computer.')}`;
            }
            return `${name} ${enabled ? t('runs in the cloud, so it does not answer. Choose an Ollama model.') : t('runs in the cloud. It would not answer; choose an Ollama model.')}`;
        case 'ollama_down':
            return t('Ollama is not running. Open the Ollama app.');
        case 'model_missing':
            return `${t('Ollama has no model called')} ${name}. ${t('Install it, or choose another one.')}`;
        case 'speech_not_downloaded':
            return t('The speech model is not downloaded yet. Download it in Settings › Audio.');
        case 'search_changing':
            return enabled
                ? t('Changing to the built-in model on this computer. Older meetings show up in search again as they are read anew.')
                : t('Will use the built-in model. Older meetings are read anew, so search finds them a little later.');
        case 'no_vision':
            return t('No installed Ollama model reads pictures. Install one, for example qwen2.5vl:7b.');
        case 'local_programs':
            return t('Nothing is sent out. Programs on this computer that you gave access can still read your meetings, and may use the internet themselves.');
    }
}

export const OnDeviceCard: React.FC<{ onOpenTab: (tab: 'ai-providers' | 'audio') => void }> = ({ onOpenTab }) => {
    const t = useT();
    const tones = useSettingsTones();
    const [status, setStatus] = useState<OnDeviceStatus | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [busy, setBusy] = useState<'switch' | OnDeviceArea | null>(null);
    const [error, setError] = useState<string | null>(null);
    const alive = useRef(true);
    const asked = useRef(0);

    const load = useCallback(async () => {
        const turn = ++asked.current;
        const result = await window.electronAPI?.onDeviceStatus?.().catch(() => null);
        // Only the latest answer counts: a slow one must not undo a newer state.
        if (!alive.current || turn !== asked.current) return;
        if (result?.success) setStatus({ enabled: result.enabled, items: result.items });
        setLoadFailed(!result?.success);
    }, []);

    useEffect(() => {
        alive.current = true;
        void load();
        const refresh = () => { void load(); };
        const offChanged = window.electronAPI?.onOnDeviceChanged?.(refresh);
        const offCredentials = window.electronAPI?.onCredentialsChanged?.(refresh);
        // Ollama started, or a model installed, in another window.
        window.addEventListener('focus', refresh);
        return () => {
            alive.current = false;
            offChanged?.();
            offCredentials?.();
            window.removeEventListener('focus', refresh);
        };
    }, [load]);

    // The index is chosen again in the background: look until it has settled.
    const settling = status?.enabled === true && status.items.some((i) => i.state === 'search_changing');
    useEffect(() => {
        if (!settling) return;
        const timer = setInterval(() => { void load(); }, 3000);
        return () => clearInterval(timer);
    }, [settling, load]);

    const run = async (what: 'switch' | OnDeviceArea, call: () => Promise<{ success: boolean; error?: string } | null | undefined> | undefined) => {
        if (busy) return;
        setBusy(what);
        setError(null);
        const result = await Promise.resolve(call()).catch(() => null);
        if (!alive.current) return;
        if (!result?.success || result.error) setError(ERRORS[result?.error ?? ''] ?? FAILED);
        await load();
        if (alive.current) setBusy(null);
    };

    const enabled = status?.enabled === true;
    return (
        <section aria-label={t('Keep everything on this computer')} className={`${SETTINGS_CARD} mb-4 pb-1`} data-testid="on-device-card">
            <SettingsRow
                icon={busy === 'switch' ? <Loader2 size={20} className="animate-spin motion-reduce:animate-none" /> : <Laptop size={20} />}
                title={t('Keep everything on this computer')}
                description={t('Audio, transcripts, questions, screenshots, documents and searches never leave this computer. Only models that run here are used. Your keys and choices are kept, and come back when you turn this off.')}
                control={
                    <SettingsSwitch
                        checked={enabled}
                        label={t('Keep everything on this computer')}
                        disabled={!status || busy !== null}
                        onChange={() => { void run('switch', () => window.electronAPI?.onDeviceSetEnabled?.(!enabled)); }}
                    />
                }
            >
                {error && <SettingsNotice tone={tones.danger} icon={<AlertCircle size={14} />} alert shakeKey={error}>{t(error)}</SettingsNotice>}
                {loadFailed && !status && (
                    <SettingsNotice tone={tones.danger} icon={<AlertCircle size={14} />} alert shakeKey="load">
                        {t('This could not be read.')}{' '}
                        <button type="button" className="underline" onClick={() => { void load(); }}>{t('Try again')}</button>
                    </SettingsNotice>
                )}
                {status && (
                    <>
                        <ul className="space-y-2 pb-3" aria-label={enabled ? t('What is kept here') : t('What would change')}>
                            {status.items.map((item) => {
                                const tab = SETTINGS_TAB[item.area];
                                return (
                                    <li key={item.area} className="flex items-start gap-2.5 text-xs">
                                        <span className={`mt-px shrink-0 ${item.ok ? tones.text.ok : tones.text.warn}`}>
                                            {item.ok ? <CheckCircle2 size={14} aria-hidden="true" /> : <AlertCircle size={14} aria-hidden="true" />}
                                            <span className="sr-only">{item.ok ? t('Ready') : t('Needs your attention')}</span>
                                        </span>
                                        <span className="min-w-0 flex-1 text-text-secondary [overflow-wrap:anywhere]">
                                            <span className="font-medium text-text-primary">{t(AREA_LABEL[item.area])}</span>{' '}
                                            {describe(item, enabled, t)}
                                        </span>
                                        {item.fix && (
                                            <button
                                                type="button"
                                                className={SETTINGS_BTN}
                                                disabled={busy !== null}
                                                onClick={() => { const fix = item.fix!; void run(item.area, () => window.electronAPI?.onDeviceFix?.(fix.id, fix.name)); }}
                                            >
                                                {busy === item.area && <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                                                {item.fix.id === 'start-ollama' ? t('Start') : t('Use')} {item.fix.name}
                                            </button>
                                        )}
                                        {!item.ok && !item.fix && tab && (
                                            <button type="button" className={SETTINGS_BTN} onClick={() => onOpenTab(tab)}>{t('Open settings')}</button>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                        <p className="pb-3 text-xs text-text-secondary">
                            {t('Still allowed, because they carry nothing from your meetings: app updates, model downloads, plan and licence checks, and reading your connected calendar. After you turn this off, meetings from this time can be sent again like any other.')}
                        </p>
                    </>
                )}
            </SettingsRow>
        </section>
    );
};
