// "Keep everything on this computer": with the switch on, no way out is left.
// Every key here is fake, every "outside" address is a fake or a reserved name,
// and a counted stand-in fetch proves nothing was asked for. No real profile.
// Platform-free: the feature has no operating system branch.
// Run via: npm run build:electron && node --test electron/services/__tests__/OnDeviceMode2026_12_25.test.mjs
import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ask, CRED_SLOT, dist, fakeCredentials, fakeOllama, helper, isolateSingletons, LLMHelper, png, require, userData } from './fakeOllamaHarness.mjs';

const FAKE = 'sk-fake-not-a-real-key';
const ENV = ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'NATIVELY_CODE_EXECUTION_CLOUD'];
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const sent = [];
const electron = require('electron');
electron.BrowserWindow = { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (channel) => sent.push(channel) } }] };

const policy = require(dist('services/onDevice/policy.js'));
const network = require(dist('services/onDevice/network.js'));
const { pickLocalSpeechModel, speechStaysOnDevice, onDeviceSpeechRefusal } = require(dist('services/onDevice/speech.js'));
const { OnDeviceMode, refusedOutsideLink } = require(dist('services/onDevice/index.js'));
const { SettingsManager } = require(dist('services/SettingsManager.js'));

// The stand-in goes under the guard: what reaches it would have left.
const realFetch = globalThis.fetch;
const outside = [];
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url ?? String(input);
  if (policy.isLoopbackUrl(url)) return realFetch(input, init);
  outside.push(url);
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
};
network.installOnDeviceNetworkGuard();

isolateSingletons();
beforeEach(() => {
  outside.length = 0; sent.length = 0;
  policy.setOnDeviceState(false);
  for (const k of ENV.slice(0, 3)) process.env[k] = FAKE;
});
after(() => {
  policy.setOnDeviceState(undefined);
  globalThis.fetch = realFetch;
  for (const k of ENV) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
});
const on = () => policy.setOnDeviceState(true);
const refused = (e) => policy.isOnDeviceRefusal(e);

describe('what counts as this computer', () => {
  test('loopback only: not the network around it, not a look-alike name', () => {
    for (const u of ['http://localhost:11434', 'http://127.0.0.1:1', 'http://127.9.9.9', 'http://[::1]:80', 'http://app.localhost']) assert.equal(policy.isLoopbackUrl(u), true, u);
    for (const u of ['http://192.168.1.5:11434', 'http://10.0.0.2', 'http://nas.local', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'https://api.openai.com', '', 'nonsense']) assert.equal(policy.isLoopbackUrl(u), false, u);
  });
  test('Ollama models that run in its cloud', () => {
    for (const m of ['gpt-oss:120b-cloud', 'kimi-k2.5:cloud', 'x:Cloud']) assert.equal(policy.isOllamaCloudModel(m), true, m);
    for (const m of ['qwen3.5:9b', 'cloudy:7b', '']) assert.equal(policy.isOllamaCloudModel(m), false, m);
    assert.equal(policy.namesCloudModel('{"model":"kimi-k2.5:cloud"}'), true);
    assert.equal(policy.namesCloudModel(JSON.stringify({ model: 'qwen3.5:9b', messages: [{ content: 'use "model": "kimi-k2.5:cloud"' }] })), false, 'a prompt that quotes one');
  });
});

describe('the network guard', () => {
  const PROVIDERS = [
    'https://api.openai.com/v1/chat/completions', 'https://generativelanguage.googleapis.com/v1beta/models/x:streamGenerateContent',
    'https://api.anthropic.com/v1/messages', 'https://api.groq.com/openai/v1/chat/completions', 'https://api.deepseek.com/chat/completions',
    'https://openrouter.ai/api/v1/chat/completions', 'https://integrate.api.nvidia.com/v1/chat/completions', 'https://api.deepgram.com/v1/listen',
    'https://api.tavily.com/search', 'https://hooks.slack.com/services/x', 'https://api.notion.com/v1/pages', 'https://hooks.zapier.com/x',
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', 'https://ollama.com/api/chat', 'http://192.168.1.9:11434/api/chat',
  ];
  test('fetch: every provider and connector is refused; off, all pass as before', async () => {
    on();
    for (const url of PROVIDERS) await assert.rejects(fetch(url, { method: 'POST', body: 'secret text' }), refused, url);
    assert.deepEqual(outside, []);
    policy.setOnDeviceState(false);
    for (const url of PROVIDERS) await fetch(url, { method: 'POST' });
    assert.equal(outside.length, PROVIDERS.length);
  });
  test('the Natively server: plan checks yes, content no', () => {
    const base = 'https://api.natively.software';
    const host = network.ALLOWED[0].host;
    const { DEFAULT_NATIVELY_API_URL } = require(dist('services/nativelyApiBase.js'));
    assert.equal(host(new URL(DEFAULT_NATIVELY_API_URL ?? base).hostname), true);
    const at = (p, m) => network.requestStaysPrivate(`${DEFAULT_NATIVELY_API_URL}${p}`, m);
    for (const p of ['/v1/usage', '/v1/plans', '/v1/pro/verify', '/v1/notices/x']) assert.equal(at(p, 'GET'), true, p);
    for (const p of ['/v1/chat', '/v1/chat/completions', '/v1/transcribe', '/v1/embeddings', '/v1/rerank', '/v1/share', '/v1/search', '/v1/diagnostics/report', '/v1/usage/../chat', '/v1/training', '/']) assert.equal(at(p, 'POST'), false, p);
    assert.equal(at('/v1/share/abc', 'DELETE'), true, 'turning a link off sends nothing');
    assert.equal(at('/v1/share/abc', 'PUT'), false);
  });
  test('updates, model downloads and reading the calendar go on', () => {
    for (const u of ['https://github.com/x/releases/latest.yml', 'https://huggingface.co/x/resolve/main/m.onnx', 'https://www.googleapis.com/calendar/v3/x']) assert.equal(network.requestStaysPrivate(u), true, u);
    for (const u of ['https://github.com/x', 'https://huggingface.co/x', 'https://www.googleapis.com/calendar/v3/x']) assert.equal(network.requestStaysPrivate(u, 'POST'), false, u);
    assert.equal(network.requestStaysPrivate('https://www.googleapis.com/oauth2/v3/userinfo'), false);
  });
  test('http, https, WebSocket and a bare socket fail with an error event, never a throw', async () => {
    on();
    const failure = (emitter) => new Promise((resolve) => emitter.on('error', resolve));
    assert.ok(await failure(https.request('https://api.openai.com/v1/x', { method: 'POST' })));
    assert.ok(await failure(http.get({ host: 'api.example.com', path: '/' })));
    const { WebSocket } = require('ws');
    assert.ok(await failure(new WebSocket('wss://api.deepgram.com/v1/listen', { headers: { Authorization: `Token ${FAKE}` } })));
    assert.ok(refused(await failure(net.connect(443, 'api.example.com'))));
    const tls = require('node:tls');
    assert.ok(refused(await failure(tls.connect({ host: 'api.example.com', port: 443 }))));
  });
  test('this computer still answers, except for a model Ollama would pass on', async () => {
    const server = http.createServer((_q, res) => res.end('ok'));
    const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
    try {
      on();
      assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok');
      assert.equal(await new Promise((r) => http.get(`http://localhost:${port}/`, { family: 4 }, (res) => res.on('data', (d) => r(String(d))))), 'ok');
      await assert.rejects(fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', body: JSON.stringify({ model: 'kimi-k2.5:cloud', messages: [] }) }), refused);
    } finally { server.closeAllConnections(); server.close(); }
  });
  test('a name counts as this computer only when it resolves to it', async () => {
    const attempts = [];
    const open = (address) => new Promise((resolve) => {
      const socket = new net.Socket();
      socket.on('connectionAttempt', (ip) => { attempts.push(ip); setImmediate(() => socket.destroy(new Error('attempted'))); });
      socket.on('error', resolve);
      socket.connect({ host: 'llm.localhost', port: 9, lookup: (_h, o, cb) => process.nextTick(() => (o.all ? cb(null, [{ address, family: 4 }]) : cb(null, address, 4))) });
    });
    on();
    assert.ok(refused(await open('192.0.2.1')));
    assert.deepEqual(attempts, []);
    await open('127.0.0.1');
    assert.deepEqual(attempts, ['127.0.0.1']);
  });
  test('off: streams, kept connections, aborts and WebSockets work as before; on: what is open ends', async () => {
    const { WebSocket, WebSocketServer } = require('ws');
    let end;
    const server = http.createServer((q, res) => {
      if (q.url === '/stream') { res.write('one '); end = () => res.end('two'); return; }
      res.end(String(q.socket.remotePort));
    });
    const wss = new WebSocketServer({ server });
    wss.on('connection', (c) => c.on('message', (m) => c.send(`heard ${m}`)));
    const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
    // An outside name, answered here: the guard goes by the name.
    const lookup = (_h, o, cb) => process.nextTick(() => (o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)));
    const agent = new http.Agent({ keepAlive: true });
    const get = (path, extra = {}) => new Promise((resolve, reject) => http.get({ host: 'api.example.com', port, path, lookup, agent, ...extra }, resolve).on('error', reject));
    const read = async (res) => { let s = ''; for await (const d of res) s += d; return s; };
    const track = globalThis[Symbol.for('natively.onDeviceNetworkGuard')].open;
    const before = track.size;
    try {
      assert.equal(await read(await get('/a')), await read(await get('/b')), 'the connection is reused');
      const streaming = await get('/stream');
      const first = await new Promise((r) => streaming.once('data', (d) => r(String(d))));
      assert.equal(first, 'one ', 'the first part arrives before the end');
      end();
      assert.equal(await read(streaming), 'two');
      const abort = new AbortController();
      const cut = await get('/stream', { signal: abort.signal });
      abort.abort();
      await assert.rejects(read(cut), (e) => e.name === 'AbortError' || e.code === 'ECONNRESET');
      const ws = new WebSocket(`ws://speech.example.com:${port}/`, { lookup });
      await new Promise((r) => ws.once('open', r));
      ws.send('audio');
      assert.equal(await new Promise((r) => ws.once('message', (m) => r(String(m)))), 'heard audio');
      const answer = await get('/stream');
      const cutOff = assert.rejects(read(answer));
      const closed = new Promise((r) => { ws.on('error', () => {}); ws.once('close', r); });
      on();
      assert.ok(network.closeOutsideConnections() >= 2);
      await Promise.all([cutOff, closed]);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(track.size, before, 'nothing is kept after it closed');
    } finally { agent.destroy(); for (const c of wss.clients) c.terminate(); server.closeAllConnections(); server.close(); }
  });
  test('the windows: a picture address cannot carry text out', () => {
    let listener;
    const session = { webRequest: { onBeforeRequest: (_f, l) => { listener = l; } } };
    network.guardWindowRequests(session, true);
    on();
    const cancelled = (url, method = 'GET') => { let r; listener({ url, method }, (x) => { r = x; }); return r.cancel; };
    assert.equal(cancelled('https://evil.example/p.png?q=secret'), true);
    assert.equal(cancelled('wss://evil.example/s'), true);
    assert.equal(cancelled('http://localhost:5180/main.js'), false);
    network.guardWindowRequests(session, false);
    assert.equal(listener, null);
  });
});

describe('answers and screenshots', () => {
  const CLOUD = { useOllama: false, client: {}, openaiClient: {}, claudeClient: {}, groqClient: {} };
  const local = async (models, opts, run) => {
    const o = fakeOllama(models, opts);
    try { await run(o, await o.start()); } finally { await o.stop(); }
  };
  test('a cloud model is refused by name, with fake keys in place, and nothing answers instead', async () => {
    fakeCredentials();
    on();
    await local({ 'qwen3.5:9b': true }, {}, async (o, url) => {
      for (const model of ['gpt-5.4', 'gemini-3.8-flash', 'claude-opus-5', 'natively']) {
        for (const images of [undefined, [png]]) {
          const h = Object.assign(helper(url, 'qwen3.5:9b'), CLOUD, { currentModelId: model });
          const run = async () => { for await (const _ of LLMHelper.prototype._streamChatTracked.call(h, 'q', images)); };
          await assert.rejects(run(), (e) => refused(e) && /nothing was sent/.test(e.message) && /Choose an Ollama model/.test(e.message), model);
          await assert.rejects(LLMHelper.prototype.generateMeetingSummary.call(h, 's', 'c'), refused, `${model} notes`);
          assert.deepEqual(h.cloud, []);
        }
      }
      assert.equal(o.chats().length, 0, 'the local model does not step in unasked');
    });
    assert.deepEqual(outside, []);
  });
  test('the installed model answers as before', async () => {
    fakeCredentials();
    on();
    await local({ 'qwen3.5:9b': true }, {}, async (o, url) => {
      const h = helper(url, 'qwen3.5:9b');
      assert.equal(await LLMHelper.prototype.onDeviceAnswerRefusal.call(h), null);
      assert.equal(await ask(h, 'q'), 'local model reply');
      assert.deepEqual(h.cloud, []);
    });
  });
  test('Ollama itself: a cloud model, a renamed one and another computer are refused', async () => {
    on();
    const refusal = (url, model) => LLMHelper.prototype.onDeviceAnswerRefusal.call(helper(url, model));
    assert.match(await refusal('http://127.0.0.1:1', 'kimi-k2.5:cloud'), /runs in the cloud/);
    assert.match(await refusal('http://192.168.1.9:11434', 'qwen3.5:9b'), /runs in the cloud/);
    const server = http.createServer((_q, res) => res.end(JSON.stringify({ remote_host: 'https://ollama.com:443', remote_model: 'x' })));
    const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
    try { assert.match(await refusal(`http://127.0.0.1:${port}`, 'my-alias'), /runs in the cloud/); } finally { server.closeAllConnections(); server.close(); }
  });
  test('a custom endpoint counts only on this computer', () => {
    const { customProviderIsLocal } = require(dist('llm/visionCapability.js'));
    const curl = (url, model = 'm') => ({ curlCommand: `curl ${url} -d '{"model":"${model}"}'` });
    assert.equal(customProviderIsLocal(curl('http://192.168.1.9:1234/v1')), true, 'off: the home network counts, as before');
    on();
    assert.equal(customProviderIsLocal(curl('http://localhost:1234/v1')), true);
    assert.equal(customProviderIsLocal(curl('http://192.168.1.9:1234/v1')), false);
    assert.equal(customProviderIsLocal(curl('https://llm.example.com/v1')), false);
    assert.equal(customProviderIsLocal(curl('http://localhost:11434/v1', 'kimi-k2.5:cloud')), false);
    assert.equal(customProviderIsLocal({ ...curl('https://llm.example.com/v1'), localOnly: true }), false, 'the user calling it local does not make it so');
  });
  test('screenshots are private while on, whatever the saved mode says', () => {
    const settings = SettingsManager.getInstance();
    settings.set('screenUnderstandingMode', 'auto');
    const before = settings.getScreenUnderstandingMode();
    on();
    assert.equal(settings.getScreenUnderstandingMode(), 'private_vision');
    policy.setOnDeviceState(false);
    assert.equal(settings.getScreenUnderstandingMode(), before, 'and the saved one is back');
  });
});

describe('speech', () => {
  test('an installed model is offered even when it was never chosen', () => {
    assert.equal(pickLocalSpeechModel(['small', 'moonshine'], 'small', 'moonshine'), 'small', 'the choice wins');
    assert.equal(pickLocalSpeechModel(['small', 'moonshine'], 'tiny', 'moonshine'), 'moonshine', 'then the one for this computer');
    assert.equal(pickLocalSpeechModel(['small'], 'tiny', 'moonshine'), 'small');
    assert.equal(pickLocalSpeechModel([], 'tiny', 'moonshine'), null);
  });

  test('only the built-in models and a server on this computer may hear anything', () => {
    for (const p of ['none', 'local-whisper']) assert.equal(speechStaysOnDevice(p), true, p);
    for (const p of ['natively', 'openai', 'google', 'groq', 'deepgram', 'elevenlabs', 'azure', 'ibmwatson', 'soniox', 'nvidia_nim', 'made-up']) assert.equal(speechStaysOnDevice(p), false, p);
    assert.equal(speechStaysOnDevice('openai', 'http://127.0.0.1:8000/v1'), true);
    assert.equal(speechStaysOnDevice('openai', 'http://192.168.1.9:8000/v1'), false);
    assert.equal(onDeviceSpeechRefusal('deepgram'), null, 'off: nothing refused');
    on();
    assert.match(onDeviceSpeechRefusal('deepgram'), /Deepgram runs in the cloud\. Choose Local Models/);
    assert.equal(onDeviceSpeechRefusal('local-whisper'), null);
  });
  test('the meeting asks before it builds a provider', () => {
    const main = fs.readFileSync(path.resolve('electron/main.ts'), 'utf8');
    const body = main.slice(main.indexOf('private createSTTProvider(speaker'));
    const gate = body.indexOf('onDeviceSpeechRefusal(sttProvider');
    assert.ok(gate > 0 && gate < body.indexOf('stt = new '), 'refused before the first provider is built');
  });
  test('the refusal is one terminal error that says so', async () => {
    const { MissingKeySTT, ON_DEVICE_STT_CODE } = require(dist('audio/MissingKeySTT.js'));
    const stt = new MissingKeySTT('deepgram', policy.onDeviceSpeechMessage('Deepgram'));
    const error = new Promise((r) => stt.on('error', r));
    stt.start();
    const e = await error;
    assert.equal(e.code, ON_DEVICE_STT_CODE);
    assert.equal(e.terminal, true);
    assert.match(e.message, /nothing is being transcribed/);
    stt.stop();
  });
  test('recovery and failover build no cloud provider, with every key saved', () => {
    globalThis[CRED_SLOT] = new Proxy({ getSttProvider: () => 'deepgram', getOpenAiSttBaseUrl: () => undefined }, { get: (t, k) => t[k] ?? (() => FAKE) });
    const { createPrivateSttInstance, currentRecoveryPlan, failoverCandidates } = require(dist('audio/sttRecoveryTranscribers.js'));
    const ctx = { effectiveProvider: 'deepgram', localOnly: false };
    assert.ok(currentRecoveryPlan('user', ctx).some((e) => e.kind !== 'local'), 'off: the cloud is in the plan');
    on();
    for (const id of ['openai', 'deepgram', 'groq', 'elevenlabs', 'natively', 'soniox', 'google']) assert.equal(createPrivateSttInstance(id, 'user'), null, id);
    assert.deepEqual(failoverCandidates('user', ctx).filter((id) => !speechStaysOnDevice(id)), []);
  });
});

describe('search, reranking and the web', () => {
  test('no hosted embedding model is seated; the built-in one is', async () => {
    on();
    const { EmbeddingProviderResolver } = require(dist('rag/EmbeddingProviderResolver.js'));
    const resolve = EmbeddingProviderResolver.resolve ?? EmbeddingProviderResolver.resolveWithReason;
    const result = await resolve.call(EmbeddingProviderResolver, { openaiKey: FAKE, geminiKey: FAKE, openrouterKey: FAKE, voyageKey: FAKE, ollamaUrl: 'http://192.168.1.9:11434' }).catch((e) => e);
    const name = result?.provider?.name ?? result?.name;
    assert.ok(!['openai', 'gemini', 'openrouter', 'voyage', 'natively', 'custom', 'ollama'].includes(name), String(name));
    assert.deepEqual(outside, []);
  });
  test('a hosted provider still held at the moment of the switch is refused', async () => {
    const { EmbeddingPipeline } = require(dist('rag/EmbeddingPipeline.js'));
    let asked = 0;
    const provider = { name: 'openai', model: 'text-embedding-3-small', dimensions: 3, space: 's', embed: async () => { asked++; return [1]; }, embedBatch: async () => { asked++; return [[1]]; }, embedQuery: async () => { asked++; return [1]; } };
    const pipeline = Object.create(EmbeddingPipeline.prototype);
    assert.doesNotThrow(() => pipeline.assertMayEmbed(provider));
    on();
    await assert.rejects(pipeline.embedBatchWithTimeout(provider, ['secret']), refused);
    assert.throws(() => pipeline.assertMayEmbed(provider), refused);
    assert.equal(asked, 0);
  });
  test('reranking: no hosted model, no home-network server, no extension', () => {
    const cfg = require(dist('services/reranking/rerankerConfig.js'));
    const { RerankerRegistry } = require(dist('services/reranking/RerankerRegistry.js'));
    const registry = new RerankerRegistry({ isEnabled: () => true, source: { list: () => [{ id: 'x', enabled: true, manifest: { type: 'reranker' } }] } });
    globalThis[CRED_SLOT] = new Proxy({}, { get: () => () => FAKE });
    SettingsManager.getInstance().set('reranker', { provider: 'openrouter', openrouterModel: 'm' });
    on();
    assert.equal(cfg.isLocalOnlyMode(), true);
    assert.equal(cfg.buildHostedRerankPort(), null);
    assert.equal(registry.activeExtensionId(), null);
    const block = (customEndpoint) => cfg.customRerankPrivacyBlock({ customEndpoint, localOnly: true, scopeAllowed: true });
    assert.equal(block('http://127.0.0.1:8080/rerank'), null);
    assert.ok(block('http://192.168.1.9:8080/rerank'));
  });
  test('web search: no provider is asked, and an explicit ask is told why', async () => {
    const { startChatWebSearch } = require(dist('services/webSearch/chatWebSearch.js'));
    let asked = 0;
    const provider = () => { asked++; return { search: async () => { asked++; return []; } }; };
    const opts = { typed: true, skill: false, meetingActive: false, callerScoped: false };
    on();
    assert.match(await startChatWebSearch('search the web for the Unity 7 release date', opts, provider), /"Keep everything on this computer" is on/);
    assert.equal(asked, 0);
    const src = fs.readFileSync(path.resolve('electron/services/resolveCompanySearchProvider.ts'), 'utf8');
    assert.match(src, /resolveCompanySearchProvider\(\)[^{]*\{\s*(?:\/\/[^\n]*\n\s*)*if \(onDeviceOnly\(\)\) return null;/);
  });
  test('code is not run on a hosted runner', () => {
    process.env.NATIVELY_CODE_EXECUTION_CLOUD = 'true';
    const { cloudExecutionEnabled } = require(dist('llm/codeVerification/cloudRunner.js'));
    assert.equal(cloudExecutionEnabled(), true);
    on();
    assert.equal(cloudExecutionEnabled(), false);
  });
});

describe('sharing', () => {
  const counted = () => { const f = async () => { f.calls++; return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}', body: null }; }; f.calls = 0; return f; };
  test('connectors, webhooks and share links: refused before the first byte, in plain words', async () => {
    const { httpRequest, describeConnectionError } = require(dist('services/outputs/httpRequest.js'));
    const { createShareLink } = require(dist('services/outputs/shareLink.js'));
    const { describeDeliveryFailure } = require(dist('services/outputs/webhooks.js'));
    const fetchImpl = counted();
    on();
    for (const url of ['https://hooks.slack.com/services/x', 'https://api.notion.com/v1/pages', 'https://api.hubapi.com/x', 'https://hooks.zapier.com/x']) {
      await assert.rejects(httpRequest(url, { method: 'POST', json: { text: 'notes' }, fetchImpl }), (e) => e.kind === 'on_device', url);
    }
    const made = await createShareLink({ title: 't' }, { apiBase: 'https://api.example.com', apiKey: FAKE, fetchImpl });
    assert.equal(made.ok, false);
    for (const said of [made.message, describeConnectionError('on_device', 'Slack'), describeDeliveryFailure('on_device', 'Zapier')]) assert.equal(said, policy.ON_DEVICE_SEND_MESSAGE);
    assert.equal(fetchImpl.calls, 0);
  });
  test('Gmail reads and sends nothing', async () => {
    const { GmailService } = require(dist('services/outputs/gmail.js'));
    const fetchImpl = counted();
    const gmail = new GmailService({ userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'on-device-gmail-')), safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: String }, client: () => ({ id: 'x', secret: 'y' }), openExternal: () => {}, platform: 'win32', fetchImpl });
    gmail.loaded = true;
    gmail.state = { accessToken: FAKE, refreshToken: FAKE, expiresAt: Date.now() + 1e7, scopes: ['https://mail.google.com/'], briefsEnabled: true, connectedAt: 1 };
    on();
    await assert.rejects(gmail.sendMessage({ to: ['a@example.com'], subject: 's', body: 'b' }), (e) => e.kind === 'on_device');
    await gmail.threadsWithPeople(['a@example.com']).catch(() => {});
    assert.equal(fetchImpl.calls, 0);
  });
  test('links: a compose window is not opened and the window says why; a plain page is', () => {
    const text = ['https://mail.google.com/mail/?view=cm&su=Hi&body=secret', 'mailto:a@example.com?body=secret', 'https://www.google.com/search?q=what%20we%20said', 'https://www.google.com/search?q=Acme'];
    for (const u of text) assert.equal(refusedOutsideLink(u), false, `off: ${u}`);
    on();
    for (const u of text) assert.equal(refusedOutsideLink(u), true, u);
    assert.deepEqual(sent, text.map(() => 'on-device:refused'));
    for (const u of ['https://console.groq.com/keys', 'https://github.com/x/releases', 'mailto:help@example.com']) assert.equal(refusedOutsideLink(u), false, u);
  });
  test('the memory server gets nothing', () => {
    const { HindsightManager } = require(dist('services/HindsightManager.js'));
    on();
    assert.equal(HindsightManager.getInstance().getHindsightConfig(), null);
  });
  test('a note already waiting for the memory server is not sent once the switch is on', async () => {
    const { HindsightClientAdapter } = require(dist('intelligence/memory/HindsightClientAdapter.js'));
    const got = [];
    let release;
    const adapter = new HindsightClientAdapter({ baseUrl: 'http://localhost:8888' }, { retain: async (_b, content) => { got.push(content); await new Promise((r) => { release = r; }); } });
    const item = (content) => ({ content, scope: { userId: 'u' }, source: 'meeting_summary' });
    adapter.retain(item('first'));
    adapter.retain(item('second'));
    await new Promise((r) => setImmediate(r));
    on();
    release();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(got, ['first']);
  });
  test('a phone stops receiving at once, not after the speech providers are rebuilt', () => {
    const src = fs.readFileSync(path.resolve('electron/services/onDevice/ipc.ts'), 'utf8');
    assert.ok(src.indexOf("name: 'phone view'") < src.indexOf("name: 'speech'"));
    assert.match(src, /name: 'phone view',[^\n]*\n?[^\n]*void /, 'and a phone that does not hang up holds up nothing');
  });
  test('the phone view stays off the network without forgetting the choice', async () => {
    globalThis[CRED_SLOT] = new Proxy({}, { get: () => () => undefined });
    const { PhoneMirrorService } = require(dist('services/PhoneMirrorService.js'));
    const settings = SettingsManager.getInstance();
    settings.set('phoneMirrorExposeOnLan', true);
    on();
    const service = PhoneMirrorService.getInstance();
    try {
      await assert.rejects(service.start({ exposeOnLan: true, persist: true }), refused);
      await assert.rejects(service.setExposeOnLan(true), refused);
      const info = await service.start({ exposeOnLan: true, persist: false });
      assert.equal(info.bindAddress, '127.0.0.1');
      assert.deepEqual(info.lanUrls, []);
      assert.equal(settings.get('phoneMirrorExposeOnLan'), true, 'the saved choice stays');
      let dropped = false;
      service.handleHttp({ socket: { remoteAddress: '192.168.1.20', destroy: () => { dropped = true; } } }, {});
      assert.equal(dropped, true, 'another device is not served');
    } finally { await service.stop({ persist: false }); }
  });
});

describe('the switch', () => {
  const FACTS = { kind: 'cloud', model: 'gpt-5.4', staysHere: false, running: true, installed: ['qwen3.5:9b'], visionModel: null };
  function setup(over = {}) {
    const dir = over.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'on-device-'));
    const s = { dir, saved: over.saved ?? {}, failSave: false, model: 'gpt-5.4', provider: 'deepgram', changes: [], facts: FACTS };
    s.mode = new OnDeviceMode({
      dir,
      settings: { get: (k) => s.saved[k], set: (k, v) => { if (s.failSave) return false; s.saved[k] = v; return true; } },
      answers: async () => s.facts,
      startOllama: async () => { s.starts = (s.starts ?? 0) + 1; if (!s.ollamaStarts) return false; s.facts = { ...s.facts, running: true, startable: false, installed: ['qwen3.5:9b'] }; return true; },
      speech: () => ({ provider: s.provider, name: s.provider, staysHere: s.provider === 'local-whisper', ready: true, localModel: 'Xenova/whisper-small' }),
      search: () => ({ location: 'on-device', name: 'e5' }),
      localProgramsMayRead: () => false,
      model: { get: () => s.model, set: (id) => { s.model = id; return true; } },
      provider: { get: () => s.provider, set: (id) => { s.provider = id; return true; } },
      onChange: [{ name: 'breaks', apply: () => { throw new Error('x'); } }, { name: 'follows', atLaunch: true, apply: (v) => { s.changes.push(v); } }],
    });
    return s;
  }
  test('Ollama off after a restart: the card starts it, and only then is there a model to choose', async () => {
    const s = setup();
    const answers = async () => (await s.mode.status()).items[0];
    s.facts = { ...FACTS, running: false, startable: true, installed: [] };
    assert.deepEqual((await answers()).fix, { id: 'start-ollama', name: 'Ollama' }, 'it said "choose an Ollama model" with none listed');
    assert.deepEqual(await s.mode.applyFix('start-ollama', ''), { success: false, error: 'ollama_not_started' });
    s.ollamaStarts = true;
    assert.deepEqual(await s.mode.applyFix('start-ollama', ''), { success: true });
    assert.deepEqual((await answers()).fix, { id: 'use-model', name: 'qwen3.5:9b' });
    s.facts = { ...FACTS, kind: 'ollama', staysHere: true, model: 'qwen3.5:9b', running: false, startable: true, installed: [] };
    assert.deepEqual([(await answers()).state, (await answers()).fix.id], ['ollama_down', 'start-ollama']);
    s.facts = { ...FACTS, running: false, installed: [] };
    assert.equal((await answers()).fix, undefined, 'an Ollama on another computer cannot be started from here');
  });

  test('on survives a restart and a damaged settings file; off is off', async () => {
    const s = setup();
    s.mode.start();
    assert.equal(policy.onDeviceOnly(), false, 'off by default');
    assert.deepEqual(await s.mode.setEnabled(true), { success: true });
    assert.equal(policy.onDeviceOnly(), true);
    assert.deepEqual(s.changes, [true], 'one part that fails stops none of the others');
    policy.setOnDeviceState(false);
    const again = setup({ dir: s.dir, saved: {} });
    again.mode.start();
    assert.equal(policy.onDeviceOnly(), true);
    assert.equal(again.saved.onDeviceOnly, true, 'healed');
    await again.mode.setEnabled(false);
    policy.setOnDeviceState(true);
    setup({ dir: s.dir, saved: again.saved }).mode.start();
    assert.equal(policy.onDeviceOnly(), false);
  });
  test('before the settings are up the marker alone decides', () => {
    fs.writeFileSync(path.join(userData, policy.ON_DEVICE_MARKER_FILE), 'on');
    try { policy.setOnDeviceState(undefined); assert.equal(policy.onDeviceOnly(), true); } finally { fs.rmSync(path.join(userData, policy.ON_DEVICE_MARKER_FILE)); }
  });
  test('a save that fails does not turn it on', async () => {
    const s = setup();
    s.failSave = true;
    assert.deepEqual(await s.mode.setEnabled(true), { success: false, error: 'not_saved' });
    assert.equal(policy.onDeviceOnly(), false);
    assert.equal(policy.onDeviceMarkerPresent(s.dir), false);
  });
  test('turning it off always works; what cannot be saved is said and is on again after a restart', async () => {
    const s = setup();
    await s.mode.setEnabled(true);
    await s.mode.applyFix('use-model', 'qwen3.5:9b');
    s.failSave = true;
    assert.deepEqual(await s.mode.setEnabled(false), { success: true, error: 'off_until_restart' });
    assert.equal(policy.onDeviceOnly(), false);
    assert.deepEqual(s.changes, [true, false]);
    assert.equal(s.model, 'gpt-5.4', 'the choice is back');
    setup({ dir: s.dir, saved: s.saved }).mode.start();
    assert.equal(policy.onDeviceOnly(), true, 'the record still says on');
    // And back on without a restart: it is still on record.
    policy.setOnDeviceState(false);
    assert.deepEqual(await s.mode.setEnabled(true), { success: true });
    assert.equal(policy.onDeviceOnly(), true);
  });
  test('a marker that cannot be removed does not lock the user in either', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'on-device-'));
    fs.mkdirSync(path.join(dir, policy.ON_DEVICE_MARKER_FILE)); // rmSync refuses a folder
    const s = setup({ dir });
    s.mode.start();
    assert.equal(policy.onDeviceOnly(), true);
    assert.deepEqual(await s.mode.setEnabled(false), { success: true, error: 'off_until_restart' });
    assert.equal(policy.onDeviceOnly(), false);
  });
  test('turning it on changes no model; a fix only when asked for, and off puts it back', async () => {
    const s = setup();
    await s.mode.setEnabled(true);
    assert.deepEqual([s.model, s.provider], ['gpt-5.4', 'deepgram']);
    const { items } = await s.mode.status();
    const by = Object.fromEntries(items.map((i) => [i.area, i]));
    assert.deepEqual(items.map((i) => i.area), ['answers', 'speech', 'search', 'screenshots', 'sharing']);
    assert.deepEqual(by.answers, { area: 'answers', ok: false, state: 'cloud', name: 'gpt-5.4', fix: { id: 'use-model', name: 'qwen3.5:9b' } });
    assert.equal(by.speech.fix.id, 'use-local-speech');
    assert.equal(by.search.ok && by.sharing.ok, true);
    assert.deepEqual([by.screenshots.ok, by.screenshots.state], [false, 'cloud']);
    assert.deepEqual(await s.mode.applyFix('use-model', 'qwen3.5:9b'), { success: true });
    assert.deepEqual(await s.mode.applyFix('use-local-speech', ''), { success: true });
    assert.deepEqual([s.model, s.provider], ['ollama-qwen3.5:9b', 'local-whisper']);
    await s.mode.setEnabled(false);
    assert.deepEqual([s.model, s.provider], ['gpt-5.4', 'deepgram']);
  });
  test('a choice the user made meanwhile is kept', async () => {
    const s = setup();
    await s.mode.setEnabled(true);
    await s.mode.applyFix('use-model', 'qwen3.5:9b');
    s.model = 'ollama-llama4:8b';
    await s.mode.setEnabled(false);
    assert.equal(s.model, 'ollama-llama4:8b');
  });
  test('a fix takes only what is offered', async () => {
    const s = setup();
    for (const [id, name] of [['use-model', 'gpt-5.4'], ['use-model', 7], ['use-model', ''], ['delete-keys', 'x'], [undefined, undefined]]) assert.equal((await s.mode.applyFix(id, name)).success, false);
    s.facts = { ...FACTS, installed: ['kimi-k2.5:cloud'] };
    assert.equal((await s.mode.applyFix('use-model', 'kimi-k2.5:cloud')).success, false);
    assert.equal(s.model, 'gpt-5.4');
  });
  test('Ollama down, a missing model and a downloaded nothing each get their own word', async () => {
    const s = setup();
    const answers = async (facts) => { s.facts = { ...FACTS, kind: 'ollama', staysHere: true, model: 'qwen3.5:9b', ...facts }; return (await s.mode.status()).items[0].state; };
    assert.equal(await answers({}), 'ok');
    assert.equal(await answers({ running: false, installed: [] }), 'ollama_down');
    assert.equal(await answers({ installed: ['other'] }), 'model_missing');
  });
});
