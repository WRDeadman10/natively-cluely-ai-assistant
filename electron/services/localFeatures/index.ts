/**
 * The interview tools of the source build, registered in one place. Each one is
 * a module with its own IPC file; one that fails to load drops only itself.
 *
 * They run on the user's own keys or on local models, need no account, and are
 * separate from the Pro features (Modes, Profile Intelligence, Auto Answer).
 * No platform branches here.
 */

import type { AppState } from '../../main';

export type SafeHandle = (channel: string, listener: (event: any, ...args: any[]) => Promise<any> | any) => void;
export type RegisterFeature = (appState: AppState, safeHandle: SafeHandle) => void;

export function registerLocalFeaturesIpc(appState: AppState, safeHandle: SafeHandle): void {
    const features: Array<[string, () => RegisterFeature]> = [
        ['interview brief', () => (require('../interviewBrief/ipc') as typeof import('../interviewBrief/ipc')).registerInterviewBriefIpc],
        ['answer style', () => (require('../answerStyle/ipc') as typeof import('../answerStyle/ipc')).registerAnswerStyleIpc],
        ['answer bank editor', () => (require('../answerBank/ipc') as typeof import('../answerBank/ipc')).registerAnswerBankEditorIpc],
        ['practice', () => (require('../practice/ipc') as typeof import('../practice/ipc')).registerPracticeIpc],
        ['on-device mode', () => (require('../onDevice/ipc') as typeof import('../onDevice/ipc')).registerOnDeviceIpc],
        ['document attach', () => (require('../documentAttach/ipc') as typeof import('../documentAttach/ipc')).registerDocumentAttachIpc],
        ['speech server', () => (require('../speechServer/ipc') as typeof import('../speechServer/ipc')).registerSpeechServerIpc],
        ['speech words', () => (require('../../audio/sessionTermsIpc') as typeof import('../../audio/sessionTermsIpc')).registerSessionTermsIpc],
    ];
    for (const [name, load] of features) {
        try {
            load()(appState, safeHandle);
        } catch (error) {
            console.error(`[LocalFeatures] ${name} is unavailable:`, (error as Error)?.message);
        }
    }
}
