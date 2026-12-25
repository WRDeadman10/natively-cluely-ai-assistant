/**
 * IPC for the suggested speech words (Settings > Audio, sessionTerms.ts). Every
 * answer carries the whole state, so the card never shows a choice that was not
 * saved. No platform branches.
 */

import type { AppState } from '../main';
import type { SafeHandle } from '../services/localFeatures';
import type { SessionTermsState } from '../../src/types/sessionTerms';
import { getSessionTerms } from './sessionTerms';
import { getSttContextTerms, whisperGlossaryPrompt } from './sttContextTerms';

/** The card shows this many at a time; the rest move up as the user decides. */
const SHOWN = 40;

const EMPTY: Omit<SessionTermsState, 'success'> = {
    key: '', briefLabel: null, hasMaterial: false, accepted: [], suggestions: [], more: 0, dismissed: 0, cloudAllowed: true, listed: 0, fitPrompt: 0,
};

function state(error?: SessionTermsState['error']): SessionTermsState {
    try {
        const session = getSessionTerms();
        const listed = getSttContextTerms();
        const { suggestions, ...view } = session.view(listed);
        const prompt = whisperGlossaryPrompt(listed);
        return {
            success: !error,
            ...(error ? { error } : {}),
            ...view,
            suggestions: suggestions.slice(0, SHOWN),
            more: Math.max(0, suggestions.length - SHOWN),
            cloudAllowed: session.cloudAllowed(),
            listed: listed.length,
            fitPrompt: prompt ? prompt.split(', ').length : 0,
        };
    } catch (err) {
        console.warn('[SessionTerms] the words could not be read:', (err as NodeJS.ErrnoException)?.code ?? 'error');
        return { success: false, error: 'unavailable', ...EMPTY };
    }
}

export function registerSessionTermsIpc(appState: AppState, safeHandle: SafeHandle): void {
    // From the start: the recognisers are built at launch, before any meeting.
    appState.refreshSpeechTerms();

    safeHandle('session-terms:get', () => state());
    const choose = (action: 'accept' | 'dismiss' | 'restore') => (_event: unknown, key: unknown, terms: unknown): SessionTermsState => {
        let error: SessionTermsState['error'];
        try {
            error = getSessionTerms().choose(action, key, terms ?? []) ?? undefined;
            // A recogniser that is running takes the new list at once where it can.
            if (!error) appState.refreshSpeechTerms();
        } catch {
            error = 'not_saved';
        }
        return state(error);
    };
    safeHandle('session-terms:accept', choose('accept'));
    safeHandle('session-terms:dismiss', choose('dismiss'));
    safeHandle('session-terms:restore', choose('restore'));
}
