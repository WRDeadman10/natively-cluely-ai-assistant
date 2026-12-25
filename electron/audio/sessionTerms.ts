/**
 * Words for the speech recogniser taken from what the user prepared: the active
 * interview brief and the answer bank. Picked by fixed rules on this computer,
 * offered in Settings > Audio, and used only once the user accepts them. The
 * accepted and dismissed ones are kept per brief in <userData>/session-terms.json,
 * apart from the user's own dictionary, which they never push out
 * (sttContextTerms.ts joins the lists in that order).
 *
 * They come from the user's own papers, so they are profile data: a cloud
 * recogniser gets them under the profile_history scope or not at all.
 *
 * Reading never throws and never holds up a meeting. Nothing here logs a word.
 * No platform branches.
 */

import fs from 'node:fs';
import path from 'node:path';
import { speechRunsHere } from '../../src/lib/speechWordList.mjs';
import type { SessionTermsError, SuggestedTerm } from '../../src/types/sessionTerms';
import { readTextFileSync, writeFileAtomicSync } from '../services/outputs/atomicFile';
import { sanitizeSttTerms } from './sttContextTerms';

// ── Picking ──────────────────────────────────────────────────────────────

export interface BriefText { id: string; label: string; company: string; role: string; jobDescription: string; resumeFacts: string; instructions: string }
export interface BankText { ask: readonly string[]; points: readonly string[] }
type TermSource = SuggestedTerm['source'];

const words = (text: string): Set<string> => new Set(text.split(' '));

/** Capitalised in ordinary writing, or spelled right by any recogniser: never worth a place on the list. */
const ORDINARY = words('a an the and or but nor so yet if then else when while where why who whom whose which what how that this these those there here '
    + 'i im ive id ill me my mine we us our ours you your yours he him his she her hers it its they them their theirs one ones '
    + 'am is are was were be been being do does did done have has had having can could will would shall should may might must '
    + 'to of in on at by for from with without within into onto over under above below between among through during before after since until about against as than '
    + 'not no yes ok okay all any both each few many more most much other some such only own same too very just also again further once '
    + 'however additionally finally first second third next last overall instead therefore moreover furthermore meanwhile although because though '
    + 'please thanks thank hello hi dear regards sincerely note example eg ie etc vs '
    + 'monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december '
    + 'jan feb mar apr jun jul aug sep sept oct nov dec pm est pst gmt utc ist cet '
    + 'experience education skills skill summary profile projects project responsibilities requirements qualifications benefits overview objective languages certifications '
    + 'interests references contact achievements company role job title team position candidate description work current present remote hybrid onsite full part time '
    + 'senior junior lead principal staff head chief director manager developer engineer programmer designer analyst consultant architect intern associate specialist '
    + 'executive officer president founder owner employer opportunity equal software hardware technical tech programming development engineering design management product business data '
    + 'university college school institute bachelor bachelors master masters degree phd bsc msc btech mtech mba bca mca gpa cgpa '
    + 'english hindi spanish french german chinese japanese usa uk us eu uae pdf cv hr ceo cto cfo coo faq tv pc it tbd tba asap nda '
    + 'ii iii iv vi vii viii ix xi xii q1 q2 q3 q4 h1 h2 b2b b2c '
    + 'use using used led built made worked developed designed managed created implemented improved reduced increased shipped delivered responsible ability strong good great '
    + 'explain describe tell give open keep start know learn say ask answer question point points avoid never always');

/**
 * Nobody dictates these, and they are personal: gone before anything is picked.
 * Counted, not open-ended: Chinese and Japanese text is one long run without
 * spaces, which froze the app for seconds. 64 and 63 are what an address allows.
 */
const PERSONAL_RE = /\S{0,64}@\S+|\b(?:https?:\/\/|www\.)\S+|\b[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63})+\/\S*|\+?\(?\d[\d\s().-]{6,}\d/giu;
const WORD_RE = /(?<![\p{L}\p{N}])(?:\.NET|\p{L}[\p{L}\p{M}\p{N}]*(?:['’&./-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*(?:\+\+|#)?)/gu;
/** "Node.js", "ASP.NET", "Socket.IO": a dot that belongs to the name. */
const DOTTED_RE = /^[\p{L}\p{N}]+\.(?:js|ts|py|rs|io|IO|NET)$/u;
const CAPS_RE = /^\p{Lu}[\p{Lu}\p{N}]*$/u;
/** German writes every noun with a capital, so a capital says nothing there. */
const GERMAN_RE = /(?<!\p{L})(?:und|der|die|das|den|mit|für|von|ein|eine|einen|wir|ist|sie|zu|auf)(?!\p{L})/giu;

const MAX_RUN = 4;
const MAX_CANDIDATES = 300;

type Kind = 'plain' | 'name' | 'technical';

function kindOf(word: string): Kind {
    const digits = word.replace(/[^\p{N}]/gu, '').length;
    // Long numbers are phone numbers, ids and keys, never something said as a name.
    if (word.length < 2 || word.length > 24 || digits > 4 || ORDINARY.has(word.toLowerCase())) return 'plain';
    if (word === '.NET' || /(?:\+\+|#)$/.test(word) || DOTTED_RE.test(word)) return 'technical';
    if (!/\p{Lu}/u.test(word)) return 'plain';
    if (/[/&]/.test(word)) return word.split(/[/&]/).every((p) => CAPS_RE.test(p) && p.length <= 5) ? 'technical' : 'plain';
    if (digits && !/\p{L}{9,}/u.test(word)) return 'technical'; // GPT-4, PS5, EC2
    if (CAPS_RE.test(word)) return word.length <= 5 ? 'technical' : 'plain'; // URP; longer ones are shouted headings
    if (/\p{Ll}\p{Lu}|\p{Lu}{2}\p{Ll}/u.test(word)) return 'technical'; // PostgreSQL, iOS, GitHub
    return /^\p{Lu}\p{Ll}/u.test(word) ? 'name' : 'plain';
}

/** A token as the words it holds: "Unity/Photon" is two, "CI/CD" and "Node.js" are one. */
function splitToken(raw: string): string[] {
    // "Google's" is Google, "LLMs" is LLM.
    let word = raw.replace(/['’]s$/i, '').replace(/^(\p{Lu}{2,})s$/u, '$1');
    if (/#$/.test(word) && word.length > 3) word = word.slice(0, -1); // "Issue#12"
    if (word === '.NET' || DOTTED_RE.test(word)) return [word];
    for (const [sep, whole] of [['.', false], ['/', kindOf(word) === 'technical'], ['&', kindOf(word) === 'technical']] as const) {
        if (word.includes(sep) && !whole) return word.split(sep).flatMap(splitToken);
    }
    // "GPT-4" and "Coca-Cola" stay whole, "Unity-based" does not.
    if (word.includes('-') && !word.split('-').every((p) => /^[\p{Lu}\p{N}]/u.test(p))) return word.split('-').flatMap(splitToken);
    return word ? [word] : [];
}

interface Found { term: string; source: TermSource; score: number; order: number }

function scan(text: string, source: TermSource, base: number, found: Map<string, Found>): void {
    const clean = text.normalize('NFC').replace(PERSONAL_RE, ' \n ')
        // Japanese and Chinese set no space around a Latin word.
        .replace(/(\p{Lo})(?=[\p{Lu}\p{Ll}])/gu, '$1 ').replace(/([\p{Lu}\p{Ll}\p{N}+#])(?=\p{Lo})/gu, '$1 ');
    const all = clean.match(WORD_RE) ?? [];
    if (!all.length) return;
    const lower = new Set(all.filter((w) => !/\p{Lu}/u.test(w)));
    const germanLike = all.length >= 12 && (clean.match(GERMAN_RE)?.length ?? 0) / all.length > 0.08;
    const add = (term: string, score: number): void => {
        const [ok] = sanitizeSttTerms([term]);
        if (!ok) return;
        const key = ok.toLowerCase();
        const seen = found.get(key);
        if (seen) seen.score += 1;
        else found.set(key, { term: ok, source, score: base + score, order: found.size });
    };

    for (const line of clean.split(/[\n\r•·▪●|]+/)) {
        // "WORK EXPERIENCE" and "Senior Unity Developer" are headings: their capitals mean nothing.
        const shouted = !/\p{Ll}/u.test(line) && !/[,;/]/.test(line);
        const long = (line.match(WORD_RE) ?? []).filter((w) => w.length > 3);
        const title = !/[,;:.!?]/.test(line) && long.length > 1 && long.every((w) => /^[\p{Lu}\p{N}]/u.test(w));
        let run: string[] = [];
        const endRun = (): void => {
            // Ordinary words at the edges of a name are not part of it.
            const plain = (w: string): boolean => ORDINARY.has(w.toLowerCase()) || lower.has(w.toLowerCase());
            while (run.length && plain(run[0])) run.shift();
            while (run.length && plain(run[run.length - 1])) run.pop();
            const name = run.slice(0, MAX_RUN).join(' ');
            if (run.length && (run.length > 1 || kindOf(run[0]) === 'name') && name.length > 2) add(name, 1);
            run = [];
        };
        let last = 0;
        for (const match of line.matchAll(WORD_RE)) {
            const gap = line.slice(last, match.index);
            // A capital that only starts a sentence is not a name. In a list ("Unity, Photon, C#") the first one is.
            const starts = last === 0 ? !/^\s*,\s*\p{Lu}/u.test(line.slice(match.index + match[0].length)) : /[.!?]["'”’)]*\s+["'“‘(]*$/.test(gap);
            if (!/^\s+$/.test(gap)) endRun();
            last = match.index + match[0].length;
            splitToken(match[0]).forEach((word, i) => {
                if (i) endRun();
                const kind = kindOf(word);
                if (kind === 'technical' && !(shouted && CAPS_RE.test(word) && !/\p{N}/u.test(word))) add(word, 3);
                const capital = /^\p{Lu}/u.test(word) && word.length > 1 && !shouted;
                if (capital && !title && !germanLike && !(starts && i === 0)) run.push(word);
                else endRun();
            });
        }
        endRun();
    }
}

/** Likely names and technical terms in the user's own material, best first. */
export function pickSessionTerms(brief: Partial<BriefText> | null, bank: readonly BankText[] = []): SuggestedTerm[] {
    const found = new Map<string, Found>();
    if (brief) {
        const [company] = sanitizeSttTerms([brief.company]);
        if (company) found.set(company.toLowerCase(), { term: company, source: 'brief', score: 100, order: 0 });
        scan([brief.role, brief.resumeFacts, brief.jobDescription, brief.instructions].filter(Boolean).join('\n'), 'brief', 2, found);
    }
    // One text: a word the bank also writes in lower case is an ordinary one.
    scan(bank.flatMap((e) => [...e.ask, ...e.points]).join('\n'), 'bank', 0, found);
    return [...found.values()]
        .sort((a, b) => b.score - a.score || a.order - b.order)
        .slice(0, MAX_CANDIDATES)
        .map(({ term, source }) => ({ term, source }));
}

// ── The user's choices ───────────────────────────────────────────────────

const FILE = 'session-terms.json';
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ACCEPTED = 100;
const MAX_DISMISSED = 500;
/** As many as there can be briefs, and the choices made with none active. */
const MAX_SETS = 51;
export const NO_BRIEF = 'none';

interface Choices { accepted: string[]; dismissed: string[] }
type ChoiceFile = Record<string, Choices>;

export interface SessionTermsDeps {
    dir: string;
    /** The active brief, or null. */
    brief(): BriefText | null;
    /** The answer bank's entries, or none while it is off. */
    bank(): readonly BankText[];
    /** The chosen speech provider's id. */
    provider(): string;
    /** "Profile & history" may go to cloud providers. */
    mayLeave(): boolean;
}

function parseChoices(raw: unknown): ChoiceFile {
    const sets = (raw as { briefs?: unknown } | null)?.briefs;
    if (!sets || typeof sets !== 'object') throw new Error('not a session terms file');
    const out: ChoiceFile = Object.create(null);
    for (const [key, value] of Object.entries(sets).slice(-MAX_SETS)) {
        const v = value as Partial<Choices> | null;
        if (!/^[\w-]{1,64}$/.test(key) || !v || typeof v !== 'object') continue;
        const list = (x: unknown, max: number): string[] => sanitizeSttTerms(Array.isArray(x) ? x : [], max);
        out[key] = { accepted: list(v.accepted, MAX_ACCEPTED), dismissed: list(v.dismissed, MAX_DISMISSED) };
    }
    return out;
}

export class SessionTerms {
    /** Null until the file was read; stays null while it cannot be, and then nothing is saved over it. */
    private choices: ChoiceFile | null = null;

    constructor(private readonly deps: SessionTermsDeps) {}

    /** The words the recogniser gets now. Never throws. */
    public forSpeech(): string[] {
        try {
            const { accepted } = this.current(this.key());
            return accepted.length && (speechRunsHere(this.deps.provider()) || this.deps.mayLeave()) ? [...accepted] : [];
        } catch {
            return [];
        }
    }

    /** The user lets profile data go to cloud providers. */
    public cloudAllowed(): boolean {
        return this.deps.mayLeave();
    }

    /** What Settings shows. `known`: words on the list already, which are not offered again. */
    public view(known: readonly string[] = []): { key: string; briefLabel: string | null; hasMaterial: boolean; accepted: string[]; suggestions: SuggestedTerm[]; dismissed: number } {
        const brief = this.deps.brief();
        const key = brief?.id ?? NO_BRIEF;
        const { accepted, dismissed } = this.current(key);
        const bank = this.deps.bank();
        const skip = new Set([...known, ...accepted, ...dismissed].map((t) => t.toLowerCase()));
        return {
            key,
            briefLabel: brief ? brief.label || brief.company || brief.role : null,
            hasMaterial: !!brief || bank.length > 0,
            accepted: [...accepted],
            suggestions: pickSessionTerms(brief, bank).filter((s) => !skip.has(s.term.toLowerCase())),
            dismissed: dismissed.length,
        };
    }

    /**
     * Records the user's choice for the brief it was shown for. `accept` takes
     * words onto the list; `dismiss` takes them off it, or never offers them again;
     * `restore` offers every dismissed word again.
     */
    public choose(action: 'accept' | 'dismiss' | 'restore', key: unknown, input: unknown = []): SessionTermsError | null {
        if (typeof key !== 'string' || !Array.isArray(input) || input.length > MAX_CANDIDATES) return 'invalid_argument';
        if (key !== this.key()) return 'brief_changed';
        const terms = sanitizeSttTerms(input, MAX_CANDIDATES);
        if (action !== 'restore' && !terms.length) return 'invalid_argument';
        const now = this.current(key);
        const chosen = new Set(terms.map((t) => t.toLowerCase()));
        const without = (list: string[]): string[] => list.filter((t) => !chosen.has(t.toLowerCase()));
        let next: Choices;
        if (action === 'accept') {
            next = { accepted: [...without(now.accepted), ...terms], dismissed: without(now.dismissed) };
            if (next.accepted.length > MAX_ACCEPTED) return 'list_full';
        } else if (action === 'dismiss') {
            next = { accepted: without(now.accepted), dismissed: [...without(now.dismissed), ...terms].slice(-MAX_DISMISSED) };
        } else {
            next = { accepted: now.accepted, dismissed: [] };
        }
        return this.save(key, next) ? null : 'not_saved';
    }

    private key(): string {
        return this.deps.brief()?.id ?? NO_BRIEF;
    }

    private get file(): string {
        return path.join(this.deps.dir, FILE);
    }

    private current(key: string): Choices {
        return this.load()?.[key] ?? { accepted: [], dismissed: [] };
    }

    private load(): ChoiceFile | null {
        if (this.choices) return this.choices;
        try {
            const read = readTextFileSync(this.file);
            if (read.state === 'missing') return (this.choices = Object.create(null) as ChoiceFile);
            try {
                if (read.text.length > MAX_FILE_BYTES) throw new Error('too large');
                this.choices = parseChoices(JSON.parse(read.text.replace(/^\uFEFF/, '')));
            } catch {
                // Damaged: kept beside the new one, and the user chooses again.
                fs.renameSync(this.file, `${this.file}.invalid-${Date.now()}`);
                console.warn('[SessionTerms] the file was not valid and was set aside');
                this.choices = Object.create(null) as ChoiceFile;
            }
        } catch (error) {
            console.warn('[SessionTerms] the file could not be read:', (error as NodeJS.ErrnoException)?.code ?? 'error');
        }
        return this.choices;
    }

    private save(key: string, next: Choices): boolean {
        const old = this.load();
        if (!old) return false;
        const { [key]: _replaced, ...rest } = old;
        // The one just changed goes last, so the least recently changed brief is the one dropped.
        const all = Object.fromEntries([...Object.entries(rest), [key, next] as const].slice(-MAX_SETS));
        try {
            writeFileAtomicSync(this.file, JSON.stringify({ version: 1, briefs: all }, null, 2));
        } catch (error) {
            console.warn('[SessionTerms] could not save:', (error as NodeJS.ErrnoException)?.code ?? 'error');
            return false;
        }
        this.choices = Object.assign(Object.create(null), all) as ChoiceFile;
        return true;
    }
}

/** One per process: the bundler gives several output files their own copy of this module. */
const SHARED = Symbol.for('natively.sessionTerms');

/** The answer bank's entries as they are on disk; none when it is off, missing or damaged. */
function bankEntries(): readonly BankText[] {
    try {
        const bank = (require('../services/answerBank') as typeof import('../services/answerBank')).getAnswerBank();
        const { enabled, count } = bank.status(); // looks at the file, and refuses one over its size limit
        if (!enabled || !count) return [];
        const { parseBank } = require('../services/answerBank/bankCore') as typeof import('../services/answerBank/bankCore');
        return parseBank(JSON.parse(fs.readFileSync(bank.file, 'utf8').replace(/^\uFEFF/, '')));
    } catch {
        return [];
    }
}

export function getSessionTerms(): SessionTerms {
    const holder = globalThis as { [SHARED]?: SessionTerms };
    holder[SHARED] ??= new SessionTerms({
        dir: (require('electron') as typeof import('electron')).app.getPath('userData'),
        brief: () => (require('../services/interviewBrief') as typeof import('../services/interviewBrief')).getInterviewBrief().active(),
        bank: bankEntries,
        provider: () => (require('../services/CredentialsManager') as typeof import('../services/CredentialsManager')).CredentialsManager.getInstance().getSttProvider(),
        mayLeave: () => {
            const scopes = require('../context-intelligence/policies/provider-scope-policy') as typeof import('../context-intelligence/policies/provider-scope-policy');
            return !scopes.isScopeDenied('profile_history', scopes.readProviderScopePolicy());
        },
    });
    return holder[SHARED];
}
