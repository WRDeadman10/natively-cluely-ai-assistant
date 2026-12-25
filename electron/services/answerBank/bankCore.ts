/**
 * Answer bank, the pure half: what an entry is, which entry a question asks
 * for, and how its points are handed to the model.
 *
 * An entry is NOT a finished answer. It is a few short points the user has
 * approved, and the ways an interviewer may ask for them. The model gets the
 * points as notes and speaks them in its own words, so the same question asked
 * twice, or with a twist, is answered as asked instead of recited.
 *
 * No Electron, no files, no model: index.ts owns those. No platform branches.
 */

export interface BankEntry {
    id: string;
    /** Ways this is asked aloud. The first one names the topic. */
    ask: string[];
    /** The facts an answer is built from, most important first. */
    points: string[];
}

export interface BankMatch {
    entry: BankEntry;
    score: number;
}

export const MAX_ENTRIES = 500;
export const MAX_ASK = 12;
export const MAX_POINTS = 8;
export const MAX_TEXT = 300;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

function cleanList(value: unknown, max: number): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((v): v is string => typeof v === 'string')
        .map((v) => oneLine(v).slice(0, MAX_TEXT))
        .filter(Boolean)
        .slice(0, max);
}

/** Whether the file holds text in this list that cleanList leaves out: saving the cleaned list would delete it. */
function losesText(value: unknown, max: number): boolean {
    if (!Array.isArray(value)) return value !== undefined;
    const kept = value.filter((v) => typeof v !== 'string' || oneLine(v));
    return kept.length > max || kept.some((v) => typeof v !== 'string' || oneLine(v).length > MAX_TEXT);
}

export interface BankItem {
    entry: BankEntry;
    /** Its place in the file's list. */
    at: number;
    /** The file holds more in it than the entry shows. */
    cut: boolean;
}

/** The usable entries of the file's JSON and where each one is. A bad entry is dropped, never the whole bank. */
export function readItems(raw: unknown): BankItem[] {
    const list = Array.isArray(raw) ? raw : (raw as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: BankItem[] = [];
    for (const [at, item] of list.entries()) {
        const e = item as Partial<BankEntry> | null;
        const id = typeof e?.id === 'string' ? e.id.trim() : '';
        const ask = cleanList(e?.ask, MAX_ASK);
        const points = cleanList(e?.points, MAX_POINTS);
        if (!id || seen.has(id) || !ask.length || !points.length) continue;
        seen.add(id);
        out.push({ entry: { id, ask, points }, at, cut: losesText(e?.ask, MAX_ASK) || losesText(e?.points, MAX_POINTS) });
        if (out.length >= MAX_ENTRIES) break;
    }
    return out;
}

export function parseBank(raw: unknown): BankEntry[] {
    return readItems(raw).map((item) => item.entry);
}

const STOP = new Set(('a an and any are as at be been but by can could did do does for from get give had has have how i if in is it its '
    + 'just kind like me more my of on or our please say so some talk tell than that the their them then there they this to us use used using '
    + 'was we were what when where which who why will with would you your about bit little ok okay well know explain describe walk through').split(' '));

/** Content words, lightly stemmed so "batching" meets "batch". */
export function contentWords(text: string): Set<string> {
    const words = text.toLowerCase().replace(/c#/g, 'csharp').replace(/c\+\+/g, 'cplusplus').match(/[\p{L}\p{N}]+/gu) ?? [];
    return new Set(words.filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/(?:ing|ies|es|s|ed)$/, (m) => (w.length - m.length >= 3 ? '' : m))));
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
    return sum;
}

const idParts = (id: string): string[] => id.split(/[-_\s]+/).filter(Boolean);

/** "unity-ugui-performance" → "ugui performance": the topic, without the group in front. */
export function entryTitle(id: string): string {
    const parts = idParts(id);
    return (parts.length > 1 ? parts.slice(1) : parts).join(' ');
}

/** "unity-ugui-performance" → "unity"; '' for a one-word id. */
export function entryGroup(id: string): string {
    const parts = idParts(id);
    return parts.length > 1 ? parts[0] : '';
}

/** The id entryGroup and entryTitle read back. Without a group a longer topic would lose its first word. */
export function makeId(group: string, topic: string): string {
    const words = (text: string): string[] => text.normalize('NFC').toLowerCase().replace(/c#/g, 'csharp').replace(/c\+\+/g, 'cplusplus').match(/[\p{L}\p{N}]+/gu) ?? [];
    return [words(group).join('') || 'my', ...words(topic)].join('-');
}

/** What is embedded for an entry beside its phrasings: the topic and its points. */
export function entryText(entry: BankEntry): string {
    return `${entryTitle(entry.id)}. ${entry.points.join('. ')}`;
}

export interface BankIndex {
    entries: readonly BankEntry[];
    /** Per entry: the words of its phrasings and title, and of its points. */
    askWords: Array<Set<string>>;
    pointWords: Array<Set<string>>;
    /** How telling a word is: "draw" says more than "game" when one entry has it. */
    weight(word: string): number;
    /** Null until the vectors are ready: matching runs on words alone. */
    vectors: { mean: Float32Array; asks: Float32Array[][]; points: Float32Array[] } | null;
}

/** Unit vector after taking the bank's average out: e5 cosines all sit near 0.85 until then. */
function centred(v: ArrayLike<number>, mean: ArrayLike<number>): Float32Array {
    const out = Float32Array.from({ length: v.length }, (_, i) => v[i] - mean[i]);
    const norm = Math.sqrt(dot(out, out)) || 1;
    return out.map((x) => x / norm);
}

/** The average of a handful of phrasings is just those phrasings: too few to take out. */
export const MIN_PHRASINGS_FOR_MEANING = 24;

/** `asks`: one vector per phrasing, entry by entry; `points`: one per entryText. */
export function buildIndex(entries: readonly BankEntry[], asks?: ArrayLike<number>[], points?: ArrayLike<number>[]): BankIndex {
    const askWords = entries.map((e) => contentWords([entryTitle(e.id), ...e.ask].join(' ')));
    const pointWords = entries.map((e) => contentWords(e.points.join(' ')));
    const seenIn = new Map<string, number>();
    entries.forEach((_, i) => { for (const w of new Set([...askWords[i], ...pointWords[i]])) seenIn.set(w, (seenIn.get(w) ?? 0) + 1); });
    // A word no entry has says little about which one is meant: it counts half of a word only one has.
    const weight = (w: string): number => {
        const seen = seenIn.get(w);
        return seen ? Math.log(1 + entries.length / (seen + 0.5)) : Math.log(1 + entries.length / 1.5) / 2;
    };
    if (!asks || !points || asks.length < MIN_PHRASINGS_FOR_MEANING) return { entries, askWords, pointWords, weight, vectors: null };
    const mean = new Float32Array(asks[0].length);
    for (const v of asks) for (let i = 0; i < mean.length; i++) mean[i] += v[i] / asks.length;
    let next = 0;
    return {
        entries, askWords, pointWords, weight,
        vectors: { mean, asks: entries.map((e) => e.ask.map(() => centred(asks[next++], mean))), points: points.map((v) => centred(v, mean)) },
    };
}

/**
 * Weights and cut-offs, measured with multilingual-e5-small on a 127-entry bank,
 * every phrasing held out in turn (scripts/answer-bank-eval.mjs).
 */
const POINTS_MEANING = 0.5;
const ASK_WORDS = 0.5;
const POINT_WORDS = 0.3;
export const MATCH_AT = 0.55;
/** Without vectors only words are left (0 to 0.8), so they must agree well. */
export const WORDS_ONLY_MATCH_AT = 0.4;
/**
 * Others ride along when not far behind: the model picks the one that was asked
 * and is told to ignore the rest, so a miss costs more than an extra topic.
 */
export const NEAR_BEST = 0.6;
const MAX_NOTES = 3;
/** For a small on-device model, which blends the topics it is given: a second only when it is a near tie. */
const NEAR_TIE = 0.1;

/** Entries by how well they fit, best first. `vector`: the question's, null for words only. */
export function rankEntries(question: string, vector: ArrayLike<number> | null, index: BankIndex): BankMatch[] {
    const words = [...contentWords(question)];
    const total = words.reduce((sum, w) => sum + index.weight(w), 0) || 1;
    const covered = (set: Set<string>): number => words.reduce((sum, w) => sum + (set.has(w) ? index.weight(w) : 0), 0) / total;
    const v = vector && index.vectors ? centred(vector, index.vectors.mean) : null;
    return index.entries.map((entry, i): BankMatch => {
        let score = ASK_WORDS * covered(index.askWords[i]) + POINT_WORDS * covered(index.pointWords[i]);
        if (v) score += Math.max(...index.vectors!.asks[i].map((a) => dot(v, a))) + POINTS_MEANING * dot(v, index.vectors!.points[i]);
        return { entry, score };
    }).sort((a, b) => b.score - a.score);
}

/** The topics to answer from, best first: none, or up to three close ones (two with `few`). */
export function pickMatches(ranked: readonly BankMatch[], byMeaning: boolean, few = false): BankMatch[] {
    const at = byMeaning ? MATCH_AT : WORDS_ONLY_MATCH_AT;
    if (!ranked.length || ranked[0].score < at) return [];
    const near = few ? NEAR_TIE : byMeaning ? NEAR_BEST : NEAR_BEST / 4;
    return ranked.slice(0, few ? 2 : MAX_NOTES).filter((m) => m.score >= at && ranked[0].score - m.score <= near);
}

/** A different way in each time, so two answers from the same points differ. */
const OPENINGS = [
    'Open with the direct answer.',
    'Open with the concrete example or project, then the point it shows.',
    'Open with why it matters, then what to do.',
    'Open with the trade-off, then the choice.',
];

export interface NotesOptions {
    /** How many answers this app run has already built from the first entry. */
    timesUsed?: number;
    /** The question carries on from the last one; these points are its topic. */
    followUp?: boolean;
}

/** The block the model reads. '' when nothing matched. */
export function renderNotes(entries: readonly BankEntry[], opts: NotesOptions = {}): string {
    if (!entries.length) return '';
    const used = opts.timesUsed ?? 0;
    const several = entries.length > 1
        ? 'Only one of these topics was asked, or none: use the one that fits the question and ignore the others.'
        : 'If the question is about something else, ignore this topic.';
    const blocks = entries.map((e) => `Topic: ${e.ask[0]}\n${e.points.map((p) => `- ${p}`).join('\n')}`);
    return [
        opts.followUp
            ? 'The question follows on from this topic. Answer the follow-up itself, using a point only where it helps.'
            : OPENINGS[used % OPENINGS.length],
        opts.followUp ? '' : several,
        used > 0 && !opts.followUp ? 'This topic was already answered. Do not repeat that answer: say it differently or add a point it left out.' : '',
        blocks.join('\n\n'),
    ].filter(Boolean).join('\n');
}
