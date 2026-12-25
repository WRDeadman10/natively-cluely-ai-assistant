// The suggested speech words, as main hands them to Settings > Audio
// (electron/audio/sessionTermsIpc.ts). Shared by the preload bridge and the renderer.

export interface SuggestedTerm {
    term: string;
    source: 'brief' | 'bank';
}

export type SessionTermsError = 'invalid_argument' | 'brief_changed' | 'list_full' | 'not_saved';

export interface SessionTermsState {
    success: boolean;
    error?: SessionTermsError | 'unavailable';
    /** The brief the words belong to; sent back with every choice. */
    key: string;
    briefLabel: string | null;
    /** There is an active brief or an answer bank to take words from. */
    hasMaterial: boolean;
    accepted: string[];
    suggestions: SuggestedTerm[];
    /** Suggestions beyond the ones listed. */
    more: number;
    dismissed: number;
    /** False: the privacy setting keeps the accepted words from a cloud recogniser. */
    cloudAllowed: boolean;
    /** Words on the whole list, and how many of them, from the start, fit a Whisper prompt. */
    listed: number;
    fitPrompt: number;
}
