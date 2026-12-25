/** `window.electronAPI.practice`: the same shape for preload.ts and the renderer. Types only. */

import type { PracticeRequest, PracticeStartError } from './practiceRunner';
import type { PracticeState } from './practiceSession';
import type { PracticeRole } from './starterQuestions';

export interface PracticeOptions {
    success: boolean;
    error?: string;
    roles?: Array<{ id: PracticeRole; label: string }>;
    /** Topics in the answer bank. */
    bankTopics?: number;
    /** An interview brief is active. */
    hasBrief?: boolean;
    /** Answers can be spoken: speech recognition is set up and Ambient AI Chat is off. */
    canListen?: boolean;
    /** Suggested answers can appear by themselves in this build. */
    canShowAnswers?: boolean;
    meetingActive?: boolean;
}

/** 'stale': the practice had already moved on. 'not_running': it is over. */
export type PracticePressed = { success: boolean; error?: 'stale' | 'not_running' | 'failed' };

export interface PracticeApi {
    options: () => Promise<PracticeOptions>;
    start: (request: PracticeRequest) => Promise<{ success: boolean; error?: PracticeStartError | 'failed' }>;
    cancel: () => Promise<{ success: boolean }>;
    state: () => Promise<PracticeState | null>;
    next: (questionId: number) => Promise<PracticePressed>;
    answer: (questionId: number, text: string) => Promise<PracticePressed>;
    speech: (questionId: number, speaking: boolean) => Promise<PracticePressed>;
    typing: (questionId: number, on: boolean) => Promise<PracticePressed>;
    finish: () => Promise<PracticePressed>;
    retryFeedback: () => Promise<PracticePressed>;
    close: () => Promise<PracticePressed>;
    onChanged: (callback: (state: PracticeState | null) => void) => () => void;
}
