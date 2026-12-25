/**
 * What the overlay says when an answer could not come from this computer: Ollama
 * is not running, the model is missing, or "Keep everything on this computer"
 * refused a cloud model. Each sentence names the cause and the next step, and is
 * shown as written.
 *
 * The openings are fixed so the answer paths recognise the sentence and never
 * store it as an answer (isProviderTransportError), and so the overlay can take
 * back a duplicate (LOCAL_NOTICE_STARTS in src/lib/chatFailure.mjs, checked by test).
 * "›" and not ">": the overlay drops a line that looks like markup.
 */

import { isLoopbackUrl, isOnDeviceRefusalText, ON_DEVICE_PREFIX } from '../services/onDevice/policy';

// Up to the second sentence, not just the opening: a cloud model asked about
// Ollama also answers "Ollama is not running, so …", and that is an answer.
const OLLAMA_NOTICE_RE = /^Ollama (?:is not running on this computer\. Open the Ollama app \(or run|did not answer at .+?\. Check that it is running there|has no model called ".*?"\. Run "ollama pull |needs more memory to run ".*?"\. Close other apps|stopped before it finished\. Check that the Ollama app|took more than a minute to read the screenshot with ".*?"\. Ask again|took more than two minutes with ".*?"\. Choose|could not answer with ".*?"\. Restart the Ollama app|has no model that reads pictures(?: \(.+? reads text only\))?\. Run "ollama pull )/;

/** Every fixed opening, for the renderer's list and its test. */
export const LOCAL_NOTICE_STARTS: readonly string[] = Object.freeze([
  ON_DEVICE_PREFIX,
  'Ollama is not running on this computer. Open the Ollama app (or run ',
  'Ollama did not answer at ',
  'Ollama has no model called "',
  'Ollama needs more memory to run "',
  'Ollama stopped before it finished. Check that the Ollama app ',
  'Ollama took more than a minute to read the screenshot with "',
  'Ollama took more than two minutes with "',
  'Ollama could not answer with "',
  'Ollama has no model that reads pictures',
]);

export function isLocalAnswerNotice(text: string | null | undefined): boolean {
  const t = String(text ?? '').trim();
  // One short line, always: a real answer about Ollama is longer than that.
  if (!t || t.length > 420 || t.includes('\n')) return false;
  return OLLAMA_NOTICE_RE.test(t) || isOnDeviceRefusalText(t);
}

/** An answer failure already worded for the person asking. Matched by name: the class is inlined per bundle. */
export class LocalAnswerError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'LocalAnswerError';
  }
}

/** The sentence inside an error, however the fallback engine wrapped it, or null. */
export function localNoticeFrom(error: unknown): string | null {
  let e = error as { message?: unknown; firstProviderError?: unknown; cause?: unknown } | null | undefined;
  for (let depth = 0; e && depth < 5; depth++) {
    const message = typeof e === 'string' ? e : e.message;
    if (typeof message === 'string' && isLocalAnswerNotice(message)) return message.trim();
    e = (e.firstProviderError ?? e.cause) as typeof e;
  }
  return null;
}

function codesOf(error: unknown): string {
  const seen: string[] = [];
  const visit = (e: any, depth: number): void => {
    if (!e || depth > 4) return;
    seen.push(String(e.code ?? ''), String(e.name ?? ''), String(e.message ?? ''));
    visit(e.cause, depth + 1);
    // "localhost" tries ::1 and 127.0.0.1: the reason is on each attempt.
    if (Array.isArray(e.errors)) for (const inner of e.errors) visit(inner, depth + 1);
  };
  visit(error, 0);
  return seen.join(' ');
}

export const ollamaNotRunning = (url: string): string => {
  if (isLoopbackUrl(url)) return 'Ollama is not running on this computer. Open the Ollama app (or run "ollama serve" in a terminal), then ask again.';
  let host = 'its address';
  try { host = new URL(url).host; } catch { /* the plain words stay */ }
  return `Ollama did not answer at ${host}. Check that it is running there and that this computer can reach it, then ask again.`;
};

export const ollamaModelMissing = (model: string): string =>
  `Ollama has no model called "${model}". Run "ollama pull ${model}" in a terminal, or choose another model in Settings › AI Providers.`;

export const ollamaNoVisionModel = (model: string): string =>
  `Ollama has no model that reads pictures${model ? ` (${model} reads text only)` : ''}. Run "ollama pull qwen2.5vl:7b" in a terminal, then ask again.`;

export const ollamaVisionTooSlow = (model: string): string =>
  `Ollama took more than a minute to read the screenshot with "${model}". Ask again: the model is loaded now, so the next one is faster.`;

/** What went wrong with an Ollama request, and what to do. Provider text is never quoted. */
export function ollamaFailureMessage(error: unknown, about: { model: string; url: string }): string {
  const text = codesOf(error);
  if (/does(?: not|n't) support (?:image|vision)|images? (?:is|are)? ?not supported|missing data required for image/i.test(text)) return ollamaNoVisionModel(about.model);
  if (/\b404\b|model\b[^\n]{0,120}?\bnot found/i.test(text)) return ollamaModelMissing(about.model);
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/.test(text)) return ollamaNotRunning(about.url);
  if (/more system memory|out of memory|unable to allocate|insufficient memory/i.test(text)) {
    return `Ollama needs more memory to run "${about.model}". Close other apps, or choose a smaller model in Settings › AI Providers.`;
  }
  if (/ECONNRESET|UND_ERR_SOCKET|terminated|other side closed|socket hang up|fetch failed/i.test(text)) {
    return 'Ollama stopped before it finished. Check that the Ollama app is still open, then ask again.';
  }
  if (/TimeoutError|timed out|timeout/i.test(text)) {
    return `Ollama took more than two minutes with "${about.model}". Choose a smaller model in Settings › AI Providers, or ask again.`;
  }
  return `Ollama could not answer with "${about.model}". Restart the Ollama app, then ask again.`;
}
