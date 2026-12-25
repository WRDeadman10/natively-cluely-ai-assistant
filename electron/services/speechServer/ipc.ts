/**
 * Settings > Audio for the speech provider 'local-server': its address and model
 * name, and a test. The provider itself is audio/LocalServerSTT.ts.
 *
 * Errors are codes (LocalServerUrlError, LocalServerErrorCode and the three
 * below); the panel has the words. Nothing the server answers is logged or
 * passed on.
 */

import type { RegisterFeature } from '../localFeatures';
import { LocalServerError, localServerTestClip, transcribeOnLocalServer } from '../../audio/LocalServerSTT';
import { DEFAULT_LOCAL_SERVER_MODEL, DEFAULT_LOCAL_SERVER_URL, parseLocalServerModel, parseLocalServerUrl } from '../../utils/localServerUrl';

/** A first test may load the model, but nobody watches a spinner for longer. */
const TEST_TIMEOUT_MS = 45_000;

type Parsed = { ok: true; url: string; model: string } | { ok: false; error: string };

function parseConfig(input: unknown): Parsed {
    const config = (input && typeof input === 'object' ? input : {}) as { url?: unknown; model?: unknown };
    const address = parseLocalServerUrl(config.url);
    if (address.ok === false) return { ok: false, error: address.error };
    const model = parseLocalServerModel(config.model);
    return model ? { ok: true, url: address.url, model } : { ok: false, error: 'invalid_model' };
}

export const registerSpeechServerIpc: RegisterFeature = (appState, safeHandle) => {
    const settings = () => (require('../SettingsManager') as typeof import('../SettingsManager')).SettingsManager.getInstance();

    safeHandle('speech-server:get', async () => {
        const sm = settings();
        return {
            success: true,
            url: sm.get('localSpeechServerUrl') || DEFAULT_LOCAL_SERVER_URL,
            model: sm.get('localSpeechServerModel') || DEFAULT_LOCAL_SERVER_MODEL,
        };
    });

    safeHandle('speech-server:save', async (_event, input: unknown) => {
        const config = parseConfig(input);
        if (config.ok === false) return { success: false, error: config.error };
        const { url, model } = config;
        const sm = settings();
        const before = { url: sm.get('localSpeechServerUrl'), model: sm.get('localSpeechServerModel') };
        if (!sm.set('localSpeechServerUrl', url)) return { success: false, error: 'not_saved' };
        if (!sm.set('localSpeechServerModel', model)) {
            // Both or neither: an address with another server's model name is worse than the old pair.
            sm.set('localSpeechServerUrl', before.url);
            return { success: false, error: 'not_saved' };
        }
        // The running provider was built with the old ones.
        const { CredentialsManager } = require('../CredentialsManager') as typeof import('../CredentialsManager');
        if ((before.url !== url || before.model !== model) && CredentialsManager.getInstance().getSttProvider() === 'local-server') {
            try {
                await appState.reconfigureSttProvider();
            } catch (error) {
                console.error('[SpeechServer] saved, but the running transcription was not rebuilt:', (error as Error)?.message);
                return { success: false, error: 'not_applied', url, model };
            }
        }
        return { success: true, url, model };
    });

    safeHandle('speech-server:test', async (_event, input: unknown) => {
        const config = parseConfig(input);
        if (config.ok === false) return { success: false, error: config.error };
        const startedAt = Date.now();
        try {
            await transcribeOnLocalServer(config, localServerTestClip(), { timeoutMs: TEST_TIMEOUT_MS });
            return { success: true, ms: Date.now() - startedAt };
        } catch (error) {
            return { success: false, error: error instanceof LocalServerError ? error.code : 'local_server_error' };
        }
    });
};
