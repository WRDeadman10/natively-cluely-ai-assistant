// Which speech recognisers use the word list (electron/audio/sttContextTerms.ts)
// and which of them run on this computer. One answer for the Dictionary card
// (Settings > Audio) and for the main process, which keeps words taken from the
// interview brief away from a cloud recogniser when that scope is off. Pure, and
// the same on macOS and Windows.

/** Recognisers that run here: nothing given to them leaves the computer. */
const ON_DEVICE = new Set(['none', 'local-whisper', 'apple-speech', 'local-server']);

/** Cloud recognisers that take the list, by the name the user knows them by. */
const CLOUD_WITH_LIST = {
    natively: 'Natively',
    deepgram: 'Deepgram',
    soniox: 'Soniox',
    google: 'Google',
    groq: 'Groq',
    openai: 'OpenAI',
};

/** An id this build does not know counts as a cloud one: the careful answer. */
export function speechRunsHere(provider) {
    return ON_DEVICE.has(provider);
}

/** The cloud service the words go to, or null when they stay here or are not used. */
export function speechWordsGoTo(provider) {
    return Object.hasOwn(CLOUD_WITH_LIST, provider) ? CLOUD_WITH_LIST[provider] : null;
}

/**
 * Whisper reads the list as its prompt; so do OpenAI's per-turn models. Of the
 * built-in models only Whisper and Distil-Whisper have a prompt: Moonshine,
 * Parakeet, Nemotron and Cohere run without one (whisper/whisperWorker.ts).
 * OpenAI's live model has no field for it (OpenAIStreamingSTT.ts).
 */
export function modelTakesWords(provider, modelId) {
    if (provider === 'local-whisper') return /whisper/i.test(modelId);
    if (provider === 'openai') return modelId !== 'gpt-live-transcribe';
    return true;
}

/**
 * 'all', 'some' or 'none' of the models in use take the list. `models`: the ones
 * chosen for the microphone and the computer's sound; empty while not known.
 */
export function wordListUse(provider, models = []) {
    if (provider !== 'local-whisper' && provider !== 'local-server' && !speechWordsGoTo(provider)) return 'none';
    const taking = models.filter((id) => modelTakesWords(provider, id)).length;
    if (taking === models.length) return 'all';
    return taking ? 'some' : 'none';
}

/** The list travels as a Whisper prompt, which holds only the first few dozen words. */
export function wordListIsPrompt(provider) {
    return provider === 'local-whisper' || provider === 'local-server' || provider === 'groq' || provider === 'openai';
}
