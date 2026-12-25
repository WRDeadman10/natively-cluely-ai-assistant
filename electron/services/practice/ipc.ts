/**
 * Practice interviews in the running app: where the questions come from, the
 * model calls, and the bar's buttons. The rest is in practiceRunner.ts and
 * practiceSession.ts. Logs carry codes and counts, never what was said.
 */

import fs from 'node:fs';
import type { RegisterFeature } from '../localFeatures';
import { answeredOnThisDevice, isScopeDenied, readProviderScopePolicy } from '../../context-intelligence/policies/provider-scope-policy';
import type { ProviderDataScope } from '../../llm/ProviderRouter';
import { parseBank, type BankEntry } from '../answerBank/bankCore';
import { feedbackPrompt, followUpPrompt, parseFeedback, parseFollowUp, parseQuestions, questionsPrompt, type PracticePrompt } from './practicePrompts';
import { PracticeError, PracticeRunner, type PracticeRequest } from './practiceRunner';
import type { PracticeModel } from './practiceSession';
import { PRACTICE_ROLES, STARTER_QUESTIONS, pickRandom } from './starterQuestions';

const MAX_BANK_BYTES = 2 * 1024 * 1024;

/** The bank's topics, for their phrasings; [] when there is no readable bank. */
function bankEntries(): BankEntry[] {
    try {
        const { getAnswerBank } = require('../answerBank') as typeof import('../answerBank');
        const { file } = getAnswerBank();
        if (fs.statSync(file).size > MAX_BANK_BYTES) return [];
        return parseBank(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
    } catch {
        return [];
    }
}

function interviewBrief(): import('../interviewBrief').InterviewBriefStore {
    return (require('../interviewBrief') as typeof import('../interviewBrief')).getInterviewBrief();
}

/** What says something about the user goes to a model on this computer, or as the privacy settings allow. */
const maySend = (scopes: ProviderDataScope[]): boolean =>
    answeredOnThisDevice() || !scopes.some((scope) => isScopeDenied(scope, readProviderScopePolicy()));

const ANSWER_SCOPES: ProviderDataScope[] = ['transcript', 'profile_history'];

export const registerPracticeIpc: RegisterFeature = (appState, safeHandle) => {
    /** The selected model, on the ordinary chat path. Rejects when it fails, stops early or says nothing. */
    const ask = async (prompt: PracticePrompt, scopes: ProviderDataScope[], signal: AbortSignal): Promise<string> => {
        const llm = appState.processingHelper?.getLLMHelper?.();
        if (!llm) throw new Error('no_model');
        // Neither the profile nor the mode's own instructions belong in these.
        const { stream, outcome } = llm.streamChatWithOutcome(
            prompt.user, undefined, undefined, prompt.system, true /* ignoreKnowledgeMode */, true /* skipModeInjection */, scopes, signal,
        );
        let reply = '';
        for await (const chunk of stream) reply += chunk;
        if (signal.aborted) throw new Error('aborted');
        if (outcome.truncated || !reply.trim()) throw new Error('no_reply');
        return reply;
    };

    const model: PracticeModel = {
        followUp: async (turns, signal) => parseFollowUp(await ask(followUpPrompt(turns), ANSWER_SCOPES, signal)),
        feedback: async (turns, signal) => {
            const feedback = parseFeedback(await ask(feedbackPrompt(turns), ANSWER_SCOPES, signal));
            if (!feedback) throw new Error('unreadable');
            return feedback;
        },
    };

    const questions = async (request: PracticeRequest, signal: AbortSignal): Promise<string[]> => {
        if (request.source === 'starter') return pickRandom(STARTER_QUESTIONS[request.role].questions, request.count);
        if (request.source === 'bank') return pickRandom(bankEntries(), request.count).map((entry) => pickRandom(entry.ask, 1)[0]);
        const brief = interviewBrief().textForPrompt({ local: answeredOnThisDevice() });
        if (!brief) throw new PracticeError('no_brief');
        if (!maySend(['profile_history'])) throw new PracticeError('private');
        const written = parseQuestions(
            await ask(questionsPrompt(brief, request.count), ['profile_history'], signal).catch(() => { throw new PracticeError('model_failed'); }),
            request.count,
        );
        if (!written.length) throw new PracticeError('model_failed');
        return written;
    };

    const canListen = (): boolean => {
        const { CredentialsManager } = require('../CredentialsManager') as typeof import('../CredentialsManager');
        return CredentialsManager.getInstance().getSttProvider() !== 'none' && !appState.getAmbientChatEnabled();
    };

    const runner = new PracticeRunner({
        meetingActive: () => appState.getIsMeetingActive() || appState.hasPendingMeetingStart(),
        startMeeting: (metadata) => appState.startMeeting(metadata),
        isPractising: (link) => appState.isPractising(link),
        endMeeting: () => { appState.endMeeting({ quiet: true }).catch((error) => console.error('[Practice] could not end:', (error as Error)?.message)); },
        line: (speaker, text) => appState.addPracticeLine(speaker, text),
        stopListening: () => { appState.setTranscriptionPaused(true); },
        changed: (state) => appState.broadcast('practice:changed', state),
        canListen,
        questions,
        title: (request) => `Practice interview: ${request.source === 'starter' ? STARTER_QUESTIONS[request.role].label : request.source === 'bank' ? 'answer bank' : 'interview brief'}`,
        model: () => (maySend(ANSWER_SCOPES) ? model : null),
    });

    type Session = NonNullable<ReturnType<PracticeRunner['running']>>;
    /** Never throws to the window. */
    const guarded = (run: (...args: unknown[]) => unknown) => async (_event: unknown, ...args: unknown[]): Promise<unknown> => {
        try {
            return await run(...args);
        } catch (error) {
            console.error('[Practice] a request failed:', (error as Error)?.message);
            return { success: false, error: 'failed' };
        }
    };
    /** A button of the bar: 'stale' when the practice has already moved on. */
    const press = (act: (session: Session, ...args: unknown[]) => boolean) => guarded((...args) => {
        const session = runner.running();
        if (!session) return { success: false, error: 'not_running' };
        return act(session, ...args) ? { success: true } : { success: false, error: 'stale' };
    });

    safeHandle('practice:options', guarded(() => ({
        success: true,
        roles: PRACTICE_ROLES.map((id) => ({ id, label: STARTER_QUESTIONS[id].label })),
        bankTopics: bankEntries().length,
        hasBrief: interviewBrief().active() !== null,
        canListen: canListen(),
        // Builds with Auto Answer have their own switch for it; there What to Answer is pressed by hand.
        canShowAnswers: appState.getHandsFreeAnswers().available,
        meetingActive: appState.getIsMeetingActive() || appState.hasPendingMeetingStart(),
    })));
    safeHandle('practice:start', guarded((request) => runner.start(request)));
    safeHandle('practice:cancel', guarded(() => ({ success: runner.cancel() })));
    safeHandle('practice:state', guarded(() => runner.state()));
    safeHandle('practice:next', press((session, questionId) => session.next(questionId as number)));
    safeHandle('practice:answer', press((session, questionId, text) => typeof text === 'string' && session.type(questionId as number, text)));
    safeHandle('practice:speech', press((session, questionId, speaking) => {
        session.speech(questionId as number, speaking === true);
        return true;
    }));
    safeHandle('practice:typing', press((session, questionId, on) => {
        session.typing(questionId as number, on === true);
        return true;
    }));
    safeHandle('practice:finish',press((session) => session.finish()));
    safeHandle('practice:retry-feedback', press((session) => session.retryFeedback()));
    safeHandle('practice:close', guarded(async () => {
        if (!runner.running()) return { success: false, error: 'not_running' };
        await appState.endMeeting();
        return { success: true };
    }));
};
