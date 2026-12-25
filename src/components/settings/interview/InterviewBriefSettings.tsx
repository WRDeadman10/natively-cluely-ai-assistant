import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, Briefcase, Copy, FileUp, Info, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useT } from '../../../i18n';
import type { InterviewBriefEntry, InterviewBriefField, InterviewBriefList } from '../../../types/interviewBrief';
import { useConfirmDialog } from '../../ui/ConfirmDialog';
import { SETTINGS_BTN, SETTINGS_CARD, SETTINGS_FIELD_LABEL, SETTINGS_INPUT, SettingsNotice, SettingsRow, useSettingsTones } from '../SettingsRow';

// Settings > Interview: what the user prepares for each interview
// (electron/services/interviewBrief). The active brief goes with every answer.
// Text is saved only by Save, and nothing typed is ever dropped by a failed
// save, a closed Settings window or a switch to another brief.

type Draft = Omit<InterviewBriefEntry, 'id'> & { id: string };
interface Editing {
    draft: Draft;
    /** What the draft started from; null for a brief that is not saved yet. */
    saved: Draft | null;
}

const EMPTY: Draft = { id: '', label: '', company: '', role: '', jobDescription: '', resumeFacts: '', instructions: '' };
const FIELDS: InterviewBriefField[] = ['label', 'company', 'role', 'jobDescription', 'resumeFacts', 'instructions'];

/** An unfinished edit outlives the pane: Escape closes Settings, and another tab unmounts this card. In memory only. */
let keptEdit: Editing | null = null;

const isDirty = (edit: Editing | null): boolean =>
    !!edit && FIELDS.some((f) => edit.draft[f] !== (edit.saved ?? EMPTY)[f]);

const LONG_FIELDS: Array<{ field: 'resumeFacts' | 'jobDescription' | 'instructions'; label: string; hint: string; rows: number }> = [
    { field: 'resumeFacts', label: 'Facts about you', hint: 'Your jobs, projects, skills and numbers. Answers about you use only what is written here and in your skills.', rows: 8 },
    { field: 'jobDescription', label: 'Job description', hint: 'Paste the posting. It helps pick which of your facts to mention, and is never treated as something you have done.', rows: 6 },
    { field: 'instructions', label: 'Instructions for this interview', hint: 'For example: "Mention my move to Berlin only if they ask" or "Say Unity, not Unity3D".', rows: 3 },
];

const ERRORS: Record<string, string> = {
    too_long: 'A field is over its limit. Shorten it and save again.',
    empty: 'Write something first.',
    too_many: 'You have reached the most briefs you can keep. Delete one first.',
    not_found: 'That brief is no longer there.',
    unsupported: 'That file type cannot be read. Choose a PDF, Word (.docx) or text file.',
    too_large: 'That file is too large. The limit is 20 MB.',
    no_text: 'No text was found in that file. A scanned document has to be typed or pasted.',
    unreadable: 'That file could not be read. It may be damaged, protected or open in another app.',
    busy: 'A file window is already open.',
};

const ICON_BTN = 'rounded-md p-1.5 text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary disabled:opacity-40';

export const InterviewBriefSettings: React.FC = () => {
    const t = useT();
    const tones = useSettingsTones();
    const uid = useId();
    const { confirm: askFirst, dialog } = useConfirmDialog();
    const [list, setList] = useState<InterviewBriefList | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [edit, setEditState] = useState<Editing | null>(keptEdit);
    const [restored, setRestored] = useState(() => isDirty(keptEdit));
    const [busy, setBusy] = useState(false);
    const [importing, setImporting] = useState<InterviewBriefField | null>(null);
    /** `where` puts a message beside what caused it. */
    const [message, setMessage] = useState<{ where: 'list' | 'form' | InterviewBriefField; text: string; ok?: boolean } | null>(null);
    const firstField = useRef<HTMLInputElement>(null);
    const alive = useRef(true);
    /** Counts the forms opened: a file still being read belongs to the one it was picked for. */
    const opened = useRef(0);

    const setEdit = (next: Editing | null) => {
        keptEdit = next;
        setEditState(next);
    };

    const load = useCallback(async () => {
        const res = await window.electronAPI?.interviewBriefList?.().catch(() => null);
        if (!alive.current) return;
        if (res?.limits) setList(res);
        setLoadFailed(!res?.success);
    }, []);

    useEffect(() => {
        alive.current = true;
        void load();
        return () => { alive.current = false; };
    }, [load]);

    const say = (code: string | undefined, fallback: string): string => t((code && ERRORS[code]) || fallback);
    const nameOf = (b: InterviewBriefEntry): string => b.label || [b.role, b.company].filter(Boolean).join(', ') || t('Untitled brief');

    /** True when the open edit may go: nothing to lose, or the user said so. */
    const mayLeaveEdit = async (): Promise<boolean> => !isDirty(edit) || askFirst({
        title: t('Discard your changes?'),
        description: t('What you typed in this brief has not been saved.'),
        confirmLabel: t('Discard'),
        cancelLabel: t('Keep editing'),
    });

    const open = async (next: Editing) => {
        if (!(await mayLeaveEdit())) return;
        opened.current++;
        setMessage(null);
        setRestored(false);
        setEdit(next);
        requestAnimationFrame(() => firstField.current?.focus());
    };

    const close = async () => {
        if (!(await mayLeaveEdit())) return;
        setMessage(null);
        setRestored(false);
        setEdit(null);
    };

    const change = (field: InterviewBriefField, value: string) => {
        if (!edit) return;
        setEdit({ ...edit, draft: { ...edit.draft, [field]: value } });
        if (message && message.where !== 'list') setMessage(null);
    };

    const save = async () => {
        if (!edit || busy) return;
        setBusy(true);
        setMessage(null);
        const { id, ...text } = edit.draft;
        const res = await window.electronAPI?.interviewBriefSave?.(id ? { id, ...text } : text).catch(() => null);
        // Closed while saving: the kept edit must still go, or it would come back as unsaved.
        if (res?.success) keptEdit = null;
        if (!alive.current) return;
        setBusy(false);
        if (!res?.success) {
            setMessage({ where: 'form', text: say(res?.error, "Couldn't save the brief. Your text is still here. Please try again.") });
            return;
        }
        setEdit(null);
        setRestored(false);
        setMessage({ where: 'list', text: t('Saved.'), ok: true });
        await load();
    };

    const remove = async (brief: InterviewBriefEntry) => {
        const ok = await askFirst({
            title: t('Delete this brief?'),
            description: `${nameOf(brief)}. ${t('This cannot be undone.')}`,
            confirmLabel: t('Delete'),
        });
        if (!ok) return;
        const res = await window.electronAPI?.interviewBriefRemove?.(brief.id).catch(() => null);
        if (!alive.current) return;
        if (!res?.success) {
            setMessage({ where: 'list', text: say(res?.error, "Couldn't delete the brief. Please try again.") });
        } else {
            setMessage(null);
            if (keptEdit?.draft.id === brief.id) setEdit(null);
        }
        await load();
    };

    const pick = async (id: string | null) => {
        if (!list || id === list.activeId) return;
        const previous = list.activeId;
        setList({ ...list, activeId: id }); // Optimistic
        setMessage(null);
        const res = await window.electronAPI?.interviewBriefSetActive?.(id).catch(() => null);
        if (!alive.current || res?.success) return;
        setList((now) => (now ? { ...now, activeId: previous } : now));
        setMessage({ where: 'list', text: say(res?.error, "Couldn't change the active brief. Please try again.") });
    };

    const importInto = async (field: InterviewBriefField) => {
        if (importing) return;
        setImporting(field);
        setMessage(null);
        const form = opened.current;
        const res = await window.electronAPI?.interviewBriefImportText?.().catch(() => null);
        if (!alive.current) return;
        setImporting(null);
        if (res?.canceled || form !== opened.current) return;
        if (!res?.success || !res.text) {
            setMessage({ where: field, text: say(res?.error, 'That file could not be read. It may be damaged, protected or open in another app.') });
            return;
        }
        // Read again: the user may have typed while the file was read. What is there stays, the file goes after it.
        const now = keptEdit;
        if (!now) return;
        const before = now.draft[field].trimEnd();
        setEdit({ ...now, draft: { ...now.draft, [field]: before ? `${before}\n\n${res.text}` : res.text } });
        setMessage(res.cut ? { where: field, text: t('The file is very long, so only its start was added.') } : null);
    };

    if (!list) {
        return loadFailed ? (
            <div className={SETTINGS_CARD}>
                <SettingsRow
                    icon={<Briefcase size={20} />}
                    title={t('Interview brief')}
                    description={<span role="alert">{t("Your briefs couldn't be loaded.")}</span>}
                    control={<button type="button" className={SETTINGS_BTN} onClick={() => { void load(); }}>{t('Try again')}</button>}
                />
            </div>
        ) : null;
    }

    const { briefs, activeId, limits } = list;
    const active = briefs.find((b) => b.id === activeId);
    const full = briefs.length >= list.maxBriefs;
    const over = edit ? FIELDS.filter((f) => edit.draft[f].trim().length > limits[f]) : [];
    const blank = !edit || FIELDS.every((f) => !edit.draft[f].trim());

    const messageFor = (where: string) => (message?.where === where ? (
        <p role={message.ok ? 'status' : 'alert'} className={`text-xs ${message.ok ? tones.text.ok : tones.text.danger}`}>{message.text}</p>
    ) : null);

    const counter = (field: InterviewBriefField, always: boolean) => {
        const used = edit?.draft[field].trim().length ?? 0;
        const tooLong = used > limits[field];
        if (!always && used < limits[field] * 0.8) return null;
        return (
            <span id={`${uid}-${field}-count`} className={`text-xs tabular-nums ${tooLong ? tones.text.danger : 'text-text-secondary'}`}>
                {used.toLocaleString()} / {limits[field].toLocaleString()}{tooLong ? ` ${t('(too long)')}` : ''}
            </span>
        );
    };

    const shortInput = (field: 'label' | 'company' | 'role', label: string, placeholder: string) => (
        <div className="min-w-0 flex-1 basis-40 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
                <label htmlFor={`${uid}-${field}`} className={SETTINGS_FIELD_LABEL}>{t(label)}</label>
                {counter(field, false)}
            </div>
            <input
                ref={field === 'label' ? firstField : undefined}
                id={`${uid}-${field}`}
                type="text"
                value={edit?.draft[field] ?? ''}
                placeholder={t(placeholder)}
                aria-invalid={over.includes(field)}
                onChange={(e) => change(field, e.target.value)}
                disabled={busy}
                className={SETTINGS_INPUT}
            />
        </div>
    );

    return (
        <div className={SETTINGS_CARD}>
            <SettingsRow
                icon={<Briefcase size={20} />}
                title={t('Interview brief')}
                description={t('The company, the job, your facts and your instructions for one interview. The active brief goes to your AI model with every answer.')}
                control={(
                    <button type="button" className={SETTINGS_BTN} disabled={full || busy} onClick={() => { void open({ draft: EMPTY, saved: null }); }}>
                        <Plus size={14} aria-hidden="true" /> {t('New brief')}
                    </button>
                )}
            />
            <div className="space-y-3 px-4 pb-4">
                {loadFailed && (
                    <SettingsNotice tone={tones.danger} icon={<AlertCircle size={14} />} alert className="">
                        {t("Your briefs file couldn't be read just now, so changes can't be saved. Close any app that has it open, then try again.")}{' '}
                        <button type="button" className="underline" onClick={() => { void load(); }}>{t('Try again')}</button>
                    </SettingsNotice>
                )}
                {full && <p className="text-xs text-text-secondary">{t(ERRORS.too_many)}</p>}

                {briefs.length > 0 && (
                    <fieldset className="space-y-1">
                        <legend className={`${SETTINGS_FIELD_LABEL} mb-1.5`}>{t('Active brief')}</legend>
                        <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-xs text-text-primary hover:bg-bg-elevated">
                            <input type="radio" name={`${uid}-active`} checked={activeId === null} onChange={() => { void pick(null); }} className="accent-[var(--accent-primary)]" />
                            {t('None')}
                        </label>
                        {briefs.map((b) => (
                            <div key={b.id} className="flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-bg-elevated">
                                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-xs text-text-primary">
                                    <input type="radio" name={`${uid}-active`} checked={activeId === b.id} onChange={() => { void pick(b.id); }} className="shrink-0 accent-[var(--accent-primary)]" />
                                    <span className="min-w-0">
                                        <span className="block truncate font-medium">{nameOf(b)}</span>
                                        {b.label && (b.role || b.company) && (
                                            <span className="block truncate text-text-secondary">{[b.role, b.company].filter(Boolean).join(', ')}</span>
                                        )}
                                    </span>
                                </label>
                                <button type="button" className={ICON_BTN} disabled={busy} title={t('Edit')} aria-label={`${t('Edit')}: ${nameOf(b)}`} onClick={() => { void open({ draft: { ...b }, saved: { ...b } }); }}>
                                    <Pencil size={14} />
                                </button>
                                <button type="button" className={ICON_BTN} disabled={full || busy} title={t('Duplicate')} aria-label={`${t('Duplicate')}: ${nameOf(b)}`} onClick={() => { void open({ draft: { ...b, id: '', label: `${nameOf(b).slice(0, limits.label - 10)} (${t('copy')})`.slice(0, limits.label) }, saved: null }); }}>
                                    <Copy size={14} />
                                </button>
                                <button type="button" className={ICON_BTN} disabled={busy} title={t('Delete')} aria-label={`${t('Delete')}: ${nameOf(b)}`} onClick={() => { void remove(b); }}>
                                    <Trash2 size={14} />
                                </button>
                            </div>
                        ))}
                    </fieldset>
                )}
                {messageFor('list')}

                {list.resumeSkill && active?.resumeFacts && (
                    <SettingsNotice tone={tones.warn} icon={<AlertCircle size={14} />} className="">
                        {t('Your background is sent twice: in this brief and in a skill that is on for every answer. Switch the skill off in Skills, or empty the facts here:')}{' '}
                        <strong>{list.resumeSkill}</strong>
                    </SettingsNotice>
                )}

                {edit && (
                    <form
                        aria-label={edit.saved ? t('Edit brief') : t('New brief')}
                        className="space-y-4 border-t border-border-subtle pt-4"
                        onSubmit={(e) => { e.preventDefault(); if (!over.length && !blank) void save(); }}
                    >
                        {restored && <p role="status" className="text-xs text-text-secondary">{t('Your unsaved changes are still here.')}</p>}
                        <div className="flex flex-wrap gap-3">
                            {shortInput('label', 'Name', 'Second round')}
                            {shortInput('company', 'Company', 'Company name')}
                            {shortInput('role', 'Role', 'Senior developer')}
                        </div>
                        {LONG_FIELDS.map(({ field, label, hint, rows }) => (
                            <div key={field} className="space-y-1.5">
                                <div className="flex items-end justify-between gap-3">
                                    <label htmlFor={`${uid}-${field}`} className={SETTINGS_FIELD_LABEL}>{t(label)}</label>
                                    {field !== 'instructions' && (
                                        <button type="button" className={SETTINGS_BTN} disabled={busy || importing !== null} aria-label={`${t('Import file')}: ${t(label)}`} onClick={() => { void importInto(field); }}>
                                            {importing === field ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <FileUp size={14} aria-hidden="true" />} {t('Import file')}
                                        </button>
                                    )}
                                </div>
                                <textarea
                                    id={`${uid}-${field}`}
                                    rows={rows}
                                    value={edit.draft[field]}
                                    aria-describedby={`${uid}-${field}-hint ${uid}-${field}-count`}
                                    aria-invalid={over.includes(field)}
                                    onChange={(e) => change(field, e.target.value)}
                                    disabled={busy}
                                    className={`${SETTINGS_INPUT} resize-y leading-relaxed`}
                                />
                                <div className="flex items-start justify-between gap-3">
                                    <p id={`${uid}-${field}-hint`} className="text-xs text-text-secondary">{t(hint)}</p>
                                    <span className="shrink-0">{counter(field, true)}</span>
                                </div>
                                {messageFor(field)}
                            </div>
                        ))}
                        {over.length > 0 && <p role="alert" className={`text-xs ${tones.text.danger}`}>{t(ERRORS.too_long)}</p>}
                        {messageFor('form')}
                        <div className="flex items-center justify-end gap-2">
                            {isDirty(edit) && <span className="mr-auto text-xs text-text-secondary">{t('Not saved yet')}</span>}
                            <button type="button" className={SETTINGS_BTN} disabled={busy} onClick={() => { void close(); }}>{t('Cancel')}</button>
                            <button type="submit" className={SETTINGS_BTN} disabled={busy || blank || over.length > 0 || !isDirty(edit)}>
                                {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />} {t('Save')}
                            </button>
                        </div>
                    </form>
                )}

                <p className="flex items-start gap-2 text-xs text-text-secondary">
                    <Info size={14} className="mt-px shrink-0" aria-hidden="true" />
                    <span>{t('Kept on this computer. A model that runs anywhere else gets it only while "Profile history" is on in AI Providers > Privacy. An Ollama model on this computer gets a short version of about 3,000 characters: your instructions first, then your facts, then the job.')}</span>
                </p>
            </div>
            {dialog}
        </div>
    );
};
