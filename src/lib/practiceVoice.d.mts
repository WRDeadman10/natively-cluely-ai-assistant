export function questionLanguage(text: string): string;
export function pickLocalVoice<V extends { lang: string; localService: boolean; default?: boolean }>(
  voices: readonly V[],
  text: string,
  preferredLang?: string,
): V | null;
