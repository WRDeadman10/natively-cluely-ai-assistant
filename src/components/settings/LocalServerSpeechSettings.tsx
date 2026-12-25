import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Loader2, Server } from 'lucide-react';
import { useT } from '../../i18n';
import {
    Collapse,
    SETTINGS_BTN,
    SETTINGS_CARD,
    SETTINGS_FIELD_LABEL,
    SETTINGS_INPUT,
    SettingsMotionReady,
    SettingsNotice,
    SettingsRow,
    SwapLabel,
    useMotionReadyAfter,
    useSettingsTones,
} from './SettingsRow';

// Settings > Audio, speech provider 'local-server': the address and model name of
// a speech server the user runs on this computer (electron/audio/LocalServerSTT.ts),
// and a test of them. The same on macOS and Windows.

interface Config { url: string; model: string }
type Result = { kind: 'saved' } | { kind: 'passed'; ms: number } | { kind: 'error'; code: string } | null;

export const LocalServerSpeechSettings: React.FC = () => {
    const t = useT();
    const tones = useSettingsTones();
    /** What is saved; null until it is read, so an edit cannot be overwritten by it. */
    const [saved, setSaved] = useState<Config | null>(null);
    const [draft, setDraft] = useState<Config>({ url: '', model: '' });
    const [busy, setBusy] = useState<'save' | 'test' | null>(null);
    const [result, setResult] = useState<Result>(null);
    const ready = useMotionReadyAfter(saved !== null);
    const alive = useRef(true);

    useEffect(() => {
        alive.current = true;
        window.electronAPI.speechServerGet()
            .catch(() => null)
            .then((res) => {
                if (!alive.current) return;
                const config = { url: res?.url ?? '', model: res?.model ?? '' };
                setSaved(config);
                setDraft(config);
                if (!res?.success) setResult({ kind: 'error', code: 'not_loaded' });
            });
        return () => { alive.current = false; };
    }, []);

    /** One sentence per code of speechServer/ipc.ts: what is wrong, then what to do. */
    const errorText = (code: string): string => {
        switch (code) {
            case 'invalid_address': return t('That is not a valid address. It looks like http://127.0.0.1:8000.');
            case 'not_this_computer':
            case 'local_server_address': return t('Only a server on this computer works here. Use 127.0.0.1, localhost or [::1].');
            case 'address_has_login': return t('Leave the user name and password out of the address.');
            case 'invalid_model': return t('That model name cannot be used. Copy it from your server.');
            case 'not_loaded': return t('Your saved server could not be read. Close Settings and open it again.');
            case 'not_applied': return t('Saved, but the transcription running now could not switch to it. Start a new meeting.');
            case 'local_server_unreachable': return t('Nothing answers at this address. Start your speech server and check the port number.');
            case 'local_server_timeout': return t('The server took too long. It may still be loading its model: wait a moment and test again.');
            case 'local_server_needs_key': return t('The server asks for a key. Natively never sends it one: turn the key off in your server.');
            case 'local_server_not_found': return t('The server does not know this address or model. Check the model name, and that it offers /v1/audio/transcriptions.');
            case 'local_server_redirect': return t('The server sent the request to another address. Enter the final address here.');
            case 'local_server_rejected': return t('The server refused the request. The model name is the usual reason.');
            case 'local_server_error': return t('The server reported a fault of its own. Look at its window or log.');
            case 'local_server_bad_reply': return t('Something answers here, but it is not a speech server. Check the port number.');
            default: return t("That change wasn't saved. Try again.");
        }
    };

    const edit = (change: Partial<Config>) => {
        setDraft((d) => ({ ...d, ...change }));
        setResult(null);
    };

    const save = async () => {
        if (busy || !dirty) return;
        setBusy('save');
        setResult(null);
        const res = await window.electronAPI.speechServerSave(draft).catch(() => null);
        if (!alive.current) return;
        setBusy(null);
        // What was stored: the address in its plain form, the default for an empty field.
        if (res?.url && res.model) {
            const config = { url: res.url, model: res.model };
            setSaved(config);
            setDraft(config);
        }
        setResult(res?.success ? { kind: 'saved' } : { kind: 'error', code: res?.error ?? 'not_saved' });
    };

    const test = async () => {
        if (busy) return;
        setBusy('test');
        setResult(null);
        const res = await window.electronAPI.speechServerTest(draft).catch(() => null);
        if (!alive.current) return;
        setBusy(null);
        setResult(res?.success ? { kind: 'passed', ms: res.ms ?? 0 } : { kind: 'error', code: res?.error ?? 'local_server_error' });
    };

    const dirty = saved !== null && (draft.url.trim() !== saved.url || draft.model.trim() !== saved.model);
    const locked = saved === null || busy !== null;
    const spinner = <Loader2 size={12} className="animate-spin" aria-hidden="true" />;
    const blank = <span className="w-3" />;

    const field = (id: string, label: string, key: keyof Config, placeholder: string) => (
        <div>
            <label htmlFor={id} className={`${SETTINGS_FIELD_LABEL} mb-1.5`}>{label}</label>
            <input
                id={id}
                type="text"
                value={draft[key]}
                onChange={(e) => edit({ [key]: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save(); }}
                placeholder={placeholder}
                disabled={saved === null}
                // Not `disabled` while a save runs: that would drop the focus.
                readOnly={busy !== null}
                spellCheck={false}
                autoComplete="off"
                className={`${SETTINGS_INPUT} font-mono`}
            />
        </div>
    );

    return (
        <SettingsMotionReady.Provider value={ready}>
            <div className={`${SETTINGS_CARD} settings-swap-in`}>
                <SettingsRow
                    icon={<Server size={20} />}
                    title={t('Local speech server')}
                    description={t('Uses a speech server you run on this computer, for example on your graphics card. You install and start it yourself: any OpenAI-compatible one works, such as Speaches. Audio goes only to this computer, and no key is sent.')}
                >
                    <div className="pb-4 space-y-3">
                        {field('speech-server-url', t('Server address'), 'url', 'http://127.0.0.1:8000')}
                        {field('speech-server-model', t('Model name'), 'model', 'whisper-1')}
                        <div className="flex items-center gap-2">
                            <button type="button" onClick={() => void save()} disabled={locked || !dirty} className={SETTINGS_BTN}>
                                <SwapLabel id={busy === 'save' ? 'saving' : 'save'} sizers={[t('Save'), <span className="inline-flex items-center gap-1.5">{blank}{t('Saving...')}</span>]}>
                                    {busy === 'save' ? <span className="inline-flex items-center gap-1.5">{spinner}{t('Saving...')}</span> : t('Save')}
                                </SwapLabel>
                            </button>
                            <button type="button" onClick={() => void test()} disabled={locked} className={SETTINGS_BTN}>
                                <SwapLabel id={busy === 'test' ? 'testing' : 'test'} sizers={[t('Test'), <span className="inline-flex items-center gap-1.5">{blank}{t('Testing...')}</span>]}>
                                    {busy === 'test' ? <span className="inline-flex items-center gap-1.5">{spinner}{t('Testing...')}</span> : t('Test')}
                                </SwapLabel>
                            </button>
                        </div>
                        <p className="text-xs text-text-secondary">
                            {t('Text appears after each pause, not word by word. If the server stops during a meeting, about two minutes of speech is kept and sent when it is back.')}
                        </p>
                        <div aria-live="polite">
                            <Collapse open={result !== null}>
                                {result?.kind === 'error' ? (
                                    <SettingsNotice tone={tones.danger} icon={<AlertCircle size={14} />} alert shakeKey={result.code} className="">
                                        {errorText(result.code)}
                                    </SettingsNotice>
                                ) : result ? (
                                    <SettingsNotice tone={tones.ok} icon={<Check size={14} />} className="">
                                        {result.kind === 'saved'
                                            ? t('Saved')
                                            : t('The server took a one-second test sound and answered in {time} s. Real speech is only checked in a meeting.')
                                                .replace('{time}', (result.ms / 1000).toFixed(1))}
                                        {result.kind === 'passed' && dirty ? ` ${t('Save to use it.')}` : null}
                                    </SettingsNotice>
                                ) : null}
                            </Collapse>
                        </div>
                    </div>
                </SettingsRow>
            </div>
        </SettingsMotionReady.Provider>
    );
};
