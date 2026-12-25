// Words for the speech recogniser from the interview brief and the answer bank:
// what the rules pick, what the user's choices keep, the order the lists are
// joined in, and who gets them. Strings and one JSON file, no platform branches,
// so the same tests cover macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { modelTakesWords, speechRunsHere, speechWordsGoTo, wordListUse } from '../../../src/lib/speechWordList.mjs';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DIST = path.join(REPO, 'dist-electron/electron/audio');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const { pickSessionTerms, SessionTerms, NO_BRIEF } = require(path.join(DIST, 'sessionTerms.js'));
const stt = require(path.join(DIST, 'sttContextTerms.js'));

const picked = (jobDescription) => pickSessionTerms({ jobDescription }).map((s) => s.term);
const brief = (over = {}) => ({ id: 'b1', label: 'Studio', company: 'Zylotech Games', role: 'Unity Developer', jobDescription: 'We build with Photon Fusion and C#.', resumeFacts: '', instructions: '', ...over });

function setup(over = {}) {
    const dir = over.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'session terms é '));
    const s = { dir, brief: brief(), bank: [], provider: 'local-whisper', mayLeave: true, ...over };
    s.file = path.join(dir, 'session-terms.json');
    s.make = () => new SessionTerms({ dir, brief: () => s.brief, bank: () => s.bank, provider: () => s.provider, mayLeave: () => s.mayLeave });
    s.terms = s.make();
    return s;
}

test('technical terms keep their spelling', () => {
    const terms = picked('You know C++, C# and .NET, plus ASP.NET, Node.js, PostgreSQL and CI/CD. We target iOS, PS5 and WebGL with URP. Try GPT-4 too.');
    for (const t of ['C++', 'C#', '.NET', 'ASP.NET', 'Node.js', 'PostgreSQL', 'CI/CD', 'iOS', 'PS5', 'WebGL', 'URP', 'GPT-4']) assert.ok(terms.includes(t), `${t} in ${terms}`);
    assert.ok(!terms.includes('NET') && !terms.includes('C'));
});

test('a plural acronym or a possessive is the word itself, once', () => {
    const terms = picked('We tune LLMs daily. An LLM is slow, and Spotify\'s team knows it.');
    assert.ok(terms.includes('LLM'), String(terms));
    assert.ok(!terms.includes('LLMs'), String(terms));
    assert.ok(terms.includes('Spotify'));
});

test('names inside sentences are picked whole; a capital that only starts a sentence is not', () => {
    const terms = picked('You will work with Priya Raman on the Unity Job System. Performance matters here. Shipping happens weekly.');
    assert.deepEqual(new Set(terms), new Set(['Priya Raman', 'Unity Job System']));
});

test('lists give every item, the first one included', () => {
    assert.deepEqual(new Set(picked('Skills: Unity, Photon, Addressables, Jenkins\nZenject, UniTask, Odin')), new Set(['Unity', 'Photon', 'Addressables', 'Jenkins', 'Zenject', 'UniTask', 'Odin']));
});

test('ordinary sentences, headings and dates give nothing', () => {
    assert.deepEqual(picked('I led a team of five people. We shipped it on Monday, in January, at 10 AM. However, the work was hard. I\'m proud of it.'), []);
    assert.deepEqual(picked('WORK EXPERIENCE\nSenior Software Engineer\nEDUCATION\nKey Responsibilities\nWhat You Will Do'), []);
    assert.deepEqual(picked(''), []);
    assert.deepEqual(pickSessionTerms(null, []), []);
});

test('emails, phone numbers, links and long ids are never picked', () => {
    const terms = picked('Contact Me: Priya.Raman@Example.com, +91 98765 43210, (415) 555-0132, https://LinkedIn.com/in/PriyaRaman, github.com/PriyaRaman/Repo and AB1234567X.');
    assert.ok(!terms.some((t) => /example|linkedin|github|repo|\d{3}|@/i.test(t)), String(terms));
});

test('other languages: German nouns are not names, Japanese and Cyrillic text works', () => {
    const german = picked('Wir suchen eine Person mit Erfahrung in der Entwicklung von Spielen, und die Arbeit mit C# und PostgreSQL ist ein Teil der Aufgabe.');
    assert.deepEqual(new Set(german), new Set(['C#', 'PostgreSQL']));
    assert.deepEqual(new Set(picked('私は毎日UnityとC#を使います。')), new Set(['Unity', 'C#']));
    assert.ok(picked('Мы работаем вместе с командой Яндекс над большим проектом.').includes('Яндекс'));
});

test('the company comes first, then the brief, then the bank; a word is offered once', () => {
    const list = pickSessionTerms(brief(), [{ ask: ['How do you use the Frame Debugger?'], points: ['Start with Photon Fusion', 'Use C# jobs'] }]);
    assert.deepEqual(list[0], { term: 'Zylotech Games', source: 'brief' });
    assert.equal(list.filter((s) => s.term === 'C#').length, 1);
    assert.equal(list.find((s) => s.term === 'C#').source, 'brief');
    assert.equal(list.find((s) => s.term === 'Frame Debugger').source, 'bank');
});

test('a full brief and a full bank are read quickly, and the list has an end', () => {
    const long = Array.from({ length: 1200 }, (_, i) => `Widget${i}X uses a- a- a- (((`).join(' ');
    const bank = Array.from({ length: 500 }, (_, i) => ({ ask: [`What is Thing${i}Y?`], points: Array(8).fill('x'.repeat(299)) }));
    const start = Date.now();
    assert.ok(pickSessionTerms(brief({ jobDescription: long.slice(0, 12000), resumeFacts: ' .'.repeat(6000) }), bank).length <= 300);
    assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
    // Chinese has no spaces: one run of 12,000 characters held the whole app for seconds.
    const chinese = '我在该公司负责使用Unity和Photon开发多人游戏，并且优化了服务器的性能。'.repeat(400).slice(0, 12000);
    const again = Date.now();
    assert.ok(pickSessionTerms({ jobDescription: chinese, resumeFacts: chinese }).some((s) => s.term === 'Unity'));
    assert.ok(Date.now() - again < 1000, `${Date.now() - again} ms`);
});

test('accepted and removed words are kept per brief, across a restart', () => {
    const s = setup();
    assert.equal(s.terms.view().key, 'b1');
    assert.deepEqual(s.terms.forSpeech(), [], 'nothing is used before it is accepted');
    assert.equal(s.terms.choose('accept', 'b1', ['Photon Fusion', 'C#']), null);
    assert.equal(s.terms.choose('dismiss', 'b1', ['Zylotech Games']), null);
    let view = s.make().view();
    assert.deepEqual(view.accepted, ['Photon Fusion', 'C#']);
    assert.equal(view.dismissed, 1);
    assert.ok(!view.suggestions.some((x) => ['Photon Fusion', 'C#', 'Zylotech Games'].includes(x.term)));

    s.brief = brief({ id: 'b2' });
    assert.deepEqual(s.terms.forSpeech(), [], 'the other brief has its own');
    assert.ok(s.terms.view().suggestions.some((x) => x.term === 'C#'));
    s.brief = null;
    assert.equal(s.terms.view().key, NO_BRIEF);
    s.brief = brief();
    assert.deepEqual(s.terms.forSpeech(), ['Photon Fusion', 'C#']);

    assert.equal(s.terms.choose('dismiss', 'b1', ['c#']), null, 'taking a word off the list');
    assert.deepEqual(s.terms.forSpeech(), ['Photon Fusion']);
    assert.equal(s.terms.choose('restore', 'b1'), null);
    view = s.terms.view();
    assert.equal(view.dismissed, 0);
    assert.ok(view.suggestions.some((x) => x.term === 'C#'));
});

test('words on the user\'s own list are not offered', () => {
    assert.ok(!setup().terms.view(['c#']).suggestions.some((x) => x.term === 'C#'));
});

test('a choice made for another brief, or with bad arguments, changes nothing', () => {
    const s = setup();
    assert.equal(s.terms.choose('accept', 'b2', ['C#']), 'brief_changed');
    for (const [key, input] of [[7, ['C#']], ['b1', 'C#'], ['b1', []], ['b1', [{}, '<script>']], ['b1', Array(301).fill('x')]]) {
        assert.equal(s.terms.choose('accept', key, input), 'invalid_argument');
    }
    assert.equal(s.terms.choose('accept', 'b1', Array.from({ length: 101 }, (_, i) => `W${i}`)), 'list_full');
    assert.equal(fs.existsSync(s.file), false);
});

test('a damaged file is set aside; one that cannot be read or written is never replaced', () => {
    const s = setup();
    fs.writeFileSync(s.file, '{ not json');
    assert.deepEqual(s.terms.forSpeech(), []);
    assert.equal(s.terms.choose('accept', 'b1', ['C#']), null);
    assert.ok(fs.readdirSync(s.dir).some((f) => f.startsWith('session-terms.json.invalid-')));

    // A folder in the file's place: it is there, and it can be neither read nor replaced.
    const blocked = setup();
    fs.mkdirSync(blocked.file);
    assert.equal(blocked.terms.choose('accept', 'b1', ['C#']), 'not_saved');
    assert.deepEqual(blocked.terms.forSpeech(), []);
    assert.ok(fs.statSync(blocked.file).isDirectory());
});

test('the privacy setting keeps the words from a cloud recogniser, not from one on this computer', () => {
    const s = setup({ mayLeave: false });
    s.terms.choose('accept', 'b1', ['C#']);
    for (const local of ['local-whisper', 'local-server', 'apple-speech']) { s.provider = local; assert.deepEqual(s.terms.forSpeech(), ['C#'], local); }
    for (const cloud of ['deepgram', 'openai', 'something-new']) { s.provider = cloud; assert.deepEqual(s.terms.forSpeech(), [], cloud); }
    s.mayLeave = true;
    assert.deepEqual(s.terms.forSpeech(), ['C#']);
});

test('joined order: name, own dictionary, accepted words; the cap never costs the user a word', () => {
    try {
        stt.setSttContextTerms(['Evin']);
        stt.setSttDictionaryTerms([]);
        stt.setSttSessionTermsSource(() => []);
        assert.equal(stt.currentWhisperGlossaryPrompt(), '', 'the name alone sends no prompt');
        stt.setSttSessionTermsSource(() => ['Photon', 'evin']);
        assert.equal(stt.currentWhisperGlossaryPrompt(), 'Glossary: Evin, Photon.');
        stt.setSttDictionaryTerms(['Natively']);
        assert.deepEqual(stt.getSttContextTerms(), ['Evin', 'Natively', 'Photon']);
        const own = Array.from({ length: 99 }, (_, i) => `W${i}`);
        stt.setSttDictionaryTerms(own);
        assert.deepEqual(stt.getSttContextTerms(), ['Evin', ...own]);
        stt.setSttDictionaryTerms([]);
        stt.setSttSessionTermsSource(() => { throw new Error('locked'); });
        assert.deepEqual(stt.getSttContextTerms(), ['Evin'], 'a source that fails stops nothing');
    } finally {
        stt.setSttContextTerms([]);
        stt.setSttDictionaryTerms([]);
        stt.setSttSessionTermsSource(null);
    }
});

test('the card says the truth about which models use the list', () => {
    const { MODEL_CATALOG } = require(path.join(DIST, 'whisper/modelManager.js'));
    assert.ok(MODEL_CATALOG.length > 10);
    for (const m of MODEL_CATALOG) {
        // The worker's own rule: the raw engines run without a prompt, and Moonshine is skipped.
        const takes = !m.sessionLayout && !/\/moonshine-/i.test(m.id);
        assert.equal(modelTakesWords('local-whisper', m.id), takes, m.id);
    }
    const [whisper, moonshine] = ['Xenova/whisper-tiny.en', 'onnx-community/moonshine-tiny-ONNX'];
    assert.equal(wordListUse('local-whisper', [whisper, whisper]), 'all');
    assert.equal(wordListUse('local-whisper', [whisper, moonshine]), 'some');
    assert.equal(wordListUse('local-whisper', [moonshine]), 'none');
    assert.equal(wordListUse('local-server'), 'all');
    assert.equal(wordListUse('openai', ['gpt-live-transcribe']), 'none');
    assert.equal(wordListUse('openai', ['gpt-4o-transcribe']), 'all');
    assert.equal(wordListUse('elevenlabs'), 'none');
    assert.equal(speechWordsGoTo('deepgram'), 'Deepgram');
    assert.equal(speechWordsGoTo('local-server'), null);
    const { LOCAL_STT_PROVIDERS } = require(path.join(DIST, 'sttGapRecovery.js'));
    for (const id of LOCAL_STT_PROVIDERS) assert.ok(speechRunsHere(id), id);
    assert.equal(speechRunsHere('constructor'), false);
    assert.equal(speechWordsGoTo('constructor'), null);
});

test('IPC: each answer carries the whole state, and a change refreshes the recognisers', () => {
    const s = setup();
    const SHARED = Symbol.for('natively.sessionTerms');
    globalThis[SHARED] = s.terms;
    try {
        const { registerSessionTermsIpc } = require(path.join(DIST, 'sessionTermsIpc.js'));
        const handlers = {};
        let refreshed = 0;
        registerSessionTermsIpc({ refreshSpeechTerms: () => { refreshed++; } }, (channel, fn) => { handlers[channel] = fn; });
        assert.deepEqual(Object.keys(handlers).sort(), ['accept', 'dismiss', 'get', 'restore'].map((v) => `session-terms:${v}`));
        assert.equal(refreshed, 1, 'once at launch');
        const got = handlers['session-terms:get']({});
        assert.ok(got.success && got.hasMaterial && got.briefLabel === 'Studio' && got.suggestions.length > 1);
        const after = handlers['session-terms:accept']({}, got.key, ['C#']);
        assert.deepEqual([after.success, after.accepted, refreshed], [true, ['C#'], 2]);
        const bad = handlers['session-terms:accept']({}, 'other', ['C#']);
        assert.deepEqual([bad.success, bad.error, bad.accepted, refreshed], [false, 'brief_changed', ['C#'], 2]);
        assert.equal(handlers['session-terms:dismiss']({}, null, { length: 3 }).error, 'invalid_argument');
    } finally {
        delete globalThis[SHARED];
    }
});

test('wiring: launch, meeting start, a dictionary edit and a brief change all refresh', () => {
    const main = read('electron/main.ts');
    const at = main.indexOf('setSttContextTerms(nameTerms(this.currentUserName()))');
    assert.match(main.slice(at, at + 500), /this\.refreshSpeechTerms\(\);/);
    assert.match(main, /setSttSessionTermsSource\(\(\) => getSessionTerms\(\)\.forSpeech\(\)\);/);
    assert.match(read('electron/ipcHandlers.ts'), /setSttDictionaryTerms\(saved\);\s*appState\.refreshSpeechTerms\(\);/);
    assert.match(read('electron/services/interviewBrief/ipc.ts'), /refreshSpeechTerms/);
    assert.match(read('electron/services/localFeatures/index.ts'), /registerSessionTermsIpc/);
});
