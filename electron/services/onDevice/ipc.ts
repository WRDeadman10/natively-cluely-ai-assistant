import type { RegisterFeature } from '../localFeatures';
import { OnDeviceMode, type OnDeviceDeps } from './index';
import { closeOutsideConnections, guardWindowRequests, installOnDeviceNetworkGuard } from './network';
import { onDeviceOnly } from './policy';
import { pickLocalSpeechModel, speechStaysOnDevice } from './speech';

/** What main.ts loads when no local model was ever chosen. */
const DEFAULT_LOCAL_SPEECH_MODEL = 'Xenova/whisper-tiny.en';

/** Settings > General > Keep everything on this computer. */
export const registerOnDeviceIpc: RegisterFeature = (appState, safeHandle) => {
    const { app, BrowserWindow, session } = require('electron') as typeof import('electron');
    const { SettingsManager } = require('../SettingsManager') as typeof import('../SettingsManager');
    const { CredentialsManager } = require('../CredentialsManager') as typeof import('../CredentialsManager');
    const { sttProviderName } = require('../../audio/sttFailover') as typeof import('../../audio/sttFailover');
    const settings = SettingsManager.getInstance();
    const credentials = CredentialsManager.getInstance();
    const llm = () => appState.processingHelper.getLLMHelper();
    const broadcast = (channel: string, payload?: unknown): void => {
        for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(channel, payload);
    };

    const chosenSpeechModel = (): string => settings.get('localWhisperModel') || DEFAULT_LOCAL_SPEECH_MODEL;
    const localSpeechModel = (): string | null => {
        const { getAvailableModels } = require('../../audio/whisper/modelManager') as typeof import('../../audio/whisper/modelManager');
        const { detectHardware } = require('../../audio/whisper/hardwareDetect') as typeof import('../../audio/whisper/hardwareDetect');
        const installed = getAvailableModels().filter((m) => m.status === 'available').map((m) => m.id);
        return pickLocalSpeechModel(installed, chosenSpeechModel(), detectHardware().recommendedModel);
    };

    const deps: OnDeviceDeps = {
        dir: app.getPath('userData'),
        settings: { get: (key) => settings.get(key), set: (key, value) => settings.set(key, value) },
        answers: () => llm().onDeviceFacts(),
        startOllama: async () => {
            const { OllamaManager } = require('../OllamaManager') as typeof import('../OllamaManager');
            await OllamaManager.getInstance().ensureRunning({ reason: 'user-action', selectedModel: llm().getCurrentModel(), url: process.env.OLLAMA_URL });
            for (let i = 0; i < 24; i++) {
                if (await llm().isOllamaReachable()) return true;
                await new Promise((resolve) => setTimeout(resolve, 500));
            }
            return false;
        },
        speech: () => {
            const provider = credentials.getSttProvider();
            const localModel = localSpeechModel();
            return {
                provider,
                name: provider === 'local-whisper' && localModel ? localModel : sttProviderName(provider),
                staysHere: speechStaysOnDevice(provider, credentials.getOpenAiSttBaseUrl()),
                // What a meeting loads is the chosen model, not one that merely could be used.
                ready: provider !== 'local-whisper' || localModel === chosenSpeechModel(),
                localModel,
            };
        },
        search: () => {
            const index = appState.getRAGManager()?.getEmbeddingPipeline().getActiveProviderDescription();
            return { location: index?.location ?? 'unknown', name: index?.model ?? null };
        },
        localProgramsMayRead: () => {
            const { getConnectionsStore } = require('../outputs/outputsIpc') as typeof import('../outputs/outputsIpc');
            return getConnectionsStore().mcpSettings().enabled === true;
        },
        model: {
            get: () => credentials.getDefaultModel(),
            // The same steps as the model picker's 'set-default-model'.
            set: (id) => {
                credentials.setDefaultModel(id);
                if (credentials.getDefaultModel() !== id) return false;
                llm().setModel(id, [...(credentials.getCurlProviders() || []), ...(credentials.getCustomProviders() || [])]);
                if (llm().isUsingOllama()) void llm().prewarmPromptCache().catch((): void => undefined);
                appState.sendModelChanged(id);
                broadcast('credentials-changed');
                return true;
            },
        },
        provider: {
            get: () => credentials.getSttProvider(),
            set: (id) => {
                // The button named an installed model: make it the chosen one when the chosen one is not installed.
                const model = id === 'local-whisper' ? localSpeechModel() : null;
                if (model && model !== chosenSpeechModel() && !settings.set('localWhisperModel', model)) return false;
                if (!credentials.setSttProvider(id as Parameters<typeof credentials.setSttProvider>[0])) return false;
                void appState.reconfigureSttProvider().catch((e: Error) => console.warn('[OnDevice] speech was not rebuilt:', e?.message));
                broadcast('credentials-changed');
                return true;
            },
        },
        onChange: [
            { name: 'window requests', atLaunch: true, apply: (on) => guardWindowRequests(session.defaultSession, on) },
            // Before the speech providers are rebuilt: an open speech socket would keep sending until then.
            { name: 'open connections', apply: (on) => { if (on) closeOutsideConnections(); } },
            // Before speech, which can take seconds in a meeting: a phone gets the transcript until then.
            // Not awaited: it is cut off at once, but one that does not hang up would hold up the rest.
            {
                name: 'phone view',
                apply: () => { void (require('../PhoneMirrorService') as typeof import('../PhoneMirrorService')).PhoneMirrorService.getInstance().followOnDeviceSwitch().catch((e: Error) => console.warn('[OnDevice] phone view did not follow the switch:', e?.message)); },
            },
            { name: 'speech', apply: () => appState.reconfigureSttProvider() },
            {
                name: 'memory server',
                apply: (on) => {
                    const memory = (require('../HindsightManager') as typeof import('../HindsightManager')).HindsightManager.getInstance();
                    if (on) memory.stopSync();
                    else if (!appState.getUndetectable()) void memory.start();
                },
            },
            {
                name: 'windows',
                apply: (on) => {
                    broadcast('on-device:changed', { enabled: on });
                    broadcast('screen-understanding-mode-changed', settings.getScreenUnderstandingMode());
                },
            },
            {
                name: 'search index',
                apply: () => {
                    const rag = appState.getRAGManager();
                    if (!rag) return;
                    const { buildEmbeddingConfig } = require('../../rag/embeddingConfigIdentity') as typeof import('../../rag/embeddingConfigIdentity');
                    // Not awaited: choosing a provider can take seconds, and the card shows it as changing.
                    void rag.initializeEmbeddings(buildEmbeddingConfig())
                        .then(() => { appState.scheduleModeReferenceIndexRetry?.(); return rag.retryPendingEmbeddings?.(); })
                        .catch((e: Error) => console.warn('[OnDevice] search index was not switched:', e?.message));
                },
            },
        ],
    };

    installOnDeviceNetworkGuard();
    const mode = new OnDeviceMode(deps);
    mode.start();

    const guarded = <A extends unknown[]>(run: (...args: A) => Promise<object>) => async (_event: unknown, ...args: A) => {
        try {
            return await run(...args);
        } catch (error) {
            console.warn('[OnDevice] request failed:', (error as Error)?.name);
            return { success: false, error: 'failed' };
        }
    };
    safeHandle('on-device:status', guarded(async () => ({ success: true, ...(await mode.status()) })));
    safeHandle('on-device:enabled', async () => onDeviceOnly());
    safeHandle('on-device:set-enabled', guarded(async (enabled: unknown) =>
        (typeof enabled === 'boolean' ? mode.setEnabled(enabled) : { success: false, error: 'invalid' })));
    safeHandle('on-device:fix', guarded(async (id: unknown, name: unknown) => mode.applyFix(id, name)));
};
