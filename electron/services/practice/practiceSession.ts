/**
 * One practice interview: asks a question, waits for the answer, asks at most
 * two follow-ups, moves on, and ends with short feedback.
 *
 * Pure and platform-free. The host (ipc.ts) puts the lines in the transcript,
 * calls the model and ends the meeting; tests supply a clock and a model.
 *
 * Every question has its own id, and what the bar sends names the question it
 * was sent for, so a double click or a late one does nothing.
 */

import type { PracticeFeedback, PracticeTurn } from './practicePrompts';

/** Quiet time that ends a spoken answer: people stop to think, so longer than for a question. */
export const ANSWER_QUIET_MS = 5_000;
/** The same after a very short answer or an unfinished sentence. */
export const UNFINISHED_QUIET_MS = 9_000;
const SHORT_ANSWER_WORDS = 8;
/** Nothing said for this long: the bar says so. It never moves on by itself. */
export const SILENCE_MS = 45_000;
/** The longest a voice may take to read a question, should its end never be reported. */
export const SPEAKING_CAP_MS = 45_000;
/** The microphone's last words of the spoken question arrive after the voice stops. */
export const SPEECH_TAIL_MS = 3_000;
export const FOLLOW_UP_TIMEOUT_MS = 30_000;
/** A model on this computer reads the whole interview first. */
export const FEEDBACK_TIMEOUT_MS = 120_000;
/** Nobody there: the microphone does not stay open. */
export const ABANDONED_MS = 15 * 60_000;
export const MAX_FOLLOW_UPS = 2;
/** After this many failures in a row the model is not asked again: each one costs a wait. */
const GIVE_UP_AFTER = 2;
export const MAX_TYPED_CHARS = 4_000;

/** MicEchoGuard judges a line from this many words on. */
const ECHO_SCRAP_WORDS = 3;

/** Microphone loudness (0..1, transcriptionPause.level) from which somebody is talking. */
export const TALKING_LEVEL = 0.02;
/** A recogniser sends some text at least this often while somebody talks: sound without any is noise. */
export const NOISE_MS = 20_000;

const SENTENCE_END = /[.?!…。？！؟]["')\]]*$/;

export type PracticePhase = 'answering' | 'thinking' | 'feedback' | 'done' | 'stopped';
export type PracticeHint = 'silence' | 'follow_up_failed' | 'private' | null;
/** A model error of any kind is 'model_failed'; 'private' is the user's own privacy setting. */
export type FeedbackError = 'no_answers' | 'model_failed' | 'private';

export interface PracticeState {
    phase: PracticePhase;
    question: { id: number; text: string; isFollowUp: boolean } | null;
    /** 1-based, of the main questions. */
    number: number;
    total: number;
    /** The microphone is transcribed; false when answers can only be typed. */
    voice: boolean;
    /** Questions are to be read aloud. */
    speak: boolean;
    /** Something of the answer was heard. */
    heard: boolean;
    hint: PracticeHint;
    feedback: PracticeFeedback | null;
    feedbackError: FeedbackError | null;
}

export interface PracticeModel {
    /** The next question to ask about these answers, or null for none. Rejects when the model fails. */
    followUp(turns: readonly PracticeTurn[], signal: AbortSignal): Promise<string | null>;
    /** Rejects when the model fails or its reply cannot be read. */
    feedback(turns: readonly PracticeTurn[], signal: AbortSignal): Promise<PracticeFeedback>;
}

export interface PracticeHost {
    /** null: the user's privacy settings keep their answers from the selected model. */
    model: PracticeModel | null;
    /** A question was asked, or an answer typed: into the transcript. */
    line(speaker: 'interviewer' | 'user', text: string): void;
    changed(state: PracticeState): void;
    /** The interview is over and only feedback is left: nothing more needs to be heard. */
    answersOver(): void;
    /** Nobody has touched it for ABANDONED_MS. */
    abandoned(): void;
    now?(): number;
    setTimer?(fn: () => void, ms: number): unknown;
    clearTimer?(handle: unknown): void;
}

/** What is saved with the meeting (practicePrompts.practiceNotes). */
export interface PracticeRecord {
    questions: number;
    answered: number;
    feedback: PracticeFeedback | null;
    /** 'stopped': the meeting was ended before the feedback was there. */
    feedbackError: FeedbackError | 'stopped' | null;
}

/** What main.ts knows of a running practice: its meeting's metadata carries this as `practice`. */
export interface PracticeLink {
    /** False: typed answers only, so no microphone is opened. */
    readonly voice: boolean;
    readonly showAnswers: boolean;
    /** A microphone line that is no echo. Returns whether it goes into the transcript. */
    heard(text: string, isFinal: boolean): boolean;
    /** How loud the microphone is now, 0..1. */
    sound(level: number): void;
    /** The question being read aloud, which the microphone hears too. */
    speaking(): string | null;
    /** The meeting is ending, whoever ended it. Sets `record`. */
    ended(): void;
    record: PracticeRecord | null;
}

type TimerName = 'quiet' | 'silence' | 'abandoned' | 'model';

export class PracticeSession {
    private phase: PracticePhase = 'answering';
    private index = -1;
    private questionId = 0;
    private question: PracticeState['question'] = null;
    private followUps = 0;
    private failures = 0;
    private readonly all: PracticeTurn[] = [];
    /** Finished lines of the answer, and the one still being said. */
    private said = '';
    private live = '';
    private hint: PracticeHint = null;
    private speakingUntil = 0;
    private feedback: PracticeFeedback | null = null;
    private feedbackError: FeedbackError | null = null;
    private request: AbortController | null = null;
    private readonly timers = new Map<TimerName, unknown>();
    /** Stopped while an answer was being given: its last words still belong in the transcript. */
    private keepTail = false;
    private soundAt = -Infinity;
    private textAt = -Infinity;
    /** The answer is being typed: only sending it, or Next, ends it. */
    private typingAnswer = false;

    constructor(
        private readonly host: PracticeHost,
        private readonly questions: readonly string[],
        private readonly opts: { voice: boolean; speak: boolean },
    ) {}

    public start(): void {
        if (this.index >= 0 || this.phase === 'stopped') return;
        this.nextMain();
    }

    public state(): PracticeState {
        return {
            phase: this.phase,
            question: this.question,
            number: Math.max(1, this.index + 1),
            total: this.questions.length,
            voice: this.opts.voice,
            speak: this.opts.speak,
            heard: this.answer() !== '',
            hint: this.hint,
            feedback: this.feedback,
            feedbackError: this.feedbackError,
        };
    }

    public turns(): PracticeTurn[] {
        return this.all.map((turn) => ({ ...turn }));
    }

    public record(): PracticeRecord {
        const settled = this.feedback !== null || this.feedbackError !== null;
        return {
            questions: this.all.length,
            answered: this.all.filter((turn) => turn.answer).length,
            feedback: this.feedback,
            feedbackError: settled ? this.feedbackError : 'stopped',
        };
    }

    /** The question while it is read aloud, and just after: the microphone hears it too. */
    public speaking(): string | null {
        return this.now() < this.speakingUntil + SPEECH_TAIL_MS ? this.question?.text ?? null : null;
    }

    /** A line from the microphone. Returns whether it belongs in the transcript. */
    public heard(text: string, isFinal: boolean): boolean {
        if (this.phase === 'stopped') return this.keepTail;
        // While the question is read out, live text and scraps are the voice: too short for
        // the echo guard to know, and taken for an answer they would end it unspoken.
        if (this.speaking() !== null && (!isFinal || text.trim().split(/\s+/).length < ECHO_SCRAP_WORDS)) return false;
        // Still talking after a pause: the answer was not over, so the follow-up waits.
        if (this.phase === 'thinking') this.back();
        if (this.phase !== 'answering') return false;
        const line = text.trim();
        if (!line) return true;
        const first = this.answer() === '';
        if (isFinal) {
            this.said = `${this.said} ${line}`.trim();
            this.live = '';
        } else {
            this.live = line;
        }
        this.textAt = this.now();
        this.touched();
        this.clear('silence');
        this.armQuiet();
        if (first || this.hint) {
            this.hint = null;
            this.emit();
        }
        return true;
    }

    /**
     * How loud the microphone is. Recognisers without live text send a line only
     * every ten seconds or so: the wait between two of them is not a pause.
     */
    public sound(level: number): void {
        if (level >= TALKING_LEVEL) this.soundAt = this.now();
    }

    /** The user started or stopped typing the answer: a few words said before it do not end it. */
    public typing(questionId: number, on: boolean): void {
        if (questionId !== this.questionId || this.phase !== 'answering') return;
        this.typingAnswer = on;
        this.touched();
        if (!on && this.answer() !== '') this.armQuiet();
    }

    /** The whole answer, typed. False: not for the question on screen. */
    public type(questionId: number, text: string): boolean {
        const line = text.replace(/\s+/g, ' ').trim().slice(0, MAX_TYPED_CHARS);
        if (this.phase !== 'answering' || questionId !== this.questionId || !line) return false;
        this.said = `${this.answer()} ${line}`.trim();
        this.live = '';
        this.host.line('user', line);
        this.touched();
        this.answered();
        return true;
    }

    /** The voice started or stopped reading the question. */
    public speech(questionId: number, speaking: boolean): void {
        if (questionId !== this.questionId || this.phase !== 'answering') return;
        this.speakingUntil = this.now() + (speaking ? SPEAKING_CAP_MS : 0);
        this.touched();
        // The time to answer starts when the question has been read.
        if (this.answer() === '') this.arm('silence', speaking ? SPEAKING_CAP_MS + SILENCE_MS : SILENCE_MS);
        else this.armQuiet();
    }

    /** The user is done with this question: on to the next, without a follow-up. */
    public next(questionId: number): boolean {
        if (questionId !== this.questionId || (this.phase !== 'answering' && this.phase !== 'thinking')) return false;
        this.touched();
        this.hint = null;
        this.keepAnswer();
        this.nextMain();
        return true;
    }

    public finish(): boolean {
        if (this.phase !== 'answering' && this.phase !== 'thinking') return false;
        this.touched();
        this.keepAnswer();
        this.finishUp();
        return true;
    }

    public retryFeedback(): boolean {
        if (this.phase !== 'done' || this.feedbackError !== 'model_failed') return false;
        this.touched();
        void this.askFeedback();
        return true;
    }

    /** The meeting ended, whoever ended it. Nothing runs after this. */
    public stop(): void {
        if (this.phase === 'stopped') return;
        this.keepTail = this.phase === 'answering';
        this.keepAnswer();
        this.settle();
        for (const name of [...this.timers.keys()]) this.clear(name);
        this.phase = 'stopped';
    }

    // ── one question ──

    private nextMain(): void {
        this.index++;
        this.followUps = 0;
        if (this.index >= this.questions.length) this.finishUp();
        else this.ask(this.questions[this.index], false);
    }

    private ask(text: string, isFollowUp: boolean): void {
        this.settle();
        this.phase = 'answering';
        this.question = { id: ++this.questionId, text, isFollowUp };
        this.all.push({ question: text, isFollowUp, answer: '' });
        this.said = '';
        this.live = '';
        this.speakingUntil = 0;
        this.typingAnswer = false;
        this.clear('quiet');
        this.arm('silence', SILENCE_MS);
        this.touched();
        this.host.line('interviewer', text);
        this.emit();
    }

    private answer(): string {
        return `${this.said} ${this.live}`.trim();
    }

    private keepAnswer(): void {
        const turn = this.all[this.all.length - 1];
        if (turn) turn.answer = this.answer() || turn.answer;
    }

    private armQuiet(): void {
        const answer = this.answer();
        const over = SENTENCE_END.test(answer) && answer.split(/\s+/).length >= SHORT_ANSWER_WORDS;
        // Not while the question is still being read out.
        const wait = Math.max(0, this.speakingUntil - this.now());
        this.arm('quiet', wait + (over ? ANSWER_QUIET_MS : UNFINISHED_QUIET_MS));
    }

    /** The answer is over: a follow-up if there is one, else the next question. */
    private answered(): void {
        this.clear('quiet');
        this.clear('silence');
        this.keepAnswer();
        const model = this.host.model;
        if (!model || this.followUps >= MAX_FOLLOW_UPS || this.failures >= GIVE_UP_AFTER) {
            this.hint = model ? null : 'private';
            this.nextMain();
            return;
        }
        this.phase = 'thinking';
        this.hint = null;
        this.emit();
        const about = this.all.slice(-(this.followUps + 1));
        void this.call(FOLLOW_UP_TIMEOUT_MS, (signal) => model.followUp(about, signal)).then((reply) => {
            if (reply === null) return;
            this.failures = 'value' in reply ? 0 : this.failures + 1;
            this.hint = 'value' in reply ? null : 'follow_up_failed';
            const question = 'value' in reply ? reply.value?.trim() : '';
            // Asked already: a small model repeats itself.
            if (question && !about.some((turn) => turn.question.toLowerCase() === question.toLowerCase())) {
                this.followUps++;
                this.ask(question, true);
            } else {
                this.nextMain();
            }
        });
    }

    private back(): void {
        this.settle();
        this.phase = 'answering';
        this.emit();
    }

    // ── the end ──

    private finishUp(): void {
        this.settle();
        this.clear('quiet');
        this.clear('silence');
        this.question = null;
        this.questionId++;
        this.index = Math.min(this.index, this.questions.length - 1);
        this.speakingUntil = 0;
        this.said = '';
        this.live = '';
        this.host.answersOver();
        void this.askFeedback();
    }

    private async askFeedback(): Promise<void> {
        const turns = this.turns();
        const model = this.host.model;
        this.hint = null;
        if (!turns.some((turn) => turn.answer)) return this.done(null, 'no_answers');
        if (!model) return this.done(null, 'private');
        this.phase = 'feedback';
        this.feedbackError = null;
        this.emit();
        const reply = await this.call(FEEDBACK_TIMEOUT_MS, (signal) => model.feedback(turns, signal));
        if (reply === null) return;
        if ('value' in reply) this.done(reply.value, null);
        else this.done(null, 'model_failed');
    }

    private done(feedback: PracticeFeedback | null, error: FeedbackError | null): void {
        this.phase = 'done';
        this.feedback = feedback;
        this.feedbackError = error;
        this.touched();
        this.emit();
    }

    // ── the model, one call at a time ──

    /** null: nobody waits for this reply any more. */
    private async call<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<{ value: T } | { failed: true } | null> {
        this.settle();
        const request = new AbortController();
        this.request = request;
        try {
            const value = await new Promise<T>((resolve, reject) => {
                this.arm('model', ms, () => reject(new Error('timeout')));
                // Also settles a model that ignores the signal.
                request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                Promise.resolve().then(() => run(request.signal)).then(resolve, reject);
            });
            return this.request === request ? { value } : null;
        } catch {
            return this.request === request ? { failed: true } : null;
        } finally {
            if (this.request === request) {
                this.request = null;
                this.clear('model');
                request.abort(); // a timed-out one stops costing time and tokens
            }
        }
    }

    private settle(): void {
        const request = this.request;
        this.request = null;
        this.clear('model');
        request?.abort();
    }

    // ── clock ──

    private onTimer(name: TimerName): void {
        if (name === 'quiet' && this.phase === 'answering' && !this.typingAnswer) {
            const stillTalking = this.soundAt + ANSWER_QUIET_MS - this.now();
            if (stillTalking > 0 && this.now() - this.textAt < NOISE_MS) this.arm('quiet', stillTalking);
            else this.answered();
        }
        if (name === 'silence' && this.phase === 'answering') {
            this.hint = 'silence';
            this.emit();
        }
        if (name === 'abandoned') this.host.abandoned();
    }

    private touched(): void {
        this.arm('abandoned', ABANDONED_MS);
    }

    private arm(name: TimerName, ms: number, fn?: () => void): void {
        this.clear(name);
        const set = this.host.setTimer ?? ((run: () => void, delay: number): unknown => setTimeout(run, delay));
        this.timers.set(name, set(() => {
            this.timers.delete(name);
            if (fn) fn(); else this.onTimer(name);
        }, ms));
    }

    private clear(name: TimerName): void {
        if (!this.timers.has(name)) return;
        const clear = this.host.clearTimer ?? ((handle: unknown): void => clearTimeout(handle as NodeJS.Timeout));
        clear(this.timers.get(name));
        this.timers.delete(name);
    }

    private now(): number {
        return this.host.now?.() ?? Date.now();
    }

    private emit(): void {
        this.host.changed(this.state());
    }
}
