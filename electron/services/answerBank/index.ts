/**
 * Answer bank: the user's own approved points for likely questions, kept in
 * <userData>/answer-bank.json and matched on this computer.
 *
 * Matching runs on the bundled embedding model, whatever provider the rest of
 * the app uses, so no question leaves the machine to be matched. It borrows the
 * embedding pipeline's own local instance: a second one would hold a second
 * copy of the model and one of the app's two background ONNX slots. The matched points do go to the selected AI model with the question,
 * like the rest of the prompt; the caller applies the profile_history scope.
 *
 * Everything here fails to "no notes": a missing file, a cold model or a slow
 * lookup never delays or breaks an answer. No platform branches.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildIndex, entryText, MIN_PHRASINGS_FOR_MEANING, parseBank, pickMatches, rankEntries, renderNotes, MATCH_AT, WORDS_ONLY_MATCH_AT, type BankEntry, type BankIndex } from './bankCore';

export const BANK_FILE = 'answer-bank.json';
const VECTORS_FILE = 'answer-bank.vectors.bin';
export const MAX_BANK_BYTES = 2 * 1024 * 1024;
/** An answer waits at most this long for its notes. */
const LOOKUP_DEADLINE_MS = 400;
/** A test in Settings can wait for an idle model to load. */
const TEST_DEADLINE_MS = 8_000;
/** "Why did you do it that way?" still means the last topic for this long. */
const FOLLOW_UP_WINDOW_MS = 3 * 60_000;
/**
 * The same topic again this soon is one answer being drafted or restarted (a
 * press before the question was finished runs again on the whole of it), not a repeat.
 */
const RESTART_WINDOW_MS = 15_000;
/** Longer than anyone asks aloud: the engine's own instructions around a design or coding task. */
export const MAX_QUESTION_CHARS = 600;
const HASH_BYTES = 32;

interface Embedder {
    readonly model: string;
    readonly dimensions: number;
    embedQuery(text: string): Promise<number[]>;
    embed(text: string): Promise<number[]>;
}

export interface AnswerBankDeps {
    dir: string;
    enabled(): boolean;
    /** The bundled model's instance now, or null while there is none. It may be replaced at any time. */
    embedder(): Embedder | null;
    now?(): number;
}

export class AnswerBank {
    private entries: BankEntry[] = [];
    private index: BankIndex = buildIndex([]);
    private stamp = '';
    private indexed = '';
    private indexing: Promise<void> | null = null;
    private readonly used = new Map<string, number>();
    private last: { entry: BankEntry; at: number } | null = null;

    constructor(private readonly deps: AnswerBankDeps) {}

    public get file(): string {
        return path.join(this.deps.dir, BANK_FILE);
    }

    public status(): { count: number; enabled: boolean; ready: boolean } {
        this.reload();
        return { count: this.entries.length, enabled: this.deps.enabled(), ready: this.entries.length > 0 && (this.indexed === this.stamp || !this.usesMeaning()) };
    }

    /**
     * Load the bank, its vectors and the model ahead of the next question: at
     * launch, and at each meeting start, since an idle model is unloaded after
     * 15 minutes. Never throws.
     */
    public async warm(): Promise<void> {
        try {
            if (!this.deps.enabled()) return;
            this.reload();
            if (this.indexed !== this.stamp) await this.ensureIndex();
            else if (this.usesMeaning()) await this.deps.embedder()?.embedQuery('warm up');
        } catch (error) {
            console.warn('[AnswerBank] warm-up failed:', (error as Error)?.message);
        }
    }

    /** A new meeting: nothing has been asked in it yet. */
    public newMeeting(): void {
        this.used.clear();
        this.last = null;
        void this.warm();
    }

    /** The bank was saved from Settings: index the change now, not at the next question. */
    public changed(): void {
        this.stamp = 'changed'; // a same-size save within the clock's resolution would look unchanged
        void this.warm();
    }

    /** Which topics this question would get, for the test box in Settings. Leaves the meeting's state alone. */
    public async tryQuestion(question: string, few = false): Promise<{ matches: Array<{ id: string; score: number; used: boolean }>; needed: number; byMeaning: boolean; preparing: boolean }> {
        this.reload();
        const vector = this.entries.length ? await this.vectorFor(question, TEST_DEADLINE_MS) : null;
        const byMeaning = vector !== null && this.index.vectors !== null;
        const ranked = rankEntries(question, vector, this.index);
        const used = new Set(pickMatches(ranked, byMeaning, few).map((m) => m.entry.id));
        return {
            matches: ranked.slice(0, 5).map((m) => ({ id: m.entry.id, score: m.score, used: used.has(m.entry.id) })),
            needed: byMeaning ? MATCH_AT : WORDS_ONLY_MATCH_AT,
            byMeaning,
            preparing: !byMeaning && this.usesMeaning(),
        };
    }

    /** The user's points for this question, as a prompt block; '' when none fit. Never throws. */
    public async notesFor(question: string, opts: { isFollowUp?: boolean; few?: boolean } = {}): Promise<string> {
        try {
            if (!question.trim() || question.length > MAX_QUESTION_CHARS || !this.deps.enabled()) return '';
            this.reload();
            if (!this.entries.length) return '';
            const vector = await this.vectorFor(question);
            const matches = pickMatches(rankEntries(question, vector, this.index), vector !== null && this.index.vectors !== null, opts.few);
            const now = this.now();
            if (!matches.length) {
                const topic = opts.isFollowUp && this.last && now - this.last.at < FOLLOW_UP_WINDOW_MS ? this.last : null;
                if (!topic) {
                    this.last = null; // the talk moved on: a later follow-up is not about the old topic
                    return '';
                }
                topic.at = now;
                return renderNotes([topic.entry], { followUp: true });
            }
            const [first] = matches;
            const count = this.used.get(first.entry.id) ?? 0;
            const restarted = this.last?.entry.id === first.entry.id && now - this.last.at < RESTART_WINDOW_MS;
            const timesUsed = restarted ? Math.max(0, count - 1) : count;
            if (!restarted) this.used.set(first.entry.id, count + 1);
            this.last = { entry: first.entry, at: now };
            // Ids and a score only: the question and the points stay out of the log.
            console.log(`[AnswerBank] ${matches.map((m) => m.entry.id).join(' + ')} (${first.score.toFixed(2)}${vector ? '' : ', words only'})`);
            return renderNotes(matches.map((m) => m.entry), { timesUsed });
        } catch (error) {
            console.warn('[AnswerBank] lookup failed:', (error as Error)?.message);
            return '';
        }
    }

    /** Re-reads the file when it changed, so an edit counts from the next question. */
    private reload(): void {
        let stamp = '';
        try {
            const stat = fs.statSync(this.file);
            if (stat.size <= MAX_BANK_BYTES) stamp = `${stat.mtimeMs}:${stat.size}`;
            else console.warn('[AnswerBank] answer-bank.json is over 2 MB: ignored');
        } catch { /* no bank */ }
        if (stamp === this.stamp) return;
        let text = '';
        try {
            if (stamp) text = fs.readFileSync(this.file, 'utf8');
        } catch {
            return; // briefly locked by an editor or antivirus: keep what we have and look again next time
        }
        this.stamp = stamp;
        this.indexed = '';
        this.entries = [];
        this.index = buildIndex([]);
        if (!stamp) return;
        try {
            this.entries = parseBank(JSON.parse(text.replace(/^\uFEFF/, '')));
            this.index = buildIndex(this.entries);
            console.log(`[AnswerBank] ${this.entries.length} entries loaded`);
        } catch (error) {
            console.warn('[AnswerBank] answer-bank.json could not be read:', (error as Error)?.message);
        }
    }

    /** The question's embedding, or null when the index or the model is not ready in time. */
    private async vectorFor(question: string, deadline = LOOKUP_DEADLINE_MS): Promise<number[] | null> {
        if (!this.usesMeaning()) return null;
        const model = this.deps.embedder();
        if (this.indexed !== this.stamp || !model) {
            void this.ensureIndex();
            return null;
        }
        let timer: NodeJS.Timeout | undefined;
        try {
            return await Promise.race([
                model.embedQuery(question),
                new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), deadline); }),
            ]);
        } catch {
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    private ensureIndex(): Promise<void> {
        if (!this.usesMeaning() || this.indexed === this.stamp) return Promise.resolve();
        this.indexing ??= this.buildIndex()
            .catch((error) => { console.warn('[AnswerBank] matching by meaning is unavailable:', (error as Error)?.message); })
            .finally(() => { this.indexing = null; });
        return this.indexing;
    }

    private async buildIndex(): Promise<void> {
        const model = this.deps.embedder();
        if (!model) return; // the pipeline is still starting: the next question or meeting asks again
        // A settings change replaces the pipeline's instance, and using the old one would start a stray worker.
        const current = (): Embedder => {
            if (this.deps.embedder() !== model) throw new Error('the embedding model was replaced; indexing again later');
            return model;
        };
        const space = crypto.createHash('sha256').update(JSON.stringify([model.model, model.dimensions])).digest();
        // By text, so an edited topic embeds its own few lines and not the whole bank again.
        const known = this.readVectors(space, model.dimensions);
        // Edited while it ran: again for the new file, with every vector so far.
        while (this.indexed !== this.stamp && this.usesMeaning()) {
            const stamp = this.stamp;
            const entries = this.entries;
            // Questions are compared with questions (query prefix), and with the points (document prefix).
            const texts = [...entries.flatMap((e) => e.ask).map((text) => ({ text, ask: true })), ...entries.map((e) => ({ text: entryText(e), ask: false }))]
                .map((t) => ({ ...t, key: crypto.createHash('sha256').update(`${t.ask ? 'q' : 'p'}\0${t.text}`).digest('hex') }));
            let added = 0;
            for (const t of texts) {
                if (stamp !== this.stamp) break;
                if (known.has(t.key)) continue;
                known.set(t.key, Float32Array.from(await (t.ask ? current().embedQuery(t.text) : current().embed(t.text))));
                added++;
            }
            if (stamp !== this.stamp) continue;
            if (added) this.writeVectors(space, new Map(texts.map((t) => [t.key, known.get(t.key)!])));
            else await current().embedQuery('warm up');
            if (stamp !== this.stamp) continue;
            const vectors = texts.map((t) => known.get(t.key)!);
            const asks = vectors.length - entries.length;
            this.index = buildIndex(entries, vectors.slice(0, asks), vectors.slice(asks));
            this.indexed = stamp;
            console.log(`[AnswerBank] ready: ${entries.length} entries, ${asks} phrasings, ${added} new vectors`);
        }
    }

    /** The file: the embedding space's hash, then per text its hash and its vector. */
    private readVectors(space: Buffer, dimensions: number): Map<string, Float32Array> {
        const known = new Map<string, Float32Array>();
        try {
            const data = fs.readFileSync(path.join(this.deps.dir, VECTORS_FILE));
            const row = HASH_BYTES + dimensions * 4;
            if ((data.length - HASH_BYTES) % row !== 0 || !data.subarray(0, HASH_BYTES).equals(space)) return known;
            for (let at = HASH_BYTES; at < data.length; at += row) {
                // Copied out: a Float32Array view needs 4-byte alignment.
                known.set(data.toString('hex', at, at + HASH_BYTES), new Float32Array(new Uint8Array(data.subarray(at + HASH_BYTES, at + row)).buffer));
            }
        } catch { /* none yet */ }
        return known;
    }

    private writeVectors(space: Buffer, vectors: Map<string, Float32Array>): void {
        const file = path.join(this.deps.dir, VECTORS_FILE);
        try {
            const parts = [...vectors].flatMap(([key, v]) => [Buffer.from(key, 'hex'), Buffer.from(v.buffer, v.byteOffset, v.byteLength)]);
            fs.writeFileSync(`${file}.tmp`, Buffer.concat([space, ...parts]));
            fs.renameSync(`${file}.tmp`, file);
        } catch (error) {
            console.warn('[AnswerBank] could not cache the index:', (error as Error)?.message);
        }
    }

    /** A handful of phrasings is matched on words, so it never loads the model. */
    private usesMeaning(): boolean {
        return this.entries.reduce((n, e) => n + e.ask.length, 0) >= MIN_PHRASINGS_FOR_MEANING;
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now();
    }
}

/**
 * One bank per process. The bundler gives several output files their own copy
 * of this module; a second copy would load the model again.
 */
const SHARED = Symbol.for('natively.answerBank');
const EMBEDDER = Symbol.for('natively.answerBank.embedder');
type Shared = { [SHARED]?: AnswerBank; [EMBEDDER]?: () => Embedder | null };

/** Where the bundled model's instance comes from: the embedding pipeline, once at start-up. */
export function setAnswerBankEmbedder(source: () => Embedder | null): void {
    (globalThis as Shared)[EMBEDDER] = source;
}

export function getAnswerBank(): AnswerBank {
    const holder = globalThis as Shared;
    holder[SHARED] ??= new AnswerBank({
        dir: (require('electron') as typeof import('electron')).app.getPath('userData'),
        enabled: () => {
            const { SettingsManager } = require('../SettingsManager') as typeof import('../SettingsManager');
            return SettingsManager.getInstance().get('answerBank') !== false;
        },
        embedder: () => holder[EMBEDDER]?.() ?? null,
    });
    return holder[SHARED];
}
