import { useCallback, useEffect, useRef, useState } from 'react';
import type { PracticePressed } from '../../../electron/services/practice/practiceApi';
import type { PracticeState } from '../../../electron/services/practice/practiceSession';
import { pickLocalVoice } from '../../lib/practiceVoice.mjs';

/**
 * The practice interview running in this overlay (main: services/practice), and
 * the voice that reads its questions. Main decides everything else; the
 * question is always on screen, so a computer without a voice loses nothing.
 */

/** getVoices() is empty until the system has listed them. */
const VOICES_WAIT_MS = 1_500;
/** A voice that has not begun by now is not going to. */
const START_WAIT_MS = 5_000;

export type PracticeVoice = 'ok' | 'none' | 'failed';
export type PracticeError = 'moved_on' | 'failed' | null;

export interface Practice {
  state: PracticeState | null;
  /** What is sent from the chat box is the answer to the question. */
  typing: boolean;
  setTyping: (on: boolean) => void;
  voice: PracticeVoice;
  error: PracticeError;
  /** Resolves false when the text was not taken and must stay in the box. */
  submitTyped: (text: string) => Promise<boolean>;
  repeat: () => void;
  next: () => void;
  finish: () => void;
  retryFeedback: () => void;
  close: () => void;
}

function localVoice(text: string): Promise<SpeechSynthesisVoice | null> {
  const synth = window.speechSynthesis;
  if (!synth) return Promise.resolve(null);
  const pick = () => pickLocalVoice(synth.getVoices(), text, navigator.language);
  if (synth.getVoices().length > 0) return Promise.resolve(pick());
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      synth.removeEventListener('voiceschanged', done);
      resolve(pick());
    };
    const timer = setTimeout(done, VOICES_WAIT_MS);
    synth.addEventListener('voiceschanged', done);
  });
}

export function usePractice(): Practice {
  const [state, setState] = useState<PracticeState | null>(null);
  const [typing, setTyping] = useState(false);
  const [voice, setVoice] = useState<PracticeVoice>('ok');
  const [error, setError] = useState<PracticeError>(null);
  /** Stops the reading under way; Chromium drops an utterance nothing refers to. */
  const stopReading = useRef<(() => void) | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    const api = window.electronAPI?.practice;
    if (!api) return;
    let live = true;
    let pushed = false;
    const off = api.onChanged((next) => { pushed = true; setState(next); setError(null); });
    // A reloaded overlay picks up the practice it was showing.
    api.state().then((now) => { if (live && !pushed && now?.phase) setState(now); }).catch(() => { });
    return () => { live = false; off(); };
  }, []);

  const running = state !== null;
  const typedOnly = state !== null && !state.voice;
  useEffect(() => {
    setTyping(typedOnly);
    setVoice('ok');
  }, [running, typedOnly]);

  const read = useCallback((id: number, text: string) => {
    stopReading.current?.();
    let over = false;
    let started = false;
    let utterance: SpeechSynthesisUtterance | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const report = (speaking: boolean) => { void window.electronAPI?.practice?.speech(id, speaking).catch(() => { }); };
    const end = (result?: PracticeVoice) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      if (stopReading.current === stop) stopReading.current = null;
      if (started) report(false);
      if (result) setVoice(result);
    };
    const stop = () => {
      end();
      if (utterance) window.speechSynthesis?.cancel();
    };
    stopReading.current = stop;
    void localVoice(text).then((chosen) => {
      if (over) return;
      if (!chosen) { end('none'); return; }
      utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = chosen;
      utterance.lang = chosen.lang;
      utterance.onstart = () => {
        if (over) return;
        clearTimeout(timer);
        started = true;
        report(true);
      };
      utterance.onend = () => end('ok');
      utterance.onerror = () => end('failed');
      timer = setTimeout(() => { end('failed'); window.speechSynthesis.cancel(); }, START_WAIT_MS);
      window.speechSynthesis.speak(utterance);
    }).catch(() => end('failed'));
  }, []);

  // Each question once, as it is asked; whatever ends the question ends the reading.
  // Not by phase: going on talking brings 'thinking' back to the same question, and it is not read again.
  const asked = state?.question ?? null;
  const speak = state?.speak === true;
  const askedId = asked?.id;
  const askedText = asked?.text;
  useEffect(() => {
    if (askedId === undefined || !askedText) return;
    if (speak) read(askedId, askedText);
    return () => { stopReading.current?.(); };
  }, [askedId, askedText, speak, read]);

  const press = useCallback(async (act: (api: NonNullable<typeof window.electronAPI.practice>) => Promise<PracticePressed>): Promise<PracticePressed> => {
    const api = window.electronAPI?.practice;
    const result = api ? await act(api).catch((): PracticePressed => ({ success: false, error: 'failed' })) : { success: false, error: 'failed' as const };
    // 'stale' is a second click on something already done; 'not_running' takes the bar away by itself.
    if (result.error === 'failed') setError('failed');
    return result;
  }, []);

  const questionId = state?.question?.id;
  // While an answer is typed, a pause in speech does not end it (main moved on, and Enter answered the next question).
  useEffect(() => {
    if (questionId === undefined || typedOnly) return;
    void window.electronAPI?.practice?.typing(questionId, typing).catch(() => { });
  }, [questionId, typing, typedOnly]);
  const submitTyped = useCallback(async (text: string): Promise<boolean> => {
    if (questionId === undefined || sending.current) return false;
    sending.current = true;
    try {
      const result = await press((api) => api.answer(questionId, text));
      if (result.error === 'stale') setError('moved_on');
      if (result.success && !typedOnly) setTyping(false);
      return result.success;
    } finally {
      sending.current = false;
    }
  }, [questionId, typedOnly, press]);

  return {
    state, typing: typing && state?.phase === 'answering', setTyping, voice, error, submitTyped,
    repeat: () => { if (askedId !== undefined && askedText) read(askedId, askedText); },
    next: () => { if (questionId !== undefined) void press((api) => api.next(questionId)); },
    finish: () => { void press((api) => api.finish()); },
    retryFeedback: () => { void press((api) => api.retryFeedback()); },
    close: () => { void press((api) => api.close()); },
  };
}
