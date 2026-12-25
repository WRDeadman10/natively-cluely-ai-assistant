import React, { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileUp, FolderOpen, Library, Loader2, Plus, Search, Sparkles, Trash2, TriangleAlert, Undo2 } from 'lucide-react';
import { useT } from '../../../i18n';
import type { AnswerBankTopic } from '../../../types/electron';
import {
    SETTINGS_BTN,
    SETTINGS_BTN_BASE,
    SETTINGS_CARD,
    SETTINGS_FIELD_LABEL,
    SETTINGS_INPUT,
    SettingsNotice,
    SettingsRow,
    SettingsSectionHeading,
    useSettingsTones,
} from '../SettingsRow';
import { SettingsToggle } from '../SettingsToggle';

// Settings > Interview > Answer bank (electron/services/answerBank): the topics
// in answer-bank.json. Main owns the file, its checks and its backups; a save
// names the version it was opened on, and one that fails leaves the typed text.

// As in bankCore.ts, which decides.
const MAX_ASK = 12;
const MAX_POINTS = 8;
const MAX_TEXT = 300;

interface Fields { group: string; topic: string; ask: string; points: string }
interface Form extends Fields { id: string | null; revision: string; /** The topic as it was read, to tell whether the file changed it. */ base: string }
interface Draft extends Fields { key: string; section: string; /** The points before "Shorten with AI". */ before?: string; addedNumbers?: string[] }
interface Bank { revision: string; topics: AnswerBankTopic[]; skipped: number }
type Message = { tone: 'ok' | 'warn' | 'danger'; text: string } | null;

/** Text being written survives a look at another settings page. This window's memory only. */
const kept = new Map<string, unknown>();
function useKept<T>(name: string, initial: T) {
    const [value, setValue] = useState<T>(() => (kept.has(name) ? kept.get(name) as T : initial));
    useEffect(() => { kept.set(name, value); }, [name, value]);
    return [value, setValue] as const;
}

const toLines = (text: string): string[] => text.split('\n').map((l) => l.replace(/^\s*[-*•]\s+/, '').trim()).filter(Boolean);
const toTopic = (f: Fields) => ({ group: f.group, topic: f.topic, ask: toLines(f.ask), points: toLines(f.points) });
const sameQuestion = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const fill = (text: string, values: Record<string, string | number>): string => text.replace(/\{(\w+)\}/g, (whole, name) => String(values[name] ?? whole));

function useErrorText(): (code?: string) => string {
    const t = useT();
    return (code) => {
        switch (code) {
            case 'file_locked': return t('The file is in use by another program, or is read-only. Close it there and try again.');
            case 'file_damaged': return t('answer-bank.json is damaged, so nothing was changed in it. Fix it in a text editor, or put back a copy from the answer-bank-backups folder beside it.');
            case 'file_too_big': return t('The file would be over 2 MB. Nothing was saved.');
            case 'not_found': return t('This topic is no longer in the file.');
            case 'bank_full': return t('The answer bank is full. It holds 500 topics.');
            case 'topic_has_more': return t('The file holds more in this topic than the app can show, and saving here would delete it. Use Show file to change it.');
            case 'no_question': return t('Add at least one way this is asked.');
            case 'no_points': return t('Add at least one point.');
            case 'too_many_questions': return t('A topic holds at most 12 ways to ask. Remove some.');
            case 'too_many_points': return t('A topic holds at most 8 points. Remove or join some.');
            case 'text_too_long': return t('A line can hold at most 300 characters, and a name 80. Shorten the long ones.');
            case 'backup_failed': return t('A backup copy could not be made, so nothing was saved. Try again.');
            case 'disk_full': return t('The disk is full. Nothing was saved.');
            case 'unsupported_file': return t('Choose a PDF, Word (.docx), Markdown or text file.');
            case 'document_too_big': return t('That document is over 20 MB. Split it and import the parts.');
            case 'document_locked': return t('That document is in use by another program. Close it there and try again.');
            case 'document_unreadable': return t('That document could not be read. It may be damaged or protected by a password.');
            case 'nothing_found': return t('No topics were found. The document needs headings or questions with text under them. A scanned PDF has no text to read.');
            case 'too_long_to_shorten': return t('This draft is too long to shorten in one go. Remove some of its text first.');
            case 'profile_withheld': return t('Your privacy settings keep profile text away from cloud models. Choose a local model, or shorten it yourself.');
            case 'ai_timeout': return t('The AI model took too long. Your text is unchanged.');
            case 'ai_failed': return t('The AI model could not be reached. Check it in AI Providers. Your text is unchanged.');
            case 'ai_unusable': return t('The AI model gave no usable points. Your text is unchanged.');
            default: return t('Something went wrong. Nothing was changed. Try again.');
        }
    };
}

const Notice: React.FC<{ message: Message }> = ({ message }) => {
    const tones = useSettingsTones();
    if (!message) return null;
    return message.tone === 'ok'
        ? <p role="status" className={`text-xs ${tones.text.ok}`}>{message.text}</p>
        : <SettingsNotice className="" tone={tones[message.tone]} icon={<TriangleAlert size={14} />} alert shakeKey={message.text}>{message.text}</SettingsNotice>;
};

/** The four fields of a topic, for the editor and for a draft. */
const TopicFields: React.FC<{ value: Fields; groups: string[]; disabled: boolean; autoFocus?: boolean; onChange: (change: Partial<Fields>) => void }> = ({ value, groups, disabled, autoFocus, onChange }) => {
    const t = useT();
    const tones = useSettingsTones();
    const id = useId();
    const list = (name: 'ask' | 'points', label: string, hint: string, max: number, rows: number) => {
        const lines = toLines(value[name]);
        const long = lines.filter((l) => l.length > MAX_TEXT).length;
        const over = lines.length > max || long > 0;
        return (
            <div>
                <div className="flex items-baseline justify-between gap-3 mb-1.5">
                    <label htmlFor={`${id}-${name}`} className={SETTINGS_FIELD_LABEL}>{label}</label>
                    <span id={`${id}-${name}-count`} className={`text-[11px] tabular-nums ${over ? tones.text.danger : 'text-text-secondary'}`}>
                        {long > 0 && `${fill(t('{count} over 300 characters'), { count: long })} · `}{lines.length}/{max}
                    </span>
                </div>
                <textarea
                    id={`${id}-${name}`}
                    aria-describedby={`${id}-${name}-count ${id}-${name}-hint`}
                    aria-invalid={over || undefined}
                    className={`${SETTINGS_INPUT} resize-y leading-relaxed`}
                    rows={rows}
                    value={value[name]}
                    disabled={disabled}
                    onChange={(e) => onChange({ [name]: e.target.value })}
                />
                <p id={`${id}-${name}-hint`} className="mt-1 text-[11px] text-text-secondary">{hint}</p>
            </div>
        );
    };
    return (
        <div className="space-y-3">
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
                <div>
                    <label htmlFor={`${id}-group`} className={`${SETTINGS_FIELD_LABEL} mb-1.5`}>{t('Group')}</label>
                    <input id={`${id}-group`} list={`${id}-groups`} className={SETTINGS_INPUT} value={value.group} maxLength={80} placeholder={t('One word')} disabled={disabled} onChange={(e) => onChange({ group: e.target.value })} />
                    <datalist id={`${id}-groups`}>{groups.map((g) => <option key={g} value={g} />)}</datalist>
                </div>
                <div>
                    <label htmlFor={`${id}-topic`} className={`${SETTINGS_FIELD_LABEL} mb-1.5`}>{t('Topic')}</label>
                    <input id={`${id}-topic`} autoFocus={autoFocus} className={SETTINGS_INPUT} value={value.topic} maxLength={80} placeholder={t('Named after the first question when empty')} disabled={disabled} onChange={(e) => onChange({ topic: e.target.value })} />
                </div>
            </div>
            {list('ask', t('Ways this is asked'), t('One per line. The first one names the topic for the AI.'), MAX_ASK, 4)}
            {list('points', t('Points'), t('One per line, most important first. Only what is true: answers are built from these.'), MAX_POINTS, 6)}
        </div>
    );
};

const TopicList: React.FC<{ topics: AnswerBankTopic[]; onOpen: (topic: AnswerBankTopic) => void }> = React.memo(({ topics, onOpen }) => {
    const t = useT();
    return (
        <ul className="max-h-[360px] overflow-y-auto divide-y divide-border-subtle" aria-label={t('Topics')}>
            {topics.map((topic) => (
                // Rows off screen cost nothing to lay out: the list holds up to 500.
                <li key={topic.id} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 54px' }}>
                    <button
                        type="button"
                        id={`answer-bank-${topic.id}`}
                        onClick={() => onOpen(topic)}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-bg-elevated focus-visible:bg-bg-elevated focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent-primary transition-colors"
                    >
                        <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium text-text-primary">
                                {topic.topic}{topic.group && <span className="ml-2 font-normal text-text-secondary">{topic.group}</span>}
                            </span>
                            <span className="block truncate text-xs text-text-secondary">{topic.ask[0]}</span>
                        </span>
                        <span className="shrink-0 text-[11px] tabular-nums text-text-secondary">
                            {fill(t('{ask} ways to ask, {points} points'), { ask: topic.ask.length, points: topic.points.length })}
                        </span>
                        <ChevronRight size={14} className="shrink-0 text-text-tertiary" aria-hidden="true" />
                    </button>
                </li>
            ))}
        </ul>
    );
});
TopicList.displayName = 'TopicList';

/** Which topics a question would get, with the score each one needs. */
const TryQuestion: React.FC<{ topics: AnswerBankTopic[]; enabled: boolean }> = ({ topics, enabled }) => {
    const t = useT();
    const tones = useSettingsTones();
    const id = useId();
    const [question, setQuestion] = useState('');
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<Awaited<ReturnType<typeof window.electronAPI.answerBankTry>> | null>(null);
    const run = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!question.trim() || busy) return;
        setBusy(true);
        setResult(await window.electronAPI.answerBankTry(question).catch(() => ({ success: false })));
        setBusy(false);
    };
    return (
        <form onSubmit={(e) => void run(e)} className="px-4 py-3 border-t border-border-subtle">
            <label htmlFor={id} className={`${SETTINGS_FIELD_LABEL} mb-1.5`}>{t('Test a question')}</label>
            <div className="flex gap-2">
                <input id={id} className={SETTINGS_INPUT} value={question} maxLength={600} placeholder={t('Ask it the way an interviewer would')} onChange={(e) => { setQuestion(e.target.value); setResult(null); }} />
                <button type="submit" className={SETTINGS_BTN} disabled={busy || !question.trim()}>
                    {busy && <Loader2 size={14} className="animate-spin" />}{t('Test')}
                </button>
            </div>
            <div role="status" className="text-xs text-text-secondary">
                {result && !result.success && <p className={`mt-2 ${tones.text.danger}`}>{t('The test did not run. Try again.')}</p>}
                {result?.success && (
                    <div className="mt-2 space-y-1">
                        <p>
                            {result.matches?.some((m) => m.used)
                                ? !enabled ? t('The marked topics fit, but the answer bank is switched off, so they are not sent.')
                                    : result.withheld ? t('The marked topics fit, but they are not sent: "Profile history" is off in AI Providers > Privacy, and your model does not run on this computer.')
                                        : t('The marked topics go to the AI with this question.')
                                : t('No topic fits well enough, so the AI answers without the bank.')}{' '}
                            {fill(t('A topic needs {score}.'), { score: (result.needed ?? 0).toFixed(2) })}
                        </p>
                        {result.preparing && <p>{t('Matched on words only: matching by meaning is still getting ready. Test again in a moment.')}</p>}
                        <ul>
                            {result.matches?.filter((m) => m.score > 0).map((m) => (
                                <li key={m.id} className="flex items-center gap-3 py-0.5">
                                    <span className={`w-10 tabular-nums ${m.used ? tones.text.ok : ''}`}>{m.score.toFixed(2)}</span>
                                    <span className={`min-w-0 flex-1 truncate ${m.used ? 'font-medium text-text-primary' : ''}`}>{topics.find((x) => x.id === m.id)?.topic ?? m.id}</span>
                                    {m.used && <span className={tones.text.ok}>{t('Used')}</span>}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </div>
        </form>
    );
};

export const AnswerBankSettings: React.FC = () => {
    const t = useT();
    const errorText = useErrorText();
    const tones = useSettingsTones();
    const [enabled, setEnabled] = useState(true);
    const [bank, setBank] = useState<Bank | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [form, setForm] = useKept<Form | null>('answerBank.form', null);
    const [drafts, setDrafts] = useKept<Draft[]>('answerBank.drafts', []);
    const [draftAt, setDraftAt] = useState(0);
    /** Off: the drafts wait while the list is on screen. */
    const [reviewing, setReviewing] = useState(true);
    const [message, setMessage] = useState<Message>(null);
    const [busy, setBusy] = useState<null | 'save' | 'import' | 'shorten'>(null);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [confirmDrop, setConfirmDrop] = useState(false);
    const returnTo = useRef<string | null>(null);
    /** Only the newest reading of the file reaches the screen. */
    const reading = useRef(0);

    const show = useCallback((r: { revision?: string; topics?: AnswerBankTopic[]; skipped?: number }): Bank => {
        reading.current++;
        const next = { revision: r.revision ?? '', topics: r.topics ?? [], skipped: r.skipped ?? 0 };
        setBank(next);
        setLoadError(null);
        return next;
    }, []);

    const load = useCallback(async (): Promise<Bank | null> => {
        const mine = ++reading.current;
        const r = await window.electronAPI.answerBankList().catch(() => null);
        if (mine !== reading.current) return null;
        if (r?.success) return show(r);
        setLoadError(r?.error ?? 'failed');
        return null;
    }, [show]);

    useEffect(() => {
        void load();
        window.electronAPI.answerBankStatus().then((s) => setEnabled(s.enabled)).catch(() => { });
        // Back from a text editor: the file may have changed. An open form keeps the version it was opened on.
        const onFocus = () => void load();
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [load]);

    const topics = bank?.topics;
    const groups = useMemo(() => [...new Set((topics ?? []).map((x) => x.group).filter(Boolean))].sort(), [topics]);
    const haystack = useMemo(() => (topics ?? []).map((x) => ({ topic: x, text: [x.group, x.topic, x.id, ...x.ask, ...x.points].join('\n').toLowerCase() })), [topics]);
    const askedAlready = useMemo(() => new Map((topics ?? []).flatMap((x) => x.ask.map((q) => [sameQuestion(q), x.topic] as const))), [topics]);
    const query = useDeferredValue(search);
    const shown = useMemo(() => {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        return haystack.filter((h) => words.every((w) => h.text.includes(w))).map((h) => h.topic);
    }, [haystack, query]);

    const openForm = useCallback((topic: AnswerBankTopic | null) => {
        setMessage(null);
        setConfirmDelete(false);
        setForm({
            id: topic?.id ?? null,
            revision: bank?.revision ?? '',
            base: JSON.stringify(topic),
            group: topic?.group ?? '',
            topic: topic?.topic ?? '',
            ask: topic?.ask.join('\n') ?? '',
            points: topic?.points.join('\n') ?? '',
        });
    }, [bank?.revision, setForm]);

    const closeForm = (id: string | null) => {
        setForm(null);
        setConfirmDelete(false);
        returnTo.current = id ?? '';
    };
    // Keyboard users land on the row they came from, once the list is back, not at the top of the window.
    useEffect(() => {
        if (form || busy || returnTo.current === null) return;
        (document.getElementById(`answer-bank-${returnTo.current}`) ?? document.getElementById('answer-bank-add'))?.focus();
        returnTo.current = null;
    }, [form, busy]);

    /** A new topic clashes with nothing, so one that meets a changed file is simply added to the newer one. */
    const addTopic = async (fields: Fields, revision: string) => {
        const first = await window.electronAPI.answerBankSave(revision, null, toTopic(fields)).catch(() => null);
        if (first?.error !== 'changed_on_disk') return first;
        const fresh = await load();
        return fresh ? window.electronAPI.answerBankSave(fresh.revision, null, toTopic(fields)).catch(() => null) : first;
    };

    /** The file is not the one this form was opened on: read it again, keep the text, and say what a second try does. */
    const meetChange = async (open: Form) => {
        const fresh = await load();
        if (!fresh) { setMessage({ tone: 'danger', text: t('The file changed outside the app and could not be read again. Your text is still here.') }); return; }
        const now = fresh.topics.find((x) => x.id === open.id) ?? null;
        setForm({ ...open, id: now ? open.id : null, revision: fresh.revision, base: JSON.stringify(now) });
        setConfirmDelete(false);
        setMessage({
            tone: 'warn',
            text: !now ? t('This topic was removed from the file. Save again to add your text as a new topic.')
                : JSON.stringify(now) !== open.base ? t('This topic was also changed in the file. Save again to put your text in its place; the other version stays in the backups folder.')
                    : t('The file changed outside the app and was read again. Your text is still here: save it again.'),
        });
    };

    const saveForm = async () => {
        if (!form || busy) return;
        setBusy('save');
        setMessage(null);
        const r = form.id === null ? await addTopic(form, form.revision) : await window.electronAPI.answerBankSave(form.revision, form.id, toTopic(form)).catch(() => null);
        if (r?.success) {
            show(r);
            closeForm(r.id ?? form.id);
            setMessage({ tone: 'ok', text: t('Saved.') });
        } else if (r?.error === 'changed_on_disk') {
            await meetChange(form);
        } else {
            setMessage({ tone: 'danger', text: errorText(r?.error) });
        }
        setBusy(null);
    };

    const deleteForm = async () => {
        if (!form?.id || busy) return;
        setBusy('save');
        setMessage(null);
        const r = await window.electronAPI.answerBankDelete(form.revision, form.id).catch(() => null);
        if (r?.success) {
            show(r);
            closeForm(null);
            setMessage({ tone: 'ok', text: t('Deleted. The file as it was is in the answer-bank-backups folder.') });
        } else if (r?.error === 'changed_on_disk') {
            await meetChange(form);
        } else {
            setMessage({ tone: 'danger', text: errorText(r?.error) });
        }
        setBusy(null);
    };

    const importDocument = async () => {
        setBusy('import');
        setMessage(null);
        const r = await window.electronAPI.answerBankImport().catch(() => null);
        setBusy(null);
        if (r?.canceled) return;
        if (!r?.success || !r.drafts) { setMessage({ tone: 'danger', text: errorText(r?.error) }); return; }
        const found = r.drafts.map((d): Draft => ({
            key: crypto.randomUUID(),
            section: d.section,
            group: d.section.match(/[\p{L}\p{N}]+/u)?.[0]?.toLowerCase() ?? '',
            topic: d.topic,
            ask: d.ask.join('\n'),
            points: d.points.join('\n'),
        }));
        setDraftAt(drafts.length);
        setReviewing(true);
        setDrafts((all) => [...all, ...found]);
        setMessage({
            tone: r.skipped || r.over ? 'warn' : 'ok',
            text: [
                fill(t('{count} drafts found. Nothing is saved until you add it.'), { count: found.length }),
                r.skipped ? fill(t('{count} lines before the first heading or question were left out.'), { count: r.skipped }) : '',
                r.over ? fill(t('{count} more topics did not fit in one import. Split the document to get them.'), { count: r.over }) : '',
            ].filter(Boolean).join(' '),
        });
    };

    const at = Math.min(draftAt, Math.max(0, drafts.length - 1));
    const draft = reviewing ? drafts[at] as Draft | undefined : undefined;
    const changeDraft = (key: string, change: Partial<Draft>) => setDrafts((all) => all.map((d) => (d.key === key ? { ...d, ...change } : d)));
    const goTo = (index: number) => { setDraftAt(index); setMessage(null); setConfirmDrop(false); };

    const saveDraft = async () => {
        if (!draft || !bank || busy) return;
        setBusy('save');
        setMessage(null);
        const r = await addTopic(draft, bank.revision);
        if (r?.success) {
            show(r);
            setDrafts((all) => all.filter((d) => d.key !== draft.key));
            setMessage({ tone: 'ok', text: t('Added to the answer bank.') });
        } else {
            setMessage({ tone: 'danger', text: errorText(r?.error) });
        }
        setBusy(null);
    };

    const shortenDraft = async () => {
        if (!draft || busy) return;
        const { key, points } = draft;
        setBusy('shorten');
        setMessage(null);
        const r = await window.electronAPI.answerBankShorten(toLines(draft.ask), toLines(points)).catch(() => null);
        if (r?.success && r.points) changeDraft(key, { points: r.points.join('\n'), before: points, addedNumbers: r.addedNumbers });
        else setMessage({ tone: 'danger', text: errorText(r?.error) });
        setBusy(null);
    };

    const toggle = async () => {
        const next = !enabled;
        setEnabled(next);
        const r = await window.electronAPI.answerBankSetEnabled(next).catch(() => null);
        if (!r?.success) {
            setEnabled(!next);
            setMessage({ tone: 'danger', text: t("That change wasn't saved. Try again.") });
        }
    };

    const showFile = () => { void window.electronAPI.answerBankShowFile().catch(() => setMessage({ tone: 'danger', text: errorText() })); };
    const working = busy !== null;
    const twin = draft && toLines(draft.ask).map((q) => askedAlready.get(sameQuestion(q))).find(Boolean);
    // Settings closes on an Escape that reaches the window; text is being written here.
    const holdEscape = (e: React.KeyboardEvent) => { if (e.key === 'Escape') e.stopPropagation(); };
    const cut = form?.id ? topics?.find((x) => x.id === form.id)?.cut : false;

    return (
        <section>
            <SettingsSectionHeading title={t('Answer bank')} subtitle={t('Your own points for likely questions. Kept in a file on this computer and matched here; the points that fit go to your AI model with the question.')} />
            <div className={SETTINGS_CARD}>
                <SettingsRow
                    icon={<Library size={20} />}
                    title={t('Use the answer bank')}
                    description={loadError ? t('The file could not be read.') : !bank ? t('Reading the file…')
                        : bank.topics.length ? fill(t('{count} topics'), { count: bank.topics.length }) : t('Empty. Add a topic, or import a document you already have.')}
                    control={<SettingsToggle checked={enabled} label={t('Use the answer bank')} onChange={() => void toggle()} className={enabled ? 'bg-accent-primary border border-transparent' : 'bg-bg-toggle-switch border border-border-muted'} />}
                />

                {loadError && (
                    <div className="px-4 pb-4 space-y-3">
                        <Notice message={{ tone: 'danger', text: errorText(loadError) }} />
                        <div className="flex gap-2">
                            <button type="button" className={SETTINGS_BTN} onClick={() => void load()}>{t('Try again')}</button>
                            <button type="button" className={SETTINGS_BTN} onClick={showFile}><FolderOpen size={14} />{t('Show file')}</button>
                        </div>
                    </div>
                )}

                {bank && !loadError && form && (
                    <form className="px-4 pb-4 space-y-4" onKeyDown={holdEscape} onSubmit={(e) => { e.preventDefault(); void saveForm(); }} aria-label={form.id ? t('Edit topic') : t('New topic')}>
                        <h4 className="settings-title text-text-primary">{form.id ? t('Edit topic') : t('New topic')}</h4>
                        {cut && <Notice message={{ tone: 'warn', text: errorText('topic_has_more') }} />}
                        <TopicFields key={form.id ?? 'new'} value={form} groups={groups} disabled={busy === 'save' || !!cut} autoFocus onChange={(change) => setForm((f) => f && { ...f, ...change })} />
                        <Notice message={message} />
                        {confirmDelete ? (
                            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Delete this topic?')}>
                                <span className="mr-1 text-xs text-text-secondary">{t('Delete this topic?')}</span>
                                <button autoFocus type="button" className={SETTINGS_BTN} disabled={working} onClick={() => setConfirmDelete(false)}>{t('Keep it')}</button>
                                <button type="button" className={`${SETTINGS_BTN_BASE} hover:bg-red-500/15 ${tones.danger}`} disabled={working} onClick={() => void deleteForm()}><Trash2 size={14} />{t('Delete')}</button>
                            </div>
                        ) : (
                            <div className="flex flex-wrap items-center gap-2">
                                <button type="submit" className={SETTINGS_BTN} disabled={working || !!cut}>{busy === 'save' && <Loader2 size={14} className="animate-spin" />}{t('Save')}</button>
                                <button type="button" className={SETTINGS_BTN} disabled={working} onClick={() => { closeForm(form.id); setMessage(null); }}>{t('Cancel')}</button>
                                {cut && <button type="button" className={SETTINGS_BTN} onClick={showFile}><FolderOpen size={14} />{t('Show file')}</button>}
                                {form.id && <button type="button" className={`${SETTINGS_BTN} ml-auto`} disabled={working} onClick={() => setConfirmDelete(true)}><Trash2 size={14} />{t('Delete')}</button>}
                            </div>
                        )}
                    </form>
                )}

                {bank && !loadError && !form && draft && (
                    <div className="px-4 pb-4 space-y-4" onKeyDown={holdEscape}>
                        <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <h4 className="settings-title text-text-primary">{fill(t('Draft {at} of {count}'), { at: at + 1, count: drafts.length })}</h4>
                                {draft.section && <p className="truncate text-xs text-text-secondary">{fill(t('From "{section}"'), { section: draft.section })}</p>}
                            </div>
                            <div className="flex gap-2">
                                <button type="button" className={SETTINGS_BTN} aria-label={t('Previous draft')} disabled={working || at === 0} onClick={() => goTo(at - 1)}><ChevronLeft size={14} /></button>
                                <button type="button" className={SETTINGS_BTN} aria-label={t('Next draft')} disabled={working || at >= drafts.length - 1} onClick={() => goTo(at + 1)}><ChevronRight size={14} /></button>
                            </div>
                        </div>
                        {twin && <Notice message={{ tone: 'warn', text: fill(t('The bank already has this question, under "{topic}".'), { topic: twin }) }} />}
                        <TopicFields key={draft.key} value={draft} groups={groups} disabled={working} onChange={(change) => changeDraft(draft.key, change)} />
                        {!!draft.addedNumbers?.length && (
                            <Notice message={{ tone: 'warn', text: fill(t('Check these numbers, which your text does not have: {numbers}'), { numbers: draft.addedNumbers.join(', ') }) }} />
                        )}
                        <Notice message={message} />
                        <div className="flex flex-wrap items-center gap-2">
                            <button type="button" className={SETTINGS_BTN} disabled={working} onClick={() => void saveDraft()}>{busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}{t('Add to the bank')}</button>
                            <button type="button" className={SETTINGS_BTN} disabled={working} onClick={() => { setDrafts((all) => all.filter((d) => d.key !== draft.key)); setMessage(null); }}>{t('Leave out')}</button>
                            <button type="button" className={SETTINGS_BTN} disabled={working} title={t('Sends this draft to your selected AI model')} onClick={() => void shortenDraft()}>
                                {busy === 'shorten' ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}{busy === 'shorten' ? t('Shortening…') : t('Shorten with AI')}
                            </button>
                            {draft.before !== undefined && (
                                <button type="button" className={SETTINGS_BTN} disabled={working} onClick={() => changeDraft(draft.key, { points: draft.before, before: undefined, addedNumbers: undefined })}><Undo2 size={14} />{t('Put my text back')}</button>
                            )}
                            <div className="ml-auto flex items-center gap-2" role="group" aria-label={t('All drafts')}>
                                {confirmDrop ? (
                                    <>
                                        <button autoFocus type="button" className={SETTINGS_BTN} disabled={working} onClick={() => setConfirmDrop(false)}>{t('Keep them')}</button>
                                        <button type="button" className={`${SETTINGS_BTN_BASE} hover:bg-red-500/15 ${tones.danger}`} disabled={working} onClick={() => { setDrafts([]); setConfirmDrop(false); setMessage(null); }}>{fill(t('Leave out all {count}'), { count: drafts.length })}</button>
                                    </>
                                ) : (
                                    <>
                                        {drafts.length > 1 && <button type="button" className={SETTINGS_BTN} disabled={working} onClick={() => setConfirmDrop(true)}>{t('Leave out all')}</button>}
                                        <button type="button" className={SETTINGS_BTN} disabled={working} onClick={() => { setReviewing(false); setMessage(null); }}>{t('Later')}</button>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {bank && !loadError && !form && !draft && (
                    <>
                        <div className="px-4 pb-3 space-y-3">
                            <div className="flex flex-wrap items-center gap-2">
                                <button id="answer-bank-add" type="button" className={SETTINGS_BTN} disabled={working} onClick={() => openForm(null)}><Plus size={14} />{t('Add topic')}</button>
                                <button type="button" className={SETTINGS_BTN} disabled={working} onClick={() => void importDocument()}>
                                    {busy === 'import' ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />}{busy === 'import' ? t('Reading the document…') : t('Import a document')}
                                </button>
                                {drafts.length > 0 && <button type="button" className={SETTINGS_BTN} disabled={working} onClick={() => { setReviewing(true); setMessage(null); }}>{fill(t('Review drafts ({count})'), { count: drafts.length })}</button>}
                                {/* '' is a bank that has no file yet: there is nothing to show. */}
                                {bank.revision && <button type="button" className={SETTINGS_BTN} onClick={showFile}><FolderOpen size={14} />{t('Show file')}</button>}
                            </div>
                            <Notice message={message} />
                            {bank.skipped > 0 && <p className="text-xs text-text-secondary">{fill(t('Entries in the file that are not used: {count}. They have no name, question or points, repeat a name, or are past the limit of 500. They stay in the file.'), { count: bank.skipped })}</p>}
                            {bank.topics.length > 0 && (
                                <div className="relative">
                                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary pointer-events-none" aria-hidden="true" />
                                    <input type="search" className={`${SETTINGS_INPUT} pl-8`} value={search} placeholder={t('Search topics, questions and points')} aria-label={t('Search topics, questions and points')} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (search) holdEscape(e); }} />
                                </div>
                            )}
                        </div>
                        {bank.topics.length > 0 && (
                            <>
                                <div className="border-t border-border-subtle">
                                    {shown.length ? <TopicList topics={shown} onOpen={openForm} /> : <p role="status" className="px-4 py-6 text-center text-xs text-text-secondary">{t('No topic has these words.')}</p>}
                                </div>
                                <TryQuestion topics={bank.topics} enabled={enabled} />
                            </>
                        )}
                    </>
                )}
            </div>
        </section>
    );
};
