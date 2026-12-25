// Answers from Ollama on this computer: what is said when it cannot answer, the
// time a local screenshot gets, and the image warm-up that never delays one.
// A fake Ollama on loopback; platform-free.
// Run via: npm run build:electron && node --test electron/services/__tests__/LocalOllamaAnswers2026_12_25.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ask, dist, fakeCredentials, fakeOllama, helper, isolateSingletons, LLMHelper, png, require } from './fakeOllamaHarness.mjs';
import { LOCAL_NOTICE_STARTS as RENDERER_STARTS } from '../../../src/lib/chatFailure.mjs';

const notice = require(dist('llm/localAnswerNotice.js'));
const { isProviderTransportError } = require(dist('llm/answerPolish.js'));
const { accountOrSetupUserMessage } = require(dist('llm/providerErrorClassifier.js'));
const deadlines = require(dist('llm/liveDeadlines.js'));
const { runStreamingFallback } = require(dist('llm/streamFallbackEngine.js'));
const { DEFAULT_VISION_FALLBACK_CONFIG } = require(dist('llm/visionStreamFallback.js'));

isolateSingletons();
// A port that was just free: connecting to it is refused, like a stopped Ollama.
const CLOSED = await new Promise((resolve) => {
  const server = require('node:http').createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(`http://127.0.0.1:${port}`)); });
});
/** The harness stands in for the screenshot chain; here the real one runs, with no cloud provider set up. */
const visionHelper = (url, model) => {
  const h = Object.assign(helper(url, model), { modelVersionManager: { getAllVisionTiers: () => [] }, codexCliConfig: { enabled: false }, isCodexAvailable: () => false, antigravityFallbackModel: () => null, maybeProbeSelectedVision: () => {} });
  delete h.streamVisionWithFallback;
  return h;
};
const failure = async (run) => { try { await run(); } catch (e) { return e; } return assert.fail('expected a failure'); };
const withOllama = async (models, opts, run) => {
  const o = fakeOllama(models, opts);
  try { await run(o, await o.start()); } finally { await o.stop(); }
};

describe('Ollama cannot answer', () => {
  test('not running: the overlay is told exactly that, and what to do', async () => {
    fakeCredentials();
    const e = await failure(() => ask(helper(CLOSED, 'qwen3.5:9b'), 'q'));
    assert.match(notice.localNoticeFrom(e), /^Ollama is not running on this computer\. Open the Ollama app/);
    assert.equal(accountOrSetupUserMessage(e), notice.localNoticeFrom(e), 'shown as written');
    assert.match(notice.localNoticeFrom(await failure(() => ask(visionHelper(CLOSED, 'qwen3.5:9b'), 'q', [png]))), /^Ollama is not running/, 'a screenshot too');
  });
  test('a model that is not installed is named, with the command that installs it', async () => {
    fakeCredentials();
    const server = require('node:http').createServer((q, res) => { q.resume(); res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"model \\"gone:7b\\" not found, try pulling it first"}'); });
    const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
    try {
      const e = await failure(() => ask(helper(`http://127.0.0.1:${port}`, 'gone:7b'), 'q'));
      assert.match(notice.localNoticeFrom(e), /no model called "gone:7b"\. Run "ollama pull gone:7b"/);
    } finally { server.closeAllConnections(); server.close(); }
  });
  test('no installed model reads pictures: said so, not "not running"', async () => {
    fakeCredentials();
    await withOllama({ 'text:7b': false }, {}, async (_o, url) => {
      assert.match(notice.localNoticeFrom(await failure(() => ask(visionHelper(url, 'text:7b'), 'q', [png]))) ?? '', /^Ollama has no model that reads pictures/);
    });
  });
  test('a screenshot for a model that is not installed: that is said, not that it reads text only', async () => {
    fakeCredentials();
    await withOllama({ 'text:7b': false }, {}, async (_o, url) => {
      assert.match(notice.localNoticeFrom(await failure(() => ask(visionHelper(url, 'gone-vl:7b'), 'q', [png]))) ?? '', /^Ollama has no model called "gone-vl:7b"/);
    });
    await withOllama({ 'text:latest': false }, {}, async (_o, url) => {
      assert.match(notice.localNoticeFrom(await failure(() => ask(visionHelper(url, 'text'), 'q', [png]))) ?? '', /^Ollama has no model that reads pictures/, 'Ollama adds ":latest" itself');
    });
  });
  test('a short real answer about Ollama is shown and kept, whatever it opens with', () => {
    for (const text of [
      'Ollama is not running on the port you configured, so the request is refused. Start it with `ollama serve`.',
      'Ollama needs more memory than llama.cpp because it keeps the model loaded.',
      'Ollama could not find a GPU, so it falls back to the CPU.',
      'Ollama did not answer because the firewall blocks port 11434.',
      'Ollama stopped before the pull completed; run it again.',
      'Ollama has no model called "x" in its library.',
    ]) assert.equal(isProviderTransportError(text), false, text);
    const about = { model: 'm:7b', url: 'http://192.168.1.9:11434' };
    for (const cause of ['404', 'ECONNREFUSED', 'requires more system memory', 'ECONNRESET', 'timed out', 'this model does not support images', 'other']) {
      const text = notice.ollamaFailureMessage(new Error(cause), about);
      assert.equal(isProviderTransportError(text), true, text);
      assert.ok(notice.LOCAL_NOTICE_STARTS.some((s) => text.startsWith(s)), text);
    }
    assert.equal(notice.isLocalAnswerNotice(notice.ollamaNotRunning('http://nas:11434')), true);
  });
  test('the notice is a failure, never kept as an answer; real answers about Ollama are', () => {
    for (const text of [notice.ollamaNotRunning(CLOSED), notice.ollamaModelMissing('m'), notice.ollamaNoVisionModel('m'), notice.ollamaVisionTooSlow('m')]) {
      assert.equal(isProviderTransportError(text), true, text);
      assert.ok(notice.LOCAL_NOTICE_STARTS.some((s) => text.startsWith(s)), text);
    }
    for (const text of ['Ollama is a tool that runs language models on your computer.', 'I would check that Ollama is not running out of memory.']) assert.equal(isProviderTransportError(text), false, text);
  });
  test('the renderer knows the same openings', () => {
    assert.deepEqual([...RENDERER_STARTS], [...notice.LOCAL_NOTICE_STARTS]);
  });
});

describe('a screenshot read on this computer', () => {
  test('gets about 60 s to the first word, and the turn waits for it; cloud limits stay', () => {
    assert.equal(deadlines.LOCAL_VISION_FIRST_TOKEN_MS, 60_000);
    assert.ok(deadlines.totalHardTimeoutMs({ isLocal: true, isVisionTurn: true, readsImagesLocally: true }) > 60_000);
    for (const opts of [{ isLocal: false, isVisionTurn: true }, { isLocal: false, isVisionTurn: true, viaServerCascade: true }, { isLocal: false }]) {
      assert.equal(deadlines.totalHardTimeoutMs({ ...opts, readsImagesLocally: false }), deadlines.totalHardTimeoutMs(opts));
      assert.ok(deadlines.totalHardTimeoutMs(opts) < 60_000);
    }
    assert.equal(deadlines.totalHardTimeoutMs({ isLocal: true, readsImagesLocally: true }), deadlines.totalHardTimeoutMs({ isLocal: true }), 'text is unchanged');
  });
  test('the local rung carries it, and only the local rung', async () => {
    fakeCredentials();
    await withOllama({ 'qwen3.5:9b': true }, {}, async (_o, url) => {
      const h = visionHelper(url, 'qwen3.5:9b');
      const rungs = await LLMHelper.prototype.buildVisionChain.call(h, { userContent: 'u', message: 'm', imagePaths: [png], systemPrompt: 's' });
      const local = rungs.find((r) => r.id === 'ollama');
      assert.deepEqual([local.ttftTimeoutMs, local.retryOnTimeout], [60_000, false]);
    });
  });
  test('a model Ollama runs in its cloud keeps the cloud limits', async () => {
    fakeCredentials();
    await withOllama({ 'kimi-vl:cloud': true }, {}, async (_o, url) => {
      const h = visionHelper(url, 'kimi-vl:cloud');
      const rungs = await LLMHelper.prototype.buildVisionChain.call(h, { userContent: 'u', message: 'm', imagePaths: [png], systemPrompt: 's' });
      const rung = rungs.find((r) => r.id === 'ollama');
      assert.deepEqual([rung.ttftTimeoutMs, rung.retryOnTimeout], [undefined, undefined]);
      assert.equal(h.readsImagesLocally(), false);
    });
    assert.equal(helper(CLOSED, 'qwen3.5:9b').readsImagesLocally(), true);
    const { DirectAssistService } = require(dist('direct-assist/index.js'));
    const waits = async (model) => {
      const set = [];
      const service = new DirectAssistService({ streamDirectAssist: async function* () { yield 'ok'; } }, { timerScheduler: { set: (_f, ms) => { set.push(ms); return {}; }, clear: () => {} } });
      for await (const _ of service.stream({ requestId: 'r', source: 'typed', selection: { provider: 'ollama', model }, currentRequest: 'q', imagePaths: [png] }));
      return Math.max(...set);
    };
    assert.equal(await waits('qwen3.5:9b'), 65_000);
    assert.ok(await waits('kimi-vl:cloud') < 60_000);
  });
  test('a slow first word is not cancelled and asked again; a cloud rung still is', async () => {
    const run = async (extra) => {
      let calls = 0;
      const rung = { id: 'r', name: 'r', isLocal: true, priority: 0, ttftTimeoutMs: 20, ...extra, open: () => { calls++; return (async function* () { await new Promise((r) => setTimeout(r, 200)); yield 'late'; })(); } };
      await assert.rejects(async () => { for await (const _ of runStreamingFallback([rung], { ...DEFAULT_VISION_FALLBACK_CONFIG, baseBackoffMs: 1, maxBackoffMs: 1 }, new Map())); });
      return calls;
    };
    assert.equal(await run({ retryOnTimeout: false }), 1);
    assert.ok(await run({}) > 1);
  });
});

describe('warming the image encoder', () => {
  const pinned = (url, model = 'qwen3.5:9b') => Object.assign(helper(url, model), { ollamaKeepAlive: -1 });
  const warm = (h) => LLMHelper.prototype.warmImageEncoder.call(h);
  test('one tiny valid PNG, one token, once per loaded model', async () => {
    fakeCredentials();
    await withOllama({ 'qwen3.5:9b': true }, {}, async (o, url) => {
      const h = pinned(url);
      await warm(h); await warm(h);
      assert.equal(o.chats().length, 1);
      const { body } = o.chats()[0];
      const image = Buffer.from(body.messages[0].images[0], 'base64');
      assert.equal(image.subarray(1, 4).toString(), 'PNG');
      assert.ok(image.readUInt32BE(16) >= 128 && image.readUInt32BE(20) >= 128, 'smaller pictures crash some models');
      assert.equal(body.options.num_predict, 1);
      LLMHelper.prototype.releaseOllamaPin?.call(h);
    });
  });
  test('nothing for a model that is not pinned, cannot see, or runs in Ollama\'s cloud', async () => {
    fakeCredentials();
    await withOllama({ 'text:7b': false, 'qwen3.5:9b': true, 'kimi:cloud': true }, {}, async (o, url) => {
      await warm(helper(url, 'qwen3.5:9b'));
      await warm(pinned(url, 'text:7b'));
      await warm(pinned(url, 'kimi:cloud'));
      assert.equal(o.chats().length, 0);
    });
  });
  test('nothing for a cloud model under another name', async () => {
    fakeCredentials();
    await withOllama({ 'my-alias': true }, {}, async (o, url) => {
      const h = Object.assign(pinned(url, 'my-alias'), { ollamaHostedElsewhere: new Map([['my-alias', true]]) });
      await warm(h);
      assert.equal(o.chats().length, 0);
    });
  });
  test('a question asked while it still looks for the model stops it', async () => {
    fakeCredentials();
    await withOllama({ 'qwen3.5:9b': true }, {}, async (o, url) => {
      let found;
      const h = Object.assign(pinned(url), { resolveOllamaVisionModelForChain: () => new Promise((r) => { found = () => r('qwen3.5:9b'); }) });
      const warming = warm(h);
      const answering = ask(h, 'q');
      await new Promise((r) => setImmediate(r));
      found();
      assert.equal(await answering, 'local model reply');
      await warming;
      assert.deepEqual(o.chats().map((c) => c.body.options?.num_predict === 1), [false]);
      assert.equal(h.ollamaImageWarmAbort, null, 'and the next meeting can try again');
    });
  });
  test('nor does it slip in ahead of an answer that is being prepared', async () => {
    fakeCredentials();
    const policy = require(dist('services/onDevice/policy.js'));
    policy.setOnDeviceState(true);
    try {
      await withOllama({ 'qwen3.5:9b': true }, { holdChat: (body) => body.options?.num_predict === 1 }, async (o, url) => {
        const h = pinned(url);
        let warming;
        // The answer's own check of the model takes a moment; the warm-up starts in it.
        h.ollamaModelIsHosted = async () => {
          warming = warm(h);
          while (o.chats().length === 0) await new Promise((r) => setTimeout(r, 5));
          return false;
        };
        const started = Date.now();
        const late = setTimeout(() => o.release(), 3000);
        assert.equal(await ask(h, 'q'), 'local model reply');
        clearTimeout(late);
        assert.ok(Date.now() - started < 2500, 'the answer did not wait');
        await warming;
      });
    } finally { policy.setOnDeviceState(undefined); }
  });
  test('an answer never waits for it', async () => {
    fakeCredentials();
    await withOllama({ 'qwen3.5:9b': true }, { holdChat: (body) => body.options?.num_predict === 1 }, async (o, url) => {
      const h = pinned(url);
      const warming = warm(h);
      while (o.chats().length === 0) await new Promise((r) => setTimeout(r, 5));
      const started = Date.now();
      assert.equal(await ask(h, 'q'), 'local model reply');
      assert.ok(Date.now() - started < 3000);
      await warming;
      assert.equal(o.chats()[0].aborted, true, 'the warm-up gave way');
      assert.ok(!h.ollamaImageWarmed, 'and is tried again next time');
    });
  });
});
