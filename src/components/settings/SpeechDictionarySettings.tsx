import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { CornerDownLeft, Plus, SpellCheck, X } from 'lucide-react';
import { useT } from '../../i18n';
import { isListPaste, mergeEntries, pasteIntoDraft } from '../../lib/dictionaryField.mjs';
import { speechWordsGoTo, wordListIsPrompt, wordListUse } from '../../lib/speechWordList.mjs';
import type { SessionTermsState } from '../../types/sessionTerms';
import {
    Collapse,
    EASE_SMOOTH_OUT,
    Presence,
    SETTINGS_CARD,
    SettingsMotionReady,
    SettingsRow,
    useMotionReadyAfter,
    useSettingsTones,
} from './SettingsRow';

// Settings > Audio: the user's dictionary (electron/audio/userDictionary.ts).
// Names and words the transcript should spell right; the main process sends
// them to every speech provider that takes a word list. Built like the other
// Audio cards ("Follow the meeting app's mute", "Dictation"): one row with a
// tile, title and description, and under it a token field: the words sit in
// the field as chips, ahead of the text being typed. Same platform-neutral
// list on macOS and Windows.

const MAX_TERMS = 100;

/** What the card says about the words, by who does the listening (lib/speechWordList.mjs). */
function listDescription(provider: string, use: 'all' | 'some' | 'none'): { key: string; text: string } {
    if (use === 'all') return { key: 'uses', text: 'Names and words the transcript should spell right: people, companies, products.' };
    if (use === 'some') return { key: 'some', text: 'Only one of your two speech models uses these words. Whisper and Distil-Whisper do; Moonshine, Parakeet, Nemotron and Cohere do not.' };
    if (provider === 'local-whisper') return { key: 'local-unused', text: "The speech model you chose doesn't use these words. Whisper and Distil-Whisper do. Words you add are kept for them." };
    if (provider === 'openai') return { key: 'live-unused', text: "GPT Live Transcribe doesn't take a word list. OpenAI's GPT-4o models do. Words you add are kept for them." };
    return { key: 'unused', text: "Your current speech provider doesn't take a word list. Words you add are kept for one that does." };
}

// A pill comes and goes with SettingsRow's "control" move: 250ms in from 0.96,
// 150ms out. No `layout`: layout projection broke scrolling in this scroller.
const PILL_IN = { opacity: 1, scale: 1, filter: 'blur(0px)', transition: { duration: 0.25, ease: EASE_SMOOTH_OUT } };
const PILL_OUT = (reduce: boolean) => ({ opacity: 0, scale: reduce ? 1 : 0.96, filter: 'blur(2px)', transition: { duration: 0.15, ease: EASE_SMOOTH_OUT } });

const ARMED_STYLE: React.CSSProperties = {
    backgroundColor: 'color-mix(in srgb, var(--accent-primary) 14%, transparent)',
    borderColor: 'color-mix(in srgb, var(--accent-primary) 45%, transparent)',
};

const SOURCES = { brief: 'From your interview brief', bank: 'From your answer bank' } as const;

const CHOICE_ERRORS: Record<string, string> = {
    brief_changed: 'The active interview brief changed. These are the words for the new one.',
    list_full: 'You have accepted as many words as the list holds. Remove some first.',
    not_saved: "That change wasn't saved. Try again.",
    unavailable: "The suggestions couldn't be loaded. Close Settings and open it again.",
};

/**
 * Words found in the active interview brief and the answer bank
 * (electron/audio/sessionTerms.ts). Nothing is used until it is accepted here,
 * and the accepted ones belong to that brief, apart from the user's own list.
 * `revision` goes up when the dictionary above was saved: a word that is on it
 * is no longer offered.
 */
const SuggestedWords: React.FC<{ provider: string; use: 'all' | 'some' | 'none'; revision: number }> = ({ provider, use, revision }) => {
    const t = useT();
    const { danger } = useSettingsTones().text;
    const [state, setState] = useState<SessionTermsState | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const boxRef = useRef<HTMLDivElement>(null);
    /** The newest call: an older answer never replaces a newer one. */
    const latest = useRef(0);

    const ask = async (call: () => Promise<SessionTermsState> | undefined): Promise<void> => {
        const seq = ++latest.current;
        const res = await Promise.resolve(call()).catch(() => undefined);
        if (seq !== latest.current) return;
        // "unavailable" carries no words: what was on screen stays.
        if (res && res.error !== 'unavailable') setState(res);
        setError(res?.success ? null : res?.error ?? 'unavailable');
        setBusy(false);
    };

    useEffect(() => {
        void ask(() => window.electronAPI?.sessionTermsGet?.());
        return () => { latest.current++; };
    }, [provider, revision]);

    const choose = (action: 'sessionTermsAccept' | 'sessionTermsDismiss', words: string[]) => {
        if (!state || busy) return;
        setBusy(true);
        // The button goes with its word; the keyboard stays in this list.
        boxRef.current?.focus({ preventScroll: true });
        void ask(() => window.electronAPI?.[action]?.(state.key, words));
    };
    const restore = () => {
        if (!state || busy) return;
        setBusy(true);
        void ask(() => window.electronAPI?.sessionTermsRestore?.(state.key));
    };

    if (!state) return error ? <p role="alert" className={`pb-4 text-xs ${danger}`}>{t(CHOICE_ERRORS[error] ?? CHOICE_ERRORS.unavailable)}</p> : null;

    const cloud = use === 'none' ? null : speechWordsGoTo(provider);
    const cut = use !== 'none' && wordListIsPrompt(provider) && state.listed > state.fitPrompt;
    const link = 'text-xs font-medium text-text-secondary hover:text-text-primary transition-colors disabled:opacity-50';
    const chip = 'inline-flex items-center max-w-full h-7 rounded-lg border border-border-subtle text-xs text-text-primary';
    const small = 'shrink-0 w-6 h-full grid place-items-center text-text-tertiary hover:text-text-primary transition-colors';

    return (
        <div ref={boxRef} tabIndex={-1} aria-busy={busy} className="pb-4 space-y-3 outline-none">
            {state.accepted.length > 0 && (
                <div>
                    <h5 className="text-xs font-medium text-text-primary">
                        {state.briefLabel ? `${t('Added for')} ${state.briefLabel}` : t('Added from your answer bank')}
                    </h5>
                    <ul className="mt-1.5 flex flex-wrap gap-1 max-h-32 overflow-y-auto">
                        {state.accepted.map((term) => (
                            <li key={term} className={`${chip} pl-2.5 bg-bg-item-surface`}>
                                <span className="truncate">{term}</span>
                                <button type="button" onClick={() => choose('sessionTermsDismiss', [term])} aria-label={`${t('Remove')} ${term}`} title={t('Remove')} className={small}>
                                    <X size={12} strokeWidth={2} />
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <div>
                <div className="flex items-center justify-between gap-3">
                    <h5 className="text-xs font-medium text-text-primary">{t('Suggested words')}</h5>
                    <div className="flex items-center gap-3">
                        {state.dismissed > 0 && (
                            <button type="button" className={link} disabled={busy} onClick={restore}>{t('Show removed words')}</button>
                        )}
                        {state.suggestions.length > 1 && (
                            <button type="button" className={link} disabled={busy} onClick={() => choose('sessionTermsAccept', state.suggestions.map((s) => s.term))}>
                                {t('Add these {count}').replace('{count}', String(state.suggestions.length))}
                            </button>
                        )}
                    </div>
                </div>
                <p className="mt-0.5 text-xs text-text-secondary">
                    {!state.hasMaterial
                        ? t('Fill in an interview brief or your answer bank in Settings, Interview, and names and terms from them show up here.')
                        : !state.suggestions.length && !(cloud && !state.cloudAllowed && state.accepted.length)
                            ? t('No more words to suggest from your interview brief and answer bank.')
                            : !cloud
                                ? t('Found in your interview brief and answer bank. Only the words you add are used.')
                                : state.cloudAllowed
                                    ? t('Found in your interview brief and answer bank. The words you add are sent to {provider}, your speech provider.').replace('{provider}', cloud)
                                    : t('Your privacy settings keep your profile from cloud providers, so words you add here are not sent to {provider}. Your own list above still is.').replace('{provider}', cloud)}
                </p>
                {state.suggestions.length > 0 && (
                    <ul className="mt-1.5 flex flex-wrap gap-1 max-h-40 overflow-y-auto">
                        {state.suggestions.map(({ term, source }) => (
                            <li key={term} className={`${chip} border-dashed`}>
                                <button
                                    type="button"
                                    onClick={() => choose('sessionTermsAccept', [term])}
                                    aria-label={`${t('Add')} ${term}`}
                                    title={t(SOURCES[source])}
                                    className="min-w-0 h-full pl-2 pr-1 flex items-center gap-1 rounded-l-lg hover:bg-bg-elevated transition-colors"
                                >
                                    <Plus size={12} className="shrink-0 text-text-tertiary" aria-hidden="true" />
                                    <span className="truncate">{term}</span>
                                </button>
                                <button type="button" onClick={() => choose('sessionTermsDismiss', [term])} aria-label={`${t("Don't suggest")} ${term}`} title={t("Don't suggest")} className={small}>
                                    <X size={12} strokeWidth={2} />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                {state.more > 0 && (
                    <p className="mt-1.5 text-xs text-text-tertiary">{t('{count} more after these.').replace('{count}', String(state.more))}</p>
                )}
            </div>

            {state.accepted.length > 0 && state.listed >= MAX_TERMS ? (
                <p className="text-xs text-text-secondary">{t('All your words together fill the list of {max}. Your own come first, so some added here may be left out.').replace('{max}', String(MAX_TERMS))}</p>
            ) : cut && (
                <p className="text-xs text-text-secondary">
                    {t('This speech model reads only the first {fit} of your {all} words. Your own come first.').replace('{fit}', String(state.fitPrompt)).replace('{all}', String(state.listed))}
                </p>
            )}
            <div role="alert">
                {error && <p className={`text-xs ${danger}`}>{t(CHOICE_ERRORS[error] ?? CHOICE_ERRORS.not_saved)}</p>}
            </div>
        </div>
    );
};

export const SpeechDictionarySettings: React.FC<{
    sttProvider: string;
    /** The models doing the listening, where the provider has a choice; empty while not known. */
    sttModelIds?: readonly string[];
}> = ({ sttProvider, sttModelIds }) => {
    const t = useT();
    const reduce = !!useReducedMotion();
    const [terms, setTerms] = useState<string[]>([]);
    const [draft, setDraft] = useState('');
    const [notSaved, setNotSaved] = useState(false);
    /** How many entries the last add could not fit under the cap; they stay in the field. */
    const [overflow, setOverflow] = useState(0);
    const [loaded, setLoaded] = useState(false);
    /** Saves that held: the suggestions below leave out what is on the list. */
    const [revision, setRevision] = useState(0);
    const ready = useMotionReadyAfter(loaded);
    const saving = useRef(Promise.resolve());
    /** The list the main process last confirmed: what a failed save falls back to. */
    const confirmed = useRef<string[]>([]);
    /** Bumped per save; only the newest one decides what the list shows. */
    const latestSave = useRef(0);
    const inputRef = useRef<HTMLInputElement>(null);
    /** The word Backspace has marked; a second Backspace removes it. */
    const [armed, setArmed] = useState<string | null>(null);

    useEffect(() => {
        let alive = true;
        window.electronAPI?.getUserDictionary?.()
            .then((list) => {
                if (alive && Array.isArray(list)) {
                    confirmed.current = list;
                    setTerms(list);
                }
            })
            .catch(() => { /* an empty list */ })
            .finally(() => { if (alive) setLoaded(true); });
        return () => { alive = false; };
    }, []);

    const save = (next: string[]) => {
        setTerms(next);
        setNotSaved(false);
        const seq = ++latestSave.current;
        // Saves in order, so a quick add then remove cannot land the other way round.
        // Each one sends the whole list, so a newer save carries every change before
        // it: an older save that fails is superseded, not rolled back. Only the newest
        // save's outcome reaches the screen, and a failure there falls back to the last
        // list the main process confirmed.
        saving.current = saving.current.then(async () => {
            let saved: string[] | null = null;
            try {
                const res = await window.electronAPI?.setUserDictionary?.(next);
                if (res?.success && Array.isArray(res.terms)) saved = res.terms;
            } catch { /* handled below as a failed save */ }
            if (saved) confirmed.current = saved;
            if (seq !== latestSave.current) return;
            if (saved) {
                setTerms(saved);
                setRevision((n) => n + 1);
            } else {
                setTerms(confirmed.current);
                setNotSaved(true);
            }
        });
    };

    /** Saves the new entries of `text` and returns the ones past the cap. */
    const addEntries = (text: string): string[] => {
        const { next, leftover } = mergeEntries(terms, text, MAX_TERMS);
        if (next.length !== terms.length) save(next);
        return leftover;
    };

    /** Adds `text`; whatever did not fit stays in the field with a note, never lost. */
    const commit = (text: string) => {
        const leftover = addEntries(text);
        setDraft(leftover.join(', '));
        setOverflow(leftover.length);
    };

    const remove = (term: string) => {
        setArmed(null);
        setOverflow(0);
        save(terms.filter((x) => x !== term));
    };

    // Token-field keys, as in Mail's address field: Return or a comma turns the
    // text into a word; Backspace in an empty field first marks the last word,
    // then removes it; Escape clears.
    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        // An IME (Japanese, Chinese, Korean) uses Return to pick a candidate and
        // may turn a comma into 、 or ，: those keys belong to it until it is done.
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter' || (e.key === ',' && draft.trim())) {
            e.preventDefault();
            commit(draft);
            return;
        }
        if (e.key === 'Backspace' && draft === '' && terms.length) {
            e.preventDefault();
            const last = terms[terms.length - 1];
            if (armed === last) remove(last);
            else setArmed(last);
            return;
        }
        if (e.key === 'Escape') {
            // With something to clear, Escape clears it and goes no further:
            // Settings closes on an Escape that reaches the window.
            if (!draft && !armed) return;
            e.stopPropagation();
            setDraft('');
            setArmed(null);
            setOverflow(0);
            return;
        }
        if (armed) setArmed(null);
    };

    // A pasted list (one per line, or comma separated) lands as words at once.
    // It goes where an ordinary paste would: in place of the selection, at the caret.
    const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
        const text = e.clipboardData.getData('text');
        if (!isListPaste(text)) return;
        e.preventDefault();
        commit(pasteIntoDraft(draft, e.currentTarget.selectionStart, e.currentTarget.selectionEnd, text));
    };

    const full = terms.length >= MAX_TERMS;
    const use = wordListUse(sttProvider, sttModelIds);
    const description = listDescription(sttProvider, use);
    const typing = draft.trim().length > 0 && !full;

    return (
        <SettingsMotionReady.Provider value={ready}>
            <div className={SETTINGS_CARD}>
                <SettingsRow
                    icon={<SpellCheck size={20} />}
                    title={t('Dictionary')}
                    description={t(description.text)}
                    descriptionKey={description.key}
                >
                    <div className="pb-4">
                        {/* One field holds the words and the text being typed, so the list
                            and the way to grow it are the same surface. A click anywhere in
                            it lands in the text. */}
                        <div
                            onMouseDown={(e) => {
                                if (e.target === e.currentTarget || (e.target as HTMLElement).tagName === 'UL') {
                                    e.preventDefault();
                                    inputRef.current?.focus();
                                }
                            }}
                            className={`flex items-start gap-2 rounded-xl border border-border-subtle bg-bg-input pl-1.5 pr-1.5 py-1.5 cursor-text transition-colors duration-150 focus-within:border-accent-primary ${!loaded ? 'opacity-50' : ''}`}
                        >
                            <ul className="flex-1 min-w-0 flex flex-wrap items-center gap-1 max-h-40 overflow-y-auto" aria-label={t('Dictionary')}>
                                <AnimatePresence initial={false}>
                                    {terms.map((term) => (
                                        <motion.li
                                            key={term}
                                            initial={ready ? { opacity: 0, scale: reduce ? 1 : 0.96, filter: 'blur(2px)' } : false}
                                            animate={PILL_IN}
                                            exit={PILL_OUT(reduce)}
                                            className={`inline-flex items-center gap-0.5 max-w-full h-7 pl-2.5 pr-1 rounded-lg border text-xs text-text-primary transition-colors duration-150 ${armed === term ? '' : 'bg-bg-item-surface border-border-subtle'}`}
                                            // The marked word takes a wash of the accent. Inline: accent-primary
                                            // is a var() colour, which Tailwind 3 gives no opacity modifier.
                                            style={armed === term ? ARMED_STYLE : undefined}
                                        >
                                            <span className="truncate">{term}</span>
                                            <button
                                                type="button"
                                                onClick={() => remove(term)}
                                                aria-label={`${t('Remove')} ${term}`}
                                                title={t('Remove')}
                                                className="shrink-0 w-5 h-5 grid place-items-center rounded-md text-text-tertiary hover:text-text-primary hover:bg-bg-elevated transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.9] motion-reduce:active:scale-100"
                                            >
                                                <X size={12} strokeWidth={2} />
                                            </button>
                                        </motion.li>
                                    ))}
                                </AnimatePresence>
                                <li className="flex-1 min-w-[160px]">
                                    <input
                                        ref={inputRef}
                                        type="text"
                                        value={draft}
                                        onChange={(e) => { setDraft(e.target.value); setArmed(null); setOverflow(0); }}
                                        onKeyDown={onKeyDown}
                                        onPaste={onPaste}
                                        onBlur={() => setArmed(null)}
                                        placeholder={full ? t('The list is full') : t('Add a name or word')}
                                        aria-label={t('Add a name or word')}
                                        // Not disabled when full: disabling the focused field drops focus
                                        // to the page, and Backspace could no longer remove a word.
                                        disabled={!loaded}
                                        className="w-full h-7 px-1.5 bg-transparent text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none disabled:cursor-not-allowed"
                                    />
                                </li>
                            </ul>

                            {/* One slot on the right: the count at rest, Add while there is
                                text to add. Nothing at all for an empty list. */}
                            <div className="shrink-0 h-7 flex items-center">
                                <Presence kind="control" id={typing ? 'add' : terms.length ? 'count' : null}>
                                    {typing ? (
                                        <button
                                            type="button"
                                            onMouseDown={(e) => e.preventDefault()}
                                            onClick={() => commit(draft)}
                                            className="h-6 pl-2 pr-1.5 rounded-md border border-border-subtle bg-bg-component hover:bg-bg-elevated text-[11px] font-medium text-text-primary flex items-center gap-1.5 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100"
                                        >
                                            {t('Add')}
                                            <CornerDownLeft size={11} className="text-text-tertiary" aria-hidden="true" />
                                        </button>
                                    ) : (
                                        <span className={`px-1.5 text-[11px] tabular-nums ${full ? 'text-text-secondary' : 'text-text-tertiary'}`}>
                                            {terms.length}/{MAX_TERMS}
                                        </span>
                                    )}
                                </Presence>
                            </div>
                        </div>

                        <Collapse open={overflow > 0}>
                            <p className="pt-2 text-xs text-text-secondary">
                                {(overflow === 1 ? t("1 didn't fit. The list holds {max} words.") : t("{count} didn't fit. The list holds {max} words."))
                                    .replace('{count}', String(overflow))
                                    .replace('{max}', String(MAX_TERMS))}
                            </p>
                        </Collapse>
                        <Collapse open={notSaved}>
                            <p className="pt-2 text-xs text-text-secondary">{t("That change wasn't saved. Try again.")}</p>
                        </Collapse>
                    </div>
                    <SuggestedWords provider={sttProvider} use={use} revision={revision} />
                </SettingsRow>
            </div>
        </SettingsMotionReady.Provider>
    );
};
