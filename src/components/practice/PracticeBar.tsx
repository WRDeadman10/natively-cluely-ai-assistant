import React from 'react';
import { GraduationCap, Keyboard, Volume2 } from 'lucide-react';
import { useT } from '../../i18n';
import { OverlayBannerButton } from '../ui/OverlayBanner';
import type { Practice } from './usePractice';

/**
 * A running practice interview in the overlay: the question, its buttons and,
 * at the end, the feedback. Answers are typed in the overlay's own chat box
 * (NativelyInterface), the one place the overlay can take typing on Windows
 * without taking focus.
 */
export const PracticeBar: React.FC<{ practice: Practice; onTypeAnswer: () => void }> = ({ practice, onTypeAnswer }) => {
  const t = useT();
  const { state, typing, voice, error } = practice;
  if (!state) return null;
  const { phase, question, feedback } = state;

  const status = ((): string => {
    if (phase === 'feedback') return t('Writing your feedback…');
    if (phase === 'thinking') return t('Thinking about a follow-up question…');
    if (phase !== 'answering') return '';
    if (state.hint === 'silence') return state.voice ? t('Nothing heard yet. Check your microphone, or type your answer.') : t('Type your answer below, or press Next.');
    if (state.heard) return t('Listening. Pause for a few seconds when you are done.');
    if (typing) return t('Type your answer in the box below and press Enter.');
    return state.voice ? t('Answer out loud. Pause for a few seconds when you are done.') : t('Press Type answer to write your answer.');
  })();

  const note = ((): string => {
    if (error === 'moved_on') return t('The interview had moved on. Press Enter again to use this text for the question shown.');
    if (error) return t('That did not work. Try again.');
    if (phase === 'answering' && state.hint === 'follow_up_failed') return t('The AI model did not answer, so there was no follow-up question.');
    if (phase === 'answering' && state.hint === 'private') return t('No follow-up questions: your privacy settings keep your answers from this AI model.');
    if (phase === 'answering' && state.speak && voice !== 'ok') {
      return voice === 'none'
        ? t('This computer has no offline voice for this question, so it is only shown.')
        : t('The voice did not play, so the question is only shown.');
    }
    return '';
  })();

  const failure = state.feedbackError === 'no_answers' ? t('You answered no question, so there is nothing to give feedback on.')
    : state.feedbackError === 'private' ? t('No feedback: your privacy settings keep your answers from this AI model. Choose a local model, or change this in Settings → AI Providers.')
      : state.feedbackError ? t('No feedback: the AI model did not answer, or its reply could not be read. Check it in Settings → AI Providers.')
        : '';

  return (
    <section
      aria-label={t('Practice interview')}
      data-testid="practice-bar"
      className="no-drag mx-4 rounded-xl border px-3.5 py-3 overlay-subtle-surface overlay-text-primary"
    >
      <div className="flex items-center gap-1.5 text-[11px] font-medium overlay-text-secondary">
        <GraduationCap className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>{t('Practice interview')}</span>
        {question && (
          <span className="tabular-nums">
            {'· '}{t('Question')} {state.number} {t('of')} {state.total}{question.isFollowUp ? ` · ${t('Follow-up')}` : ''}
          </span>
        )}
      </div>

      {question && <p className="mt-1.5 text-ov-13 font-medium leading-relaxed break-words select-text">{question.text}</p>}

      {status && <p role="status" className="mt-1 text-[11px] leading-snug overlay-text-secondary">{status}</p>}
      {note && <p role={error ? 'alert' : 'status'} className="mt-1 text-[11px] leading-snug overlay-text-primary">{note}</p>}

      {feedback && (
        <div className="mt-2 space-y-2 text-ov-13 leading-relaxed select-text">
          {([
            [t('Answered well'), feedback.answeredWell],
            [t('Missing'), feedback.missing],
            [t('One improvement'), [feedback.improvement]],
          ] as Array<[string, string[]]>).filter(([, points]) => points.length > 0).map(([title, points]) => (
            <div key={title}>
              <h4 className="text-[11px] font-semibold overlay-text-secondary">{title}</h4>
              <ul className="list-disc pl-4">{points.map((point, i) => <li key={i} className="break-words">{point}</li>)}</ul>
            </div>
          ))}
          <p className="text-[11px] overlay-text-secondary">{t('Written by the AI model you chose. It can be wrong.')}</p>
        </div>
      )}
      {phase === 'done' && failure && <p role="alert" className="mt-2 text-ov-13 leading-relaxed">{failure}</p>}

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
        {phase === 'answering' && state.speak && voice !== 'none' && (
          <OverlayBannerButton onClick={practice.repeat}>
            <Volume2 className="w-3 h-3 mr-1" aria-hidden="true" />{t('Repeat')}
          </OverlayBannerButton>
        )}
        {phase === 'answering' && (
          <OverlayBannerButton
            aria-pressed={typing}
            // Windows: the press that starts typing is what turns the overlay's keyboard on.
            {...(typing ? {} : { 'data-stealth-engage': 'true' })}
            onClick={() => {
              practice.setTyping(!typing);
              if (!typing) onTypeAnswer();
            }}
          >
            <Keyboard className="w-3 h-3 mr-1" aria-hidden="true" />{typing ? t('Stop typing') : t('Type answer')}
          </OverlayBannerButton>
        )}
        {(phase === 'answering' || phase === 'thinking') && (
          <>
            <OverlayBannerButton onClick={practice.next}>{t('Next')}</OverlayBannerButton>
            <OverlayBannerButton onClick={practice.finish}>{t('Finish')}</OverlayBannerButton>
          </>
        )}
        {phase === 'done' && state.feedbackError === 'model_failed' && (
          <OverlayBannerButton onClick={practice.retryFeedback}>{t('Try again')}</OverlayBannerButton>
        )}
        {(phase === 'done' || phase === 'feedback') && (
          <OverlayBannerButton onClick={practice.close}>{phase === 'done' ? t('Close practice') : t('Close without feedback')}</OverlayBannerButton>
        )}
      </div>
    </section>
  );
};

export default PracticeBar;
