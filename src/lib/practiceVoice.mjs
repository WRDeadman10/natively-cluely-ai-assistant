// The voice that reads practice questions aloud (components/practice).
//
// Only a voice that runs on this computer (`localService`): Chromium also lists
// online ones, and those send the text away to be spoken. None in the
// question's language: null, and the question is only shown.
//
// Pure. The same on macOS and Windows; which voices exist differs per computer.

/** The language a question is written in, from its script; English for the Latin one. */
export function questionLanguage(text) {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja';
  if (/[\uac00-\ud7af]/.test(text)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(text)) return 'zh';
  if (/[\u0400-\u04ff]/.test(text)) return 'ru';
  if (/[\u0600-\u06ff]/.test(text)) return 'ar';
  if (/[¿¡ñ]/i.test(text)) return 'es';
  if (/[ãõ]/i.test(text)) return 'pt';
  return 'en';
}

/**
 * @template {{ lang: string, localService: boolean, default?: boolean }} V
 * @param {readonly V[]} voices
 * @param {string} text
 * @param {string} [preferredLang] the system's own, "en-GB": picks the accent
 * @returns {V | null}
 */
export function pickLocalVoice(voices, text, preferredLang = '') {
  const lang = questionLanguage(text);
  const norm = (value) => String(value || '').toLowerCase().replace('_', '-');
  const usable = voices.filter((v) => v.localService === true && norm(v.lang).split('-')[0] === lang);
  return usable.find((v) => norm(v.lang) === norm(preferredLang))
    ?? usable.find((v) => v.default)
    ?? usable[0]
    ?? null;
}
