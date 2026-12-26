// "Keep everything on this computer" (electron/services/onDevice). Codes only:
// the words are in src/components/settings/OnDeviceCard.tsx.

export type OnDeviceArea = 'answers' | 'speech' | 'search' | 'screenshots' | 'sharing';

export type OnDeviceState =
    | 'ok'
    /** Speech is switched off altogether. */
    | 'off'
    /** The chosen model or provider runs elsewhere. */
    | 'cloud'
    | 'ollama_down'
    | 'model_missing'
    | 'speech_not_downloaded'
    /** The search index moves to the built-in model. */
    | 'search_changing'
    | 'no_vision'
    /** Nothing leaves, but the user lets programs on this computer read meetings. */
    | 'local_programs';

/** Applied only when the user presses it. */
export interface OnDeviceFix { id: 'use-model' | 'use-local-speech' | 'start-ollama'; name: string }
export interface OnDeviceItem { area: OnDeviceArea; ok: boolean; state: OnDeviceState; name?: string; fix?: OnDeviceFix }
export interface OnDeviceStatus { enabled: boolean; items: OnDeviceItem[] }
export type OnDeviceStatusResult = ({ success: true } & OnDeviceStatus) | { success: false; error: string };
/** 'off_until_restart' comes with success: it is off, but that could not be saved. */
export interface OnDeviceResult { success: boolean; error?: 'not_saved' | 'not_available' | 'invalid' | 'failed' | 'off_until_restart' | 'ollama_not_started' }
