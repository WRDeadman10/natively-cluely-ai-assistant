/**
 * Starts and ends practice interviews: one at a time, and never over a real
 * meeting. A practice IS a meeting, started with `metadata.practice`, so the
 * overlay and the suggested answers behave as they do in a call.
 *
 * Pure: ipc.ts supplies the app. No platform branches.
 */

import { asksSomething } from '../handsFreeAnswers';
import { PracticeSession, type PracticeLink, type PracticeModel, type PracticeState } from './practiceSession';
import { isPracticeRole, type PracticeRole } from './starterQuestions';

export type PracticeSource = 'starter' | 'bank' | 'brief';
export type PracticeStartError =
    | 'invalid_argument' | 'busy' | 'meeting_active' | 'cancelled'
    | 'no_questions' | 'no_brief' | 'private' | 'model_failed'
    | 'mic_denied' | 'start_failed';

export interface PracticeRequest {
    source: PracticeSource;
    role: PracticeRole;
    count: number;
    voice: boolean;
    speak: boolean;
    showAnswers: boolean;
    audio: { inputDeviceId: string | null; outputDeviceId: string | null };
}

export const MAX_QUESTIONS = 10;
const QUESTIONS_TIMEOUT_MS = 120_000;

/** Why the questions could not be made, as a code the user gets a sentence for. */
export class PracticeError extends Error {
    constructor(public readonly code: PracticeStartError) { super(code); }
}

export interface PracticeApp {
    meetingActive(): boolean;
    startMeeting(metadata: Record<string, unknown>): Promise<void>;
    /** The meeting that is running is this practice, and not another one that got in first. */
    isPractising(link: PracticeLink): boolean;
    endMeeting(): void;
    line(speaker: 'interviewer' | 'user', text: string): void;
    stopListening(): void;
    changed(state: PracticeState | null): void;
    /** A speech provider is set up and the app may capture audio. */
    canListen(): boolean;
    questions(request: PracticeRequest, signal: AbortSignal): Promise<string[]>;
    title(request: PracticeRequest): string;
    /** Read at every use: the user may switch models during the practice. */
    model(): PracticeModel | null;
    now?(): number;
    setTimer?(fn: () => void, ms: number): unknown;
    clearTimer?(handle: unknown): void;
}

const isDevice = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.length <= 512);

/** What the renderer sent, checked. */
export function readRequest(raw: unknown): PracticeRequest | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const audio = (r.audio ?? {}) as Record<string, unknown>;
    if (r.source !== 'starter' && r.source !== 'bank' && r.source !== 'brief') return null;
    if (!isPracticeRole(r.role)) return null;
    if (!Number.isInteger(r.count) || (r.count as number) < 1 || (r.count as number) > MAX_QUESTIONS) return null;
    if (typeof r.voice !== 'boolean' || typeof r.speak !== 'boolean' || typeof r.showAnswers !== 'boolean') return null;
    if (typeof audio !== 'object' || !isDevice(audio.inputDeviceId) || !isDevice(audio.outputDeviceId)) return null;
    return {
        source: r.source, role: r.role, count: r.count as number,
        voice: r.voice, speak: r.speak, showAnswers: r.showAnswers,
        audio: { inputDeviceId: (audio.inputDeviceId as string) || null, outputDeviceId: (audio.outputDeviceId as string) || null },
    };
}

/** A phrasing as it is asked: an answer bank also holds "tell me about yourself" and bare topics. */
export function asQuestion(text: string): string {
    const line = text.replace(/\s+/g, ' ').trim();
    const spoken = line.charAt(0).toUpperCase() + line.slice(1);
    return asksSomething(spoken) ? spoken : `${spoken.replace(/[.,;:!\s]+$/, '')}?`;
}

export class PracticeRunner {
    private preparing: AbortController | null = null;
    private session: PracticeSession | null = null;

    constructor(private readonly app: PracticeApp) {}

    public state(): PracticeState | null {
        return this.session?.state() ?? null;
    }

    public running(): PracticeSession | null {
        return this.session;
    }

    public busy(): boolean {
        return this.preparing !== null || this.session !== null;
    }

    public async start(raw: unknown): Promise<{ success: boolean; error?: PracticeStartError }> {
        const request = readRequest(raw);
        if (!request) return { success: false, error: 'invalid_argument' };
        if (this.busy()) return { success: false, error: 'busy' };
        if (this.app.meetingActive()) return { success: false, error: 'meeting_active' };
        const preparing = new AbortController();
        this.preparing = preparing;
        try {
            const questions = (await this.questionsFor(request, preparing)).map(asQuestion).slice(0, request.count);
            if (preparing.signal.aborted) throw new PracticeError('cancelled');
            if (!questions.length) throw new PracticeError('no_questions');
            // Writing the questions takes a while: a real meeting may have started, and it stays untouched.
            if (this.app.meetingActive()) throw new PracticeError('meeting_active');
            await this.begin(request, questions);
            return { success: true };
        } catch (error) {
            const code = error instanceof PracticeError ? error.code : 'start_failed';
            console.warn(`[Practice] not started: ${code}`);
            return { success: false, error: code };
        } finally {
            this.preparing = null;
        }
    }

    /** Stop writing questions. A practice already running is not touched. */
    public cancel(): boolean {
        this.preparing?.abort();
        return this.preparing !== null;
    }

    private async questionsFor(request: PracticeRequest, preparing: AbortController): Promise<string[]> {
        const set = this.app.setTimer ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
        const clear = this.app.clearTimer ?? ((handle: unknown): void => clearTimeout(handle as NodeJS.Timeout));
        const call = new AbortController();
        let timer: unknown;
        try {
            return await new Promise<string[]>((resolve, reject) => {
                timer = set(() => reject(new PracticeError('model_failed')), QUESTIONS_TIMEOUT_MS);
                preparing.signal.addEventListener('abort', () => reject(new PracticeError('cancelled')), { once: true });
                this.app.questions(request, call.signal).then(resolve, reject);
            });
        } finally {
            clear(timer);
            call.abort();
        }
    }

    private async begin(request: PracticeRequest, questions: string[]): Promise<void> {
        const { app } = this;
        const voice = request.voice && app.canListen();
        const session: PracticeSession = new PracticeSession({
            get model() { return app.model(); },
            line: (speaker, text) => app.line(speaker, text),
            changed: (state) => { if (this.session === session) app.changed(state); },
            answersOver: () => app.stopListening(),
            abandoned: () => app.endMeeting(),
            now: app.now,
            setTimer: app.setTimer,
            clearTimer: app.clearTimer,
        }, questions, { voice, speak: request.speak });
        const link: PracticeLink = {
            voice,
            showAnswers: request.showAnswers,
            heard: (text, isFinal) => session.heard(text, isFinal),
            sound: (level) => session.sound(level),
            speaking: () => session.speaking(),
            ended: () => {
                session.stop();
                link.record ??= session.record();
                if (this.session !== session) return;
                this.session = null;
                app.changed(null);
            },
            record: null,
        };
        this.session = session;
        try {
            await app.startMeeting({ title: app.title(request), source: 'manual', audio: request.audio, practice: link });
            // Stop pressed while it started: it is over, and there is nothing to say about it.
            if (link.record) return;
            if (!app.isPractising(link)) throw new PracticeError('meeting_active');
        } catch (error) {
            link.ended();
            if (error instanceof PracticeError) throw error;
            throw new PracticeError((error as { code?: string } | null)?.code === 'mic-permission-denied' ? 'mic_denied' : 'start_failed');
        }
        session.start();
        console.log(`[Practice] started: ${questions.length} questions, ${voice ? 'spoken' : 'typed'} answers`);
    }
}
