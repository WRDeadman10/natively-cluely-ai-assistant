/**
 * "Keep everything on this computer": turning the switch on and off, what it
 * changes at that moment, and the checklist Settings shows for it.
 *
 * The refusing itself happens where things are sent (policy.ts says how they
 * ask) and in network.ts behind them. Nothing here deletes a key or a choice.
 * A one-click fix changes a choice because the user clicked it, and turning the
 * switch off puts the replaced one back.
 *
 * No platform branches.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isOllamaCloudModel, ON_DEVICE_MARKER_FILE, onDeviceMarkerPresent, onDeviceOnly, setOnDeviceState } from './policy';
import { linkCarriesText } from './network';
import type { OnDeviceItem, OnDeviceResult, OnDeviceStatus } from '../../../src/types/onDevice';

/** From LLMHelper.onDeviceFacts(), by the strict rule whether or not the switch is on. */
export interface OnDeviceAnswerFacts {
    kind: 'cloud' | 'endpoint' | 'ollama';
    model: string;
    staysHere: boolean;
    /** Ollama answers on this computer (always true for a custom endpoint, which is not asked). */
    running: boolean;
    /** Ollama is off, and its address is this computer: the app can start it. */
    startable?: boolean;
    /** Installed Ollama models that can chat, hosted ones left out. */
    installed: string[];
    visionModel: string | null;
}

interface Replaced { from: string; to: string }
interface ReplacedChoices { model?: Replaced; speech?: Replaced }

export interface OnDeviceDeps {
    dir: string;
    settings: {
        get(key: 'onDeviceOnly' | 'onDeviceReplaced'): any;
        set(key: 'onDeviceOnly' | 'onDeviceReplaced', value: any): boolean;
    };
    answers(): Promise<OnDeviceAnswerFacts>;
    /** Starts Ollama and waits for it. False when it is not installed or does not come up. */
    startOllama(): Promise<boolean>;
    speech(): { provider: string; name: string; staysHere: boolean; ready: boolean; localModel: string | null };
    search(): { location: 'on-device' | 'cloud' | 'unknown'; name: string | null };
    /** The MCP server or the local API is on: other programs on this computer can read meetings. */
    localProgramsMayRead(): boolean;
    model: { get(): string; set(id: string): boolean };
    provider: { get(): string; set(id: string): boolean };
    /** What has to change the moment the switch does. One that fails stops none of the others. */
    onChange: Array<{ name: string; apply: (enabled: boolean) => unknown; atLaunch?: true }>;
}

export class OnDeviceMode {
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly deps: OnDeviceDeps) {}

    /** At launch, before anything can send: the saved choice, and the parts of it that need applying. */
    public start(): void {
        // The marker outlives a damaged settings file, so the switch cannot go off unseen.
        const enabled = this.deps.settings.get('onDeviceOnly') === true || onDeviceMarkerPresent(this.deps.dir);
        setOnDeviceState(enabled);
        if (!enabled) return;
        console.log('[OnDevice] on: nothing leaves this computer');
        if (this.deps.settings.get('onDeviceOnly') !== true) this.deps.settings.set('onDeviceOnly', true);
        // The rest reads the switch when it starts.
        void this.apply(true, this.deps.onChange.filter((c) => c.atLaunch));
    }

    /** One change at a time: two quick clicks end on the last one. */
    public setEnabled(enabled: boolean): Promise<OnDeviceResult> {
        const run = this.queue.then(() => (enabled ? this.turnOn() : this.turnOff()));
        this.queue = run.catch((): undefined => undefined);
        return run;
    }

    private async turnOn(): Promise<OnDeviceResult> {
        if (onDeviceOnly()) return { success: true };
        // Still there when turning it off could not be saved: then on needs no saving.
        const onRecord = onDeviceMarkerPresent(this.deps.dir);
        try {
            if (!onRecord) fs.writeFileSync(this.marker, 'on\n');
        } catch (error) {
            console.warn('[OnDevice] could not be saved:', (error as NodeJS.ErrnoException)?.code ?? 'error');
            return { success: false, error: 'not_saved' };
        }
        if (!this.deps.settings.set('onDeviceOnly', true) && !onRecord) {
            this.removeMarker();
            return { success: false, error: 'not_saved' };
        }
        // First the refusing, then everything that follows from it.
        setOnDeviceState(true);
        console.log('[OnDevice] turned on');
        await this.apply(true);
        return { success: true };
    }

    private async turnOff(): Promise<OnDeviceResult> {
        if (!onDeviceOnly()) return { success: true };
        // Off now, whatever the disk says: a read-only profile must not lock the
        // user in. What could not be saved stays on record, all of it.
        let saved = this.deps.settings.set('onDeviceOnly', false);
        if (saved && !this.removeMarker()) {
            this.deps.settings.set('onDeviceOnly', true);
            saved = false;
        }
        this.putBack();
        setOnDeviceState(false);
        console.log(`[OnDevice] turned off${saved ? '' : ' until the next start'}`);
        await this.apply(false);
        return saved ? { success: true } : { success: true, error: 'off_until_restart' };
    }

    /** The one-click fixes. Run only because the user pressed one. */
    public async applyFix(id: unknown, name: unknown): Promise<OnDeviceResult> {
        if (id === 'use-model') {
            if (typeof name !== 'string' || !name || name.length > 200) return { success: false, error: 'invalid' };
            const facts = await this.deps.answers();
            if (!facts.installed.includes(name) || isOllamaCloudModel(name)) return { success: false, error: 'not_available' };
            return this.replace('model', this.deps.model, `ollama-${name}`);
        }
        if (id === 'start-ollama') return await this.deps.startOllama() ? { success: true } : { success: false, error: 'ollama_not_started' };
        if (id === 'use-local-speech') {
            if (!this.deps.speech().localModel) return { success: false, error: 'not_available' };
            return this.replace('speech', this.deps.provider, 'local-whisper');
        }
        return { success: false, error: 'invalid' };
    }

    private replace(what: keyof ReplacedChoices, choice: { get(): string; set(id: string): boolean }, to: string): OnDeviceResult {
        const from = choice.get();
        if (from === to) return { success: true };
        const replaced: ReplacedChoices = this.deps.settings.get('onDeviceReplaced') ?? {};
        // The first choice is the one to go back to, not an earlier fix.
        const original = replaced[what] && replaced[what].to === from ? replaced[what].from : from;
        // Remembered before it is changed: without that it could not be put back.
        if (onDeviceOnly() && !this.deps.settings.set('onDeviceReplaced', { ...replaced, [what]: { from: original, to } })) return { success: false, error: 'not_saved' };
        return choice.set(to) ? { success: true } : { success: false, error: 'not_saved' };
    }

    /** Only what a fix replaced and nobody has changed since. */
    private putBack(): void {
        const replaced: ReplacedChoices = this.deps.settings.get('onDeviceReplaced') ?? {};
        for (const [change, choice] of [[replaced.model, this.deps.model], [replaced.speech, this.deps.provider]] as const) {
            try {
                if (change && choice.get() === change.to) choice.set(change.from);
            } catch (error) {
                console.warn('[OnDevice] a choice could not be put back:', (error as Error)?.name);
            }
        }
        if (replaced.model || replaced.speech) this.deps.settings.set('onDeviceReplaced', null);
    }

    public async status(): Promise<OnDeviceStatus> {
        const enabled = onDeviceOnly();
        const facts = await this.deps.answers();
        const usable = facts.installed.includes(facts.model);
        const suggested = usable ? null : facts.installed[0] ?? null;

        const answers: OnDeviceItem = { area: 'answers', ok: true, state: 'ok', name: facts.model };
        if (!facts.staysHere) answers.state = 'cloud';
        else if (!facts.running) answers.state = 'ollama_down';
        else if (facts.kind === 'ollama' && !usable) answers.state = 'model_missing';
        answers.ok = answers.state === 'ok';
        if (!answers.ok && suggested) answers.fix = { id: 'use-model', name: suggested };
        // Installed models are only listed while it runs: without this step there is none to choose.
        else if (!answers.ok && facts.startable) answers.fix = { id: 'start-ollama', name: 'Ollama' };

        const heard = this.deps.speech();
        const speech: OnDeviceItem = { area: 'speech', ok: true, state: 'ok', name: heard.name };
        if (heard.provider === 'none') speech.state = 'off';
        else if (!heard.staysHere) speech.state = 'cloud';
        else if (!heard.ready) speech.state = 'speech_not_downloaded';
        speech.ok = speech.state === 'ok' || speech.state === 'off';
        if (speech.state === 'cloud' && heard.localModel) speech.fix = { id: 'use-local-speech', name: heard.localModel };

        const index = this.deps.search();
        const search: OnDeviceItem = index.location === 'on-device'
            ? { area: 'search', ok: true, state: 'ok', name: index.name ?? undefined }
            // Never a refusal: the built-in model takes over (EmbeddingProviderResolver).
            : { area: 'search', ok: !enabled, state: 'search_changing' };

        const screenshots: OnDeviceItem = facts.visionModel
            ? { area: 'screenshots', ok: true, state: 'ok', name: facts.visionModel }
            : { area: 'screenshots', ok: false, state: !facts.staysHere ? 'cloud' : !facts.running ? 'ollama_down' : 'no_vision' };

        const sharing: OnDeviceItem = { area: 'sharing', ok: true, state: this.deps.localProgramsMayRead() ? 'local_programs' : 'ok' };
        return { enabled, items: [answers, speech, search, screenshots, sharing] };
    }

    private async apply(enabled: boolean, changes = this.deps.onChange): Promise<void> {
        for (const change of changes) {
            try {
                await change.apply(enabled);
            } catch (error) {
                console.warn(`[OnDevice] ${change.name} did not follow the switch:`, (error as Error)?.message);
            }
        }
    }

    private get marker(): string {
        return path.join(this.deps.dir, ON_DEVICE_MARKER_FILE);
    }

    private removeMarker(): boolean {
        try {
            fs.rmSync(this.marker, { force: true });
            return true;
        } catch (error) {
            console.warn('[OnDevice] marker could not be removed:', (error as NodeJS.ErrnoException)?.code ?? 'error');
            return false;
        }
    }
}

/**
 * For every place that opens a link in the browser or a mail app: true when the
 * link carries text (a compose window, a prefilled search) and the switch is
 * on. The windows are told, so a button that did nothing says why.
 */
export function refusedOutsideLink(url: string): boolean {
    if (!onDeviceOnly() || !linkCarriesText(url)) return false;
    try {
        const { BrowserWindow } = require('electron') as typeof import('electron');
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) win.webContents.send('on-device:refused');
        }
    } catch { /* no window to tell */ }
    console.warn('[OnDevice] a link carrying text was not opened');
    return true;
}
