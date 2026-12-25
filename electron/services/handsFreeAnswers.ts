/**
 * Hands-free answers: presses What to Answer when the other person finishes a
 * question.
 *
 * For builds without the premium submodule, where Auto Answer does not exist.
 * It is not Auto Answer: no judge model, no drafts, no access of its own. It
 * reads the interviewer's transcript, waits for a pause, and asks for exactly
 * the answer the What-to-Answer shortcut gives.
 *
 * Pure and platform-free: the same on macOS and Windows. The caller (main.ts)
 * supplies the press and says when one may land; tests supply the clock.
 */

/** Quiet time after a finished sentence before it counts as the end of the question. */
export const QUIET_MS = 1_000;
/** The same for text with no closing punctuation: more of the sentence may be coming. */
export const UNFINISHED_QUIET_MS = 2_200;
/** How often, and for how long, a question waits while an answer streams or the overlay is hidden. */
export const RETRY_MS = 400;
export const MAX_WAIT_MS = 10_000;
/** After a press, a line this late is a new one (providers that send no live text). */
const PRESS_COVERS_MS = 1_500;
/** A longer silence starts a new utterance: old words never join a new question. */
const STALE_MS = 10_000;
const MAX_CHARS = 600;
/** The user is answering for themselves: this many words in one line drop the question. */
const USER_ANSWER_WORDS = 8;

const SENTENCE_END = /[.?!…。？！؟]["')\]]*$/;
const QUESTION_MARK = /[?？؟]["')\]]*$/;
/** Between sentences only: "Node.js" and "99.95%" are not two sentences. */
const SENTENCE_BREAK = /(?<=[.?!…؟]["')\]]*)\s+|(?<=[。？！])/;
const LEAD_IN = /^(?:(?:so|and|but|or|ok|okay|uh|um|now|then|yeah|yes|alright|right|well|also|great|good|perfect|thanks|thank you|please|first|next|hi|hello|hey)\b[\s,]*)+/i;
const AUX = 'is|are|was|were|do|does|did|can|could|would|should|will|have|has|had';
/**
 * Asked without a question mark ("And why this role."), judged on how the
 * sentence opens. Narrow on purpose: a wrong hit is an answer nobody asked for,
 * on the user's own key ("What a great answer.", "What you did there was great.").
 */
const OPENS_AS_QUESTION = new RegExp(
    '^(?:'
    + String.raw`(?:what|how|why|when|where|who|which)(?:'s|'re|\s+(?:${AUX}))\b`
    + String.raw`|what\s+(?!(?:i|we|you|they|he|she|it|a|an|the)\b)(?:\w+\s+){1,4}(?:do|did|are|have|would|can|could|will)\s+you\b`
    + String.raw`|(?:what|how)\s+about\b|how\s+(?:many|much|long|often)\b|what\s+(?:draws|drew|brings|brought|made|makes|motivates)\s+you\b`
    + String.raw`|why\s+(?:this|that|us|our|here|not|did)\b`
    + String.raw`|which\s+\w+\s+(?:${AUX})\b`
    + String.raw`|(?:are|were|do|did|can|could|would|will|have)\s+you\b`
    + String.raw`|(?:tell|walk|talk|take)\s+(?:me|us)\s+(?:about|through|how|why|what|a\s+(?:bit|little))\b`
    + String.raw`|(?:explain|describe|give\s+(?:me|us)\s+an?\s+example)\b`
    + ')',
    'i',
);

/** Whether this speech asks something. Any one sentence of it is enough. */
export function asksSomething(speech: string): boolean {
    const sentences = speech.split(SENTENCE_BREAK).filter(Boolean);
    return sentences.some((raw) => {
        const sentence = raw.trim();
        if (sentence.split(/\s+/).length < 2 && !/[？。]/.test(sentence)) return false;
        return QUESTION_MARK.test(sentence) || OPENS_AS_QUESTION.test(sentence.replace(LEAD_IN, ''));
    });
}

export interface HandsFreeHost {
    /** False while an answer streams or the overlay cannot be seen. */
    canPress(): boolean;
    /** Ask for an answer, as the What-to-Answer shortcut does. */
    press(): void;
    now?(): number;
    setTimer?(fn: () => void, ms: number): unknown;
    clearTimer?(handle: unknown): void;
}

export class HandsFreeAnswers {
    /** Finished lines not answered yet. */
    private speech = '';
    /** The line still being spoken, as last heard. */
    private live = '';
    /** An answer was asked for while a line was unfinished: its final adds nothing new. */
    private lineAnswered = false;
    private pressedAt: number | null = null;
    private lastHeardAt = 0;
    private waitingSince: number | null = null;
    private timer: unknown = null;

    constructor(private readonly host: HandsFreeHost) {}

    /** Every live transcript segment, in order. */
    public hear(speaker: 'interviewer' | 'user', text: string, isFinal: boolean): void {
        const line = text.trim();
        if (!line) return;
        if (speaker === 'user') {
            if (isFinal && line.split(/\s+/).length >= USER_ANSWER_WORDS) this.drop();
            return;
        }
        const now = this.now();
        if (now - this.lastHeardAt > STALE_MS) {
            this.speech = '';
            this.live = '';
            this.lineAnswered = false;
        }
        this.lastHeardAt = now;
        const answered = this.lineAnswered
            || (isFinal && !this.live && this.pressedAt !== null && now - this.pressedAt < PRESS_COVERS_MS);
        if (isFinal) {
            this.lineAnswered = false;
            this.live = '';
        }
        if (answered) return;
        // Still talking, also after a question: whatever they add belongs to it.
        this.waitingSince = null;
        if (isFinal) this.speech = `${this.speech} ${line}`.trim().slice(-MAX_CHARS);
        else this.live = line;
        this.arm(SENTENCE_END.test(this.heard()) ? QUIET_MS : UNFINISHED_QUIET_MS);
    }

    /** An answer to everything heard so far was asked for, by the user or by this. */
    public pressed(): void {
        this.lineAnswered = this.lineAnswered || this.live !== '';
        this.pressedAt = this.now();
        this.drop();
    }

    /** Forget everything: a meeting started or ended, or the switch went off. */
    public reset(): void {
        this.drop();
        this.lineAnswered = false;
        this.pressedAt = null;
    }

    private drop(): void {
        this.disarm();
        this.speech = '';
        this.live = '';
        this.waitingSince = null;
    }

    private heard(): string {
        return `${this.speech} ${this.live}`.trim();
    }

    private onQuiet(): void {
        this.timer = null;
        if (!asksSomething(this.heard())) {
            // A finished statement is done with; half a sentence may still become a question.
            if (!this.live && SENTENCE_END.test(this.speech)) this.speech = '';
            return;
        }
        const now = this.now();
        if (!this.host.canPress()) {
            this.waitingSince ??= now;
            if (now - this.waitingSince >= MAX_WAIT_MS) this.pressed();
            else this.arm(RETRY_MS);
            return;
        }
        this.pressed();
        this.host.press();
    }

    private arm(ms: number): void {
        this.disarm();
        const set = this.host.setTimer ?? ((fn: () => void, delay: number): unknown => setTimeout(fn, delay));
        this.timer = set(() => this.onQuiet(), ms);
    }

    private disarm(): void {
        if (this.timer === null) return;
        const clear = this.host.clearTimer ?? ((h: unknown): void => clearTimeout(h as NodeJS.Timeout));
        clear(this.timer);
        this.timer = null;
    }

    private now(): number {
        return this.host.now?.() ?? Date.now();
    }
}
