/**
 * "Keep everything on this computer" (setting onDeviceOnly, off by default):
 * whether it is on, and what counts as this computer.
 *
 * While it is on, meeting audio, transcripts, prompts, screenshots, documents
 * and search text go only to this computer's own addresses (loopback) or to
 * models inside the app. Stricter than the app's older "local" checks, which
 * also accept the home or office network.
 *
 * Every feature asks onDeviceOnly() at the moment it would send. The answer
 * lives on globalThis: esbuild inlines this file into many bundles, and all of
 * them must agree. No platform branches.
 */

import fs from 'node:fs';
import path from 'node:path';

interface OnDeviceState { enabled?: boolean }

const STATE = Symbol.for('natively.onDeviceOnly');
/** Present while the switch is on: a second record, so a damaged settings.json cannot turn it off unseen. */
export const ON_DEVICE_MARKER_FILE = 'on-device-only';

function state(): OnDeviceState {
    const g = globalThis as unknown as Record<symbol, OnDeviceState | undefined>;
    return (g[STATE] ??= {});
}

/** Whether the marker is there. Unreadable counts as there: the switch fails closed. */
export function onDeviceMarkerPresent(dir: string): boolean {
    const file = path.join(dir, ON_DEVICE_MARKER_FILE);
    try {
        fs.statSync(file);
        return true;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
}

/**
 * The saved choice, or undefined while the settings store is not up yet. The
 * running store is read from its global slot: requiring SettingsManager here
 * would pull the whole store into every bundle that asks.
 */
function readSaved(): boolean | undefined {
    try {
        const { app } = require('electron') as typeof import('electron');
        if (onDeviceMarkerPresent(app.getPath('userData'))) return true;
        const settings = (globalThis as { __nativelySettingsManagerV1__?: { get(key: 'onDeviceOnly'): unknown } }).__nativelySettingsManagerV1__;
        return settings ? settings.get('onDeviceOnly') === true : undefined;
    } catch {
        return undefined;
    }
}

/** Is the switch on? Read at every send; never keep the answer. */
export function onDeviceOnly(): boolean {
    const s = state();
    if (s.enabled === undefined) s.enabled = readSaved();
    return s.enabled === true;
}

/** For OnDeviceMode (index.ts) and tests only. undefined = read the saved choice again. */
export function setOnDeviceState(enabled: boolean | undefined): void {
    state().enabled = enabled;
}

/** 127.0.0.0/8, ::1, localhost and *.localhost, as WHATWG URL or a socket writes them. */
export function isLoopbackHost(rawHost: string | null | undefined): boolean {
    const host = String(rawHost ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0') return true;
    const v4 = /^(?:::ffff:)?127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    return v4 !== null && v4.slice(1).every((n) => Number(n) <= 255);
}

export function isLoopbackUrl(url: string | null | undefined): boolean {
    try {
        return isLoopbackHost(new URL(String(url ?? '')).hostname);
    } catch {
        return false;
    }
}

/** Ollama's hosted models are listed beside the installed ones: "gpt-oss:120b-cloud", "kimi-k2.5:cloud". */
export function isOllamaCloudModel(model: string | null | undefined): boolean {
    return /[:-]cloud$/i.test(String(model ?? '').trim());
}

/**
 * Does this request body or cURL template ask for such a model? The local daemon
 * would pass the prompt on. In a JSON body only structure has a bare quote
 * around the key, so a prompt that quotes such a line does not match.
 */
export function namesCloudModel(text: string): boolean {
    return /"model"\s*:\s*"[^"\\]{1,200}[:-]cloud"/i.test(text);
}

/** Provider families whose requests always leave this computer, spelled as Settings and LLMHelper do. */
export const CLOUD_PROVIDER_FAMILIES: readonly string[] = Object.freeze([
    'natively', 'gemini', 'groq', 'openai', 'claude', 'deepseek', 'nvidia_nim', 'openrouter', 'fluxion',
    'agentrouter', 'opencode', 'codex-cli', 'antigravity',
    // Gateways the user may run here, but whose job is to pass the prompt on to a cloud provider.
    'litellm', 'ninerouter',
]);

/** Every refusal opens with this, so it is shown as written and never saved as an answer. */
export const ON_DEVICE_PREFIX = '"Keep everything on this computer" is on, so ';

/** "›", not ">": the overlay drops a line that looks like markup. */
export const onDeviceAnswerMessage = (model: string): string =>
    `${ON_DEVICE_PREFIX}nothing was sent. The selected model (${model}) runs in the cloud. Choose an Ollama model in Settings › AI Providers, or turn the switch off in Settings › General.`;

export const ON_DEVICE_SCREENSHOT_MESSAGE =
    `${ON_DEVICE_PREFIX}the screenshot was not sent. No Ollama model that reads pictures is ready: choose one in Settings › AI Providers (for example "ollama pull qwen2.5vl:7b"), then ask again.`;

export const onDeviceSpeechMessage = (provider: string): string =>
    `${ON_DEVICE_PREFIX}nothing is being transcribed. ${provider} runs in the cloud. Choose Local Models in Settings › Audio, or turn the switch off in Settings › General.`;

export const ON_DEVICE_SEND_MESSAGE = `${ON_DEVICE_PREFIX}nothing was sent. Turn it off in Settings › General to use this.`;

export function isOnDeviceRefusalText(text: string | null | undefined): boolean {
    return String(text ?? '').trimStart().startsWith(ON_DEVICE_PREFIX);
}

/** Matched by `name`: the class is inlined per bundle, so instanceof can miss. */
export class OnDeviceRefusedError extends Error {
    readonly code = 'ON_DEVICE_ONLY';
    constructor(message: string = ON_DEVICE_SEND_MESSAGE) {
        super(message);
        this.name = 'OnDeviceRefusedError';
    }
}

export function isOnDeviceRefusal(error: unknown): boolean {
    let e = error as { name?: unknown; cause?: unknown } | null | undefined;
    for (let depth = 0; e && depth < 4; depth++) {
        if (e.name === 'OnDeviceRefusedError') return true;
        e = e.cause as typeof e;
    }
    return false;
}

/** For a feature that has nothing local to fall back to: throws while the switch is on. */
export function assertMayLeaveComputer(message?: string): void {
    if (onDeviceOnly()) throw new OnDeviceRefusedError(message);
}
