/**
 * Which speech choices keep the audio on this computer. Pure apart from the
 * switch itself, and used wherever a speech provider is built: the meeting's
 * two channels (main.ts), recovery and failover (sttRecoveryTranscribers.ts),
 * and dictation.
 */

import { sttProviderName } from '../../audio/sttFailover';
import { LOCAL_STT_PROVIDERS } from '../../audio/sttGapRecovery';
import { isLoopbackUrl, onDeviceOnly, onDeviceSpeechMessage } from './policy';

/** `openAiBaseUrl`: the OpenAI choice can point at the user's own server, which counts only on loopback. */
export function speechStaysOnDevice(provider: string, openAiBaseUrl?: string | null): boolean {
    return provider === 'none' || LOCAL_STT_PROVIDERS.has(provider) || (provider === 'openai' && isLoopbackUrl(openAiBaseUrl));
}

/** The local model to offer: the chosen one, else the one meant for this computer, else any that is installed. */
export function pickLocalSpeechModel(installed: readonly string[], chosen: string, recommended: string): string | null {
    return [chosen, recommended].find((id) => installed.includes(id)) ?? installed[0] ?? null;
}

/** Why this provider may not hear anything now, for the overlay, or null when it may. */
export function onDeviceSpeechRefusal(provider: string, openAiBaseUrl?: string | null): string | null {
    if (!onDeviceOnly() || speechStaysOnDevice(provider, openAiBaseUrl)) return null;
    return onDeviceSpeechMessage(provider === 'natively' ? 'Natively' : sttProviderName(provider));
}
