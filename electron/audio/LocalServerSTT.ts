/**
 * Speech to text through a server the user runs on this computer (Speaches,
 * whisper.cpp, faster-whisper-server…), over OpenAI's POST
 * /v1/audio/transcriptions. Provider id 'local-server'.
 *
 * Audio goes to loopback only, with no key: the address is checked again for
 * every request (localServerUrl.ts), "localhost" is never looked up, redirects
 * are not followed and no proxy is used. A failure never hands the audio to
 * another provider (LOCAL_STT_PROVIDERS in sttGapRecovery.ts).
 *
 * Speech is cut at pauses and sent one clip at a time. While the server is away
 * the clips wait here (the newest MAX_WAITING_MS) and go out in order when it
 * answers again.
 *
 * Same events and methods as the other providers, plus:
 *   'recovered'  the server answered after a failure
 *
 * Platform-neutral: HTTP and arithmetic only.
 */

import { EventEmitter } from 'events';
import axios from 'axios';
import FormData from 'form-data';
import { RECOGNITION_LANGUAGES } from '../config/languages';
import { localServerEndpoint, parseLocalServerModel, parseLocalServerUrl } from '../utils/localServerUrl';
import { pcm16Rms, pcm16ToMono, wavFromPcm16 } from './pcmWav';
import { whisperTextWithoutHallucinations } from './RestSTT';
import { currentWhisperGlossaryPrompt, isGlossaryEcho } from './sttContextTerms';
import { filterHallucination } from './whisper/hallucinationFilter';
import { looksLikeLoop } from './whisper/whisperSilenceGuard';

const SAMPLE_RATE = 16_000;
/** Mono Int16 bytes a millisecond at SAMPLE_RATE. */
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000;
/** Same level as the other REST providers: below it there is no speech. */
const SILENCE_RMS = 50;
/** Quiet kept in front of the first word, so its onset is not cut off. */
const LEAD_MS = 300;
/** A pause that ends a clip when the native speech end did not. */
const PAUSE_MS = 800;
/** Once this much is held, a short pause ends it too: text comes only per clip. */
const LONG_CLIP_MS = 4_000;
const SHORT_PAUSE_MS = 250;
/** Someone who never pauses: cut at the quietest moment of the last CUT_SEARCH_MS. */
const MAX_CLIP_MS = 12_000;
const CUT_SEARCH_MS = 3_000;
/** Servers refuse less than 0.1 s. */
const MIN_CLIP_MS = 125;
/** Speech kept while the server is away: about 4 MB a channel. */
const MAX_WAITING_MS = 120_000;
/** A first request may load the model. */
const REQUEST_TIMEOUT_MS = 60_000;
const PROBE_TIMEOUT_MS = 3_000;
const RETRY_STEP_MS = 1_000;
const RETRY_MAX_MS = 5_000;
/** After this many failures in a row main has said "stopped"; more say nothing new. */
const MAX_REPORTED_FAILURES = 5;
/** A clip that waited this long at a server that does answer: the model is too slow. */
const BEHIND_MS = 20_000;
const MAX_REPLY_BYTES = 1_000_000;

export type LocalServerErrorCode =
    | 'local_server_unreachable'
    | 'local_server_timeout'
    | 'local_server_needs_key'
    | 'local_server_not_found'
    | 'local_server_redirect'
    | 'local_server_rejected'
    | 'local_server_error'
    | 'local_server_bad_reply'
    | 'local_server_address';

/**
 * What the overlay's mapper reads (src/lib/sttErrorMapper.ts): fixed words, so
 * nothing the server says reaches a log. Each starts "Local speech server".
 */
const MESSAGES: Record<LocalServerErrorCode, string> = {
    local_server_unreachable: 'Local speech server is not running or not answering.',
    local_server_timeout: 'Local speech server took too long.',
    local_server_needs_key: 'Local speech server asks for a key, and Natively never sends it one.',
    local_server_not_found: 'Local speech server does not know this address or model.',
    local_server_redirect: 'Local speech server sent the request to another address, which Natively does not follow.',
    local_server_rejected: 'Local speech server refused the audio or the model name.',
    local_server_error: 'Local speech server reported a fault.',
    local_server_bad_reply: 'Local speech server sent something that is not a transcript.',
    local_server_address: 'Local speech server address is not on this computer.',
};

/**
 * How often one clip is tried before it is given up, so a single clip the
 * server chokes on cannot hold up the rest. Not listed: kept until it gets
 * through, because the fault is the server's state, not the clip.
 */
const TRIES: Partial<Record<LocalServerErrorCode, number>> = {
    local_server_rejected: 1,
    local_server_timeout: 2,
    local_server_bad_reply: 2,
    local_server_error: 6,
};

export class LocalServerError extends Error {
    constructor(readonly code: LocalServerErrorCode, readonly aborted = false) {
        super(MESSAGES[code]);
        this.name = 'LocalServerError';
    }
}

export interface LocalServerConfig {
    url: string;
    model: string;
}

const LOOPBACK = [{ address: '127.0.0.1', family: 4 as const }, { address: '::1', family: 6 as const }];

/** Only "localhost" gets here (the other hosts allowed are IP addresses); a hosts file cannot point it elsewhere. */
function loopbackLookup(_host: string, _options: object, callback: (err: Error | null, addresses: typeof LOOPBACK) => void): void {
    setImmediate(() => callback(null, LOOPBACK));
}

/** One request, under the rules above. The base address is parsed here, every time. */
async function requestLocalServer(
    url: string,
    path: 'audio/transcriptions' | 'models',
    options: { form?: FormData; timeoutMs: number; signal?: AbortSignal },
): Promise<{ status: number; data: unknown }> {
    const address = parseLocalServerUrl(url);
    if (address.ok === false) throw new LocalServerError('local_server_address');
    try {
        const { status, data } = await axios.request({
            method: options.form ? 'POST' : 'GET',
            url: localServerEndpoint(address.url, path),
            // One buffer, so the length is known: some small servers cannot read a chunked body.
            ...(options.form ? { data: options.form.getBuffer(), headers: options.form.getHeaders() } : {}),
            timeout: options.timeoutMs,
            signal: options.signal,
            proxy: false,
            maxRedirects: 0,
            maxContentLength: MAX_REPLY_BYTES,
            lookup: loopbackLookup as never,
            validateStatus: () => true,
        });
        return { status, data };
    } catch (err) {
        // The axios error holds the request, audio included: only its code goes on.
        const code = String((err as { code?: unknown })?.code ?? '');
        if (options.signal?.aborted) throw new LocalServerError('local_server_unreachable', true);
        if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') throw new LocalServerError('local_server_timeout');
        if (code === 'ERR_BAD_RESPONSE') throw new LocalServerError('local_server_bad_reply');
        // It took the request and hung up: a crash this clip may have caused.
        if (code === 'ECONNRESET' || code === 'EPIPE') throw new LocalServerError('local_server_error');
        throw new LocalServerError('local_server_unreachable');
    }
}

/** Whether anything answers at the address. A server that is only slow counts as there. */
export async function localServerAnswers(url: string, signal?: AbortSignal): Promise<boolean> {
    try {
        await requestLocalServer(url, 'models', { timeoutMs: PROBE_TIMEOUT_MS, signal });
        return true;
    } catch (err) {
        const code = (err as LocalServerError).code;
        return code !== 'local_server_unreachable' && code !== 'local_server_address';
    }
}

function errorForStatus(status: number): LocalServerErrorCode | null {
    if (status >= 200 && status < 300) return null;
    if (status >= 300 && status < 400) return 'local_server_redirect';
    if (status === 401 || status === 403) return 'local_server_needs_key';
    if (status === 404 || status === 405) return 'local_server_not_found';
    if (status === 408 || status === 429 || status >= 500) return 'local_server_error';
    return 'local_server_rejected';
}

/** The text of one WAV file, '' for no speech. Throws LocalServerError. */
export async function transcribeOnLocalServer(
    config: LocalServerConfig,
    wav: Buffer,
    options: { language?: string; prompt?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<string> {
    const model = parseLocalServerModel(config.model);
    if (!model) throw new LocalServerError('local_server_rejected');
    const form = new FormData();
    form.append('file', wav, { filename: 'audio.wav', contentType: 'audio/wav' });
    form.append('model', model);
    form.append('response_format', 'json');
    if (options.language) form.append('language', options.language);
    if (options.prompt) form.append('prompt', options.prompt);

    const { status, data } = await requestLocalServer(config.url, 'audio/transcriptions', {
        form, timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS, signal: options.signal,
    });
    const failed = errorForStatus(status);
    if (failed) throw new LocalServerError(failed);
    // Another web app on the port can answer 200 with a page of its own.
    if (typeof (data as { text?: unknown } | null)?.text !== 'string') throw new LocalServerError('local_server_bad_reply');
    // Words Whisper makes up for a cough or a click, dropped as for the built-in local models.
    const text = filterHallucination(whisperTextWithoutHallucinations(data));
    return isGlossaryEcho(text, options.prompt ?? '') || looksLikeLoop(text) ? '' : text;
}

/** One second of a quiet tone: enough for a server to prove it takes audio, with nobody's voice in it. */
export function localServerTestClip(): Buffer {
    const pcm = Buffer.alloc(SAMPLE_RATE * 2);
    for (let i = 0; i < SAMPLE_RATE; i++) {
        pcm.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE)), i * 2);
    }
    return wavFromPcm16(pcm, SAMPLE_RATE);
}

interface HeldChunk { pcm: Buffer; ms: number; rms: number }
/** `at`: when its wait for a server that answers began. `saidAt`: when its last word was said. */
interface Clip { pcm: Buffer; ms: number; at: number; saidAt: number; tries: number }

export class LocalServerSTT extends EventEmitter {
    /** How long the end of a meeting may wait for the last words (main, waitForPendingWork). */
    readonly meetingEndWaitMs = 10_000;

    private inputRate = SAMPLE_RATE;
    private channels = 1;
    private languageKey = 'auto';
    private active = false;

    // The clip being spoken, as captured.
    private held: HeldChunk[] = [];
    private heldMs = 0;
    private heardSpeech = false;
    private quietMs = 0;

    // Clips waiting for the server; the first one is in flight while `busy`.
    private queue: Clip[] = [];
    private busy = false;
    /** One per start(): aborts what is in flight, and marks its result as stale. */
    private run: AbortController | null = null;
    private timer: NodeJS.Timeout | null = null;

    // The outage in progress.
    private failures = 0;
    private lastError: LocalServerErrorCode | null = null;
    private saidDropped = false;

    constructor(private readonly config: LocalServerConfig) {
        super();
    }

    public setSampleRate(rate: number): void {
        if (rate === this.inputRate || !(rate > 0)) return;
        this.endClip(); // held audio is at the old rate
        this.inputRate = rate;
    }

    public setAudioChannelCount(count: number): void {
        if (count === this.channels || !(count > 0)) return;
        this.endClip();
        this.channels = count;
    }

    public setRecognitionLanguage(key: string): void {
        this.languageKey = key || 'auto';
    }

    /** No credentials: nothing is ever sent but audio, language, model and word list. */
    public setCredentials(_path: string): void { /* none */ }

    public start(): void {
        if (this.active) return;
        this.active = true;
        this.busy = false;
        this.failures = 0;
        this.lastError = null;
        this.saidDropped = false;
        this.run = new AbortController();
        // A server that is not running is said now, not after the first question.
        void this.probe(this.run);
    }

    public stop(): void {
        if (!this.active) return;
        this.active = false;
        this.run?.abort();
        this.run = null;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.queue = [];
        this.resetHeld([]);
    }

    public write(chunk: Buffer): void {
        if (!this.active || chunk.length < 2) return;
        const ms = chunk.length / 2 / this.channels / this.inputRate * 1000;
        const rms = pcm16Rms(chunk);
        this.held.push({ pcm: chunk, ms, rms });
        this.heldMs += ms;
        if (rms >= SILENCE_RMS) {
            this.heardSpeech = true;
            this.quietMs = 0;
        } else {
            this.quietMs += ms;
        }
        if (!this.heardSpeech) {
            while (this.held.length > 1 && this.heldMs - this.held[0].ms >= LEAD_MS) this.heldMs -= this.held.shift()!.ms;
            return;
        }
        if (this.quietMs >= (this.heldMs >= LONG_CLIP_MS ? SHORT_PAUSE_MS : PAUSE_MS)) this.endClip();
        else if (this.heldMs >= MAX_CLIP_MS) this.endClip(this.quietestCut());
    }

    /** The native voice detection heard the end of a sentence. */
    public notifySpeechEnded(): void {
        this.endClip();
    }

    /** Sends what is held now. True when text is on its way. */
    public finalize(): boolean {
        this.endClip();
        return this.hasPendingWork();
    }

    /**
     * False while the server is away: nobody should wait for a server that is
     * off. One that only refused a clip is there, and the next clip goes to it.
     */
    public hasPendingWork(): boolean {
        return this.active && this.queue.length > 0 && (this.failures === 0 || this.lastError === 'local_server_rejected');
    }

    /** What the server has not transcribed yet, the words being said now included. Call it before stop(). */
    public takeWaiting(): Clip[] {
        this.endClip();
        return this.queue.splice(0);
    }

    /** Speech an earlier instance was still holding, sent ahead of anything new. Call it before start(). */
    public keepWaiting(clips: readonly Clip[]): void {
        this.queue.unshift(...clips.map((c) => ({ ...c, at: Date.now(), tries: 0 })));
    }

    // ── Cutting ──────────────────────────────────────────────────────────

    /** How many held chunks end at the quietest moment near the end. */
    private quietestCut(): number {
        let cut = this.held.length;
        let quietest = Infinity;
        let fromEnd = 0;
        for (let i = this.held.length - 1; i > 0 && fromEnd < CUT_SEARCH_MS; i--) {
            fromEnd += this.held[i].ms;
            if (this.held[i].rms < quietest) {
                quietest = this.held[i].rms;
                cut = i;
            }
        }
        return cut;
    }

    private resetHeld(rest: HeldChunk[]): void {
        this.held = rest;
        this.heldMs = rest.reduce((sum, c) => sum + c.ms, 0);
        this.heardSpeech = rest.some((c) => c.rms >= SILENCE_RMS);
        this.quietMs = 0;
    }

    /** Queues the first `count` held chunks as a clip; silence is dropped. */
    private endClip(count = this.held.length): void {
        if (!this.active || this.held.length === 0) return;
        const taken = this.held.slice(0, count);
        const spoken = taken.some((c) => c.rms >= SILENCE_RMS);
        this.resetHeld(this.held.slice(count));
        if (!spoken) return;
        const pcm = pcm16ToMono(Buffer.concat(taken.map((c) => c.pcm)), this.inputRate, this.channels, SAMPLE_RATE);
        const ms = pcm.length / BYTES_PER_MS;
        if (ms < MIN_CLIP_MS) return;
        const now = Date.now();
        this.queue.push({ pcm, ms, at: now, saidAt: now, tries: 0 });
        this.dropOldest();
        void this.sendNext();
    }

    private dropOldest(): void {
        let waiting = this.queue.reduce((sum, c) => sum + c.ms, 0);
        const first = this.busy ? 1 : 0; // never the one in flight
        while (waiting > MAX_WAITING_MS && this.queue.length > first + 1) {
            waiting -= this.queue.splice(first, 1)[0].ms;
            if (this.saidDropped) continue;
            this.saidDropped = true;
            this.emit('warning', { code: 'local_server_audio_dropped', message: 'The speech server was away too long; the oldest speech is no longer kept' });
        }
    }

    // ── Sending ──────────────────────────────────────────────────────────

    private async sendNext(): Promise<void> {
        const run = this.run;
        const clip = this.queue[0];
        // A retry timer is running: the server gets its pause.
        if (!run || !clip || this.busy || this.timer) return;
        this.busy = true;
        let text = '';
        let failure: LocalServerError | null = null;
        try {
            text = await transcribeOnLocalServer(this.config, wavFromPcm16(clip.pcm, SAMPLE_RATE), {
                language: this.languageKey === 'auto' ? undefined : RECOGNITION_LANGUAGES[this.languageKey]?.iso639,
                prompt: currentWhisperGlossaryPrompt(),
                signal: run.signal,
            });
        } catch (err) {
            failure = err instanceof LocalServerError ? err : new LocalServerError('local_server_bad_reply');
        }
        // Stopped (or stopped and started) meanwhile: this belongs to nobody now.
        if (this.run !== run) return;
        this.busy = false;

        if (failure) {
            const tries = TRIES[failure.code];
            if (tries && ++clip.tries >= tries) this.queue.shift();
            this.failed(failure);
            return;
        }
        this.queue.shift();
        const waitedMs = Date.now() - clip.at;
        const wasDown = this.failures > 0;
        this.serverIsBack();
        // `ageMs`: main must not take words from before an outage for live ones.
        if (text) this.emit('transcript', { text, isFinal: true, confidence: 1.0, ageMs: Date.now() - clip.saidAt });
        if (!wasDown && waitedMs > BEHIND_MS && this.queue.length > 0) this.sayBehind(waitedMs);
        if (this.run === run) void this.sendNext();
    }

    private failed(error: LocalServerError): void {
        const run = this.run;
        if (!run) return;
        this.failures++;
        const news = error.code !== this.lastError;
        this.lastError = error.code;
        this.timer = setTimeout(() => {
            this.timer = null;
            if (this.queue.length) void this.sendNext();
            else void this.probe(run);
        }, Math.min(RETRY_MAX_MS, RETRY_STEP_MS * this.failures));
        if (news || this.failures <= MAX_REPORTED_FAILURES) this.say(error);
    }

    /** Looks whether the server is there, with no audio to send: at start, and while it is away. */
    private async probe(run: AbortController): Promise<void> {
        // Only "not running" can be seen this way; any other fault shows on the next clip.
        if (this.lastError && this.lastError !== 'local_server_unreachable') return;
        const answers = await localServerAnswers(this.config.url, run.signal);
        if (this.run !== run || this.busy || this.timer) return;
        if (answers) this.serverIsBack();
        else if (this.queue.length === 0) {
            this.failed(new LocalServerError(parseLocalServerUrl(this.config.url).ok ? 'local_server_unreachable' : 'local_server_address'));
        }
        void this.sendNext();
    }

    private serverIsBack(): void {
        if (this.failures === 0) return;
        this.failures = 0;
        this.lastError = null;
        this.saidDropped = false;
        // Their wait was the outage, not a slow model (BEHIND_MS).
        for (const clip of this.queue) clip.at = Date.now();
        console.log('[LocalServerSTT] The speech server answers again');
        this.emit('recovered');
    }

    /** The code and sentence LocalWhisperSTT uses: main shows "falling behind" once a meeting. */
    private sayBehind(waitedMs: number): void {
        this.say(Object.assign(new Error(
            `Transcription is ${Math.round(waitedMs / 1000)} seconds behind: this model is too slow for this computer.`,
        ), { code: 'local_stt_behind' }));
    }

    private say(error: Error): void {
        // An 'error' nobody listens to would throw in main.
        if (this.listenerCount('error') > 0) this.emit('error', error);
    }
}
