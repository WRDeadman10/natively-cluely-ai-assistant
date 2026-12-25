export function speechRunsHere(provider: string): boolean;
export function speechWordsGoTo(provider: string): string | null;
export function modelTakesWords(provider: string, modelId: string): boolean;
export function wordListUse(provider: string, models?: readonly string[]): 'all' | 'some' | 'none';
export function wordListIsPrompt(provider: string): boolean;
