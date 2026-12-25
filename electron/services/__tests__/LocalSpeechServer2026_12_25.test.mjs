// The speech provider 'local-server': audio goes only to this computer, in a form a
// server can read, and a server that goes away loses nothing said in a short outage.
// Fake servers on 127.0.0.1 with free ports; no real speech server, key or profile.
// Platform-free: HTTP and arithmetic, the same on macOS and Windows.
// Run via: npm run build:electron && node --test electron/services/__tests__/LocalSpeechServer2026_12_25.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { categorizeSttError, sttConnectionCause } from '../../../src/lib/sttErrorMapper.ts';
import { classifySttError } from '../../audio/sttErrorClassifier.mjs';
import { speechCodeToSend, speechProviderToSend, userRunAi } from '../telemetry/userRunAi.mjs';
import { speechRoute } from '../../../src/lib/funnel/speechFailure.mjs';
import { speechStep } from '../../../src/lib/helpSetupStatus.mjs';

const require = createRequire(import.meta.url);
const dist = (rel) => require(`../../../dist-electron/electron/${rel}`);
const { LocalServerSTT, transcribeOnLocalServer, localServerAnswers, localServerTestClip } = dist('audio/LocalServerSTT.js');
const { parseLocalServerUrl, parseLocalServerModel, localServerEndpoint } = dist('utils/localServerUrl.js');
const { setSttDictionaryTerms } = dist('audio/sttContextTerms.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** A speech server: `reply(request, n)` gives { status, body, headers, delay } per upload. */
async function fakeServer(reply = () => ({}), { port = 0, host = '127.0.0.1' } = {}) {
  const uploads = [];
  const probes = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', async () => {
      const body = Buffer.concat(parts);
      if (req.method === 'GET') { probes.push(req); res.writeHead(404).end(); return; }
      const upload = { url: req.url, headers: req.headers, body, at: Date.now(), ...parseForm(body) };
      uploads.push(upload);
      const { status = 200, body: out = { text: `text ${uploads.length}` }, headers = {}, delay = 0, drop } = await reply(upload, uploads.length);
      if (drop) { req.socket.destroy(); return; }
      if (delay) await sleep(delay);
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(typeof out === 'string' ? out : JSON.stringify(out));
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));
  return {
    uploads, probes, port: server.address().port, url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

function parseForm(body) {
  const text = body.toString('latin1');
  const field = (name) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(text)?.[1];
  const at = text.indexOf('RIFF');
  const end = text.indexOf(`\r\n${text.slice(0, text.indexOf('\r\n'))}`, at);
  return { model: field('model'), language: field('language'), prompt: field('prompt'), wav: at < 0 ? null : body.subarray(at, end) };
}

/** A port nothing listens on now. */
async function freePort() {
  const s = await fakeServer();
  await s.close();
  return s.port;
}

const tone = (ms, { rate = 16000, channels = 1, amp = 5000, hz = 440 } = {}) => {
  const frames = Math.round(rate * ms / 1000);
  const b = Buffer.alloc(frames * channels * 2);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) b.writeInt16LE(Math.round(amp * Math.sin(2 * Math.PI * hz * i / rate)), (i * channels + c) * 2);
  return b;
};
const quiet = (ms, { rate = 16000, channels = 1 } = {}) => Buffer.alloc(Math.round(rate * ms / 1000) * channels * 2);
/** As the capture delivers it: 20 ms at a time. */
function feed(stt, pcm, { rate = 16000, channels = 1 } = {}) {
  const step = rate / 50 * channels * 2;
  for (let i = 0; i < pcm.length; i += step) stt.write(pcm.subarray(i, i + step));
}

function provider(t, url, model = 'whisper-1') {
  const stt = new LocalServerSTT({ url, model });
  const got = { texts: [], errors: [], recovered: 0, warnings: [] };
  stt.on('transcript', (s) => { assert.equal(s.isFinal, true); got.texts.push(s.text); });
  stt.on('error', (e) => got.errors.push(e.code));
  stt.on('recovered', () => got.recovered++);
  stt.on('warning', (w) => got.warnings.push(w.code));
  t.after(() => stt.stop());
  return { stt, got };
}

// ── The address ─────────────────────────────────────────────────────────────

test('only this computer is accepted, however the address is written', () => {
  const ok = {
    '': 'http://127.0.0.1:8000',
    '127.0.0.1:9000': 'http://127.0.0.1:9000',
    'localhost:8000': 'http://localhost:8000',
    ' HTTP://LocalHost:8000/ ': 'http://localhost:8000',
    'http://127.8.9.1:1/v1/': 'http://127.8.9.1:1/v1',
    'http://[::1]:8000': 'http://[::1]:8000',
    'http://[0:0:0:0:0:0:0:1]:8000': 'http://[::1]:8000',
    'http://127.1:8000': 'http://127.0.0.1:8000',
    'http://2130706433:8000': 'http://127.0.0.1:8000',
    'https://localhost:8443': 'https://localhost:8443',
    'http://127.0.0.1:8000/v1/audio/transcriptions': 'http://127.0.0.1:8000/v1',
  };
  for (const [input, url] of Object.entries(ok)) assert.deepEqual(parseLocalServerUrl(input), { ok: true, url }, input);

  const refused = {
    not_this_computer: [
      'http://192.168.1.5:8000', 'http://10.0.0.1', 'http://0.0.0.0:8000', 'http://example.com', 'http://127.0.0.1.example.com',
      'http://localhost.example.com', 'http://localhost.', 'http://127.0.0.1.nip.io', 'http://[::ffff:127.0.0.1]:8000', 'http://[::]:8000',
      'http://[fe80::1]', 'http://169.254.169.254', 'http://128.0.0.1', 'http://notlocalhost:8000',
    ],
    address_has_login: ['http://user:pw@127.0.0.1:8000', 'http://user@localhost', 'user:pw@127.0.0.1:8000', 'http://127.0.0.1:80@example.com'],
    invalid_address: ['ftp://127.0.0.1', 'file:///c:/x', 'http://', 'http://127.0.0.1:99999', 'http://127.0.0.1/?a=1', 'http://127.0.0.1/#x', 'x'.repeat(400), 7, {}, ['http://127.0.0.1']],
  };
  for (const [error, inputs] of Object.entries(refused)) {
    for (const input of inputs) assert.deepEqual(parseLocalServerUrl(input), { ok: false, error }, String(input));
  }
});

test('the endpoint and the model name', () => {
  assert.equal(localServerEndpoint('http://127.0.0.1:8000', 'audio/transcriptions'), 'http://127.0.0.1:8000/v1/audio/transcriptions');
  assert.equal(localServerEndpoint('http://127.0.0.1:8000/v1', 'models'), 'http://127.0.0.1:8000/v1/models');
  assert.equal(parseLocalServerModel('  '), 'whisper-1');
  assert.equal(parseLocalServerModel(' Systran/faster-whisper-small '), 'Systran/faster-whisper-small');
  for (const bad of ['a\r\nb', 'x'.repeat(201), 5, {}]) assert.equal(parseLocalServerModel(bad), null);
});

test('every request checks the address again and carries no key', async (t) => {
  const s = await fakeServer();
  t.after(s.close);
  assert.equal(await transcribeOnLocalServer({ url: s.url, model: 'm1' }, localServerTestClip()), 'text 1');
  const { headers, url, model } = s.uploads[0];
  assert.equal(url, '/v1/audio/transcriptions');
  assert.equal(model, 'm1');
  for (const h of ['authorization', 'x-api-key', 'api-key', 'cookie', 'transfer-encoding']) assert.equal(headers[h], undefined, h);
  assert.ok(Number(headers['content-length']) > 32000);
  // Past the settings check (an edited settings file): refused at the request itself.
  for (const bad of ['http://192.168.1.5:8000', `http://u:p@127.0.0.1:${s.port}`]) {
    await assert.rejects(transcribeOnLocalServer({ url: bad, model: 'm' }, localServerTestClip()), { code: 'local_server_address' });
    assert.equal(await localServerAnswers(bad), false);
  }
  assert.equal(s.uploads.length, 1);
});

test('"localhost" reaches this computer, and a proxy setting is ignored', async (t) => {
  const s = await fakeServer();
  t.after(s.close);
  const proxy = await fakeServer();
  t.after(proxy.close);
  const names = ['http_proxy', 'HTTP_PROXY', 'no_proxy', 'NO_PROXY'];
  const before = names.map((k) => process.env[k]);
  t.after(() => names.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; }));
  delete process.env.no_proxy; delete process.env.NO_PROXY;
  process.env.http_proxy = proxy.url;
  process.env.HTTP_PROXY = proxy.url;
  assert.equal(await transcribeOnLocalServer({ url: `http://localhost:${s.port}`, model: 'm' }, localServerTestClip()), 'text 1');
  assert.equal(proxy.uploads.length, 0);
});

test('a redirect is refused, so the audio stops at the address given', async (t) => {
  const elsewhere = await fakeServer();
  t.after(elsewhere.close);
  for (const status of [301, 302, 307, 308]) {
    const s = await fakeServer(() => ({ status, headers: { location: `${elsewhere.url}/v1/audio/transcriptions` } }));
    await assert.rejects(transcribeOnLocalServer({ url: s.url, model: 'm' }, localServerTestClip()), { code: 'local_server_redirect' });
    await s.close();
  }
  assert.equal(elsewhere.uploads.length, 0);
});

test('each answer that is not a transcript has its own code', async (t) => {
  const cases = [
    [{ status: 401 }, 'local_server_needs_key'], [{ status: 403 }, 'local_server_needs_key'],
    [{ status: 404 }, 'local_server_not_found'], [{ status: 400 }, 'local_server_rejected'], [{ status: 422 }, 'local_server_rejected'],
    [{ status: 500 }, 'local_server_error'], [{ status: 503 }, 'local_server_error'], [{ drop: true }, 'local_server_error'],
    [{ body: '<html>hello</html>', headers: { 'content-type': 'text/html' } }, 'local_server_bad_reply'],
    [{ body: { ok: true } }, 'local_server_bad_reply'], [{ body: { text: 'x'.repeat(1_100_000) } }, 'local_server_bad_reply'],
  ];
  let answer;
  const s = await fakeServer(() => answer);
  t.after(s.close);
  const config = { url: s.url, model: 'm' };
  for (const [a, code] of cases) {
    answer = a;
    await assert.rejects(transcribeOnLocalServer(config, localServerTestClip()), { code }, JSON.stringify(a).slice(0, 60));
  }
  answer = { delay: 500 };
  await assert.rejects(transcribeOnLocalServer(config, localServerTestClip(), { timeoutMs: 60 }), { code: 'local_server_timeout' });
  await assert.rejects(transcribeOnLocalServer({ url: `http://127.0.0.1:${await freePort()}`, model: 'm' }, localServerTestClip()), (e) => {
    assert.equal(e.code, 'local_server_unreachable');
    // What main logs must not hold the request, which is the audio.
    assert.deepEqual(Object.keys(e).sort(), ['aborted', 'code', 'name']);
    return true;
  });
});

// ── The audio ───────────────────────────────────────────────────────────────

test('48 kHz stereo arrives as a mono 16-bit 16 kHz WAV, cut at the pause, with nothing sent for silence', async (t) => {
  const s = await fakeServer();
  t.after(s.close);
  const { stt, got } = provider(t, s.url);
  const f = { rate: 48000, channels: 2 };
  stt.setSampleRate(48000);
  stt.setAudioChannelCount(2);
  stt.setRecognitionLanguage('english-us');
  stt.start();
  feed(stt, quiet(3000, f), f);
  stt.notifySpeechEnded();
  feed(stt, tone(1000, f), f);
  assert.equal(stt.hasPendingWork(), false);
  stt.notifySpeechEnded();
  assert.equal(stt.hasPendingWork(), true);
  await until(() => got.texts.length === 1, 'the text');
  assert.deepEqual(got.texts, ['text 1']);
  assert.equal(stt.hasPendingWork(), false);

  const { wav, language, prompt } = s.uploads[0];
  assert.equal(language, 'en');
  assert.equal(prompt, undefined);
  assert.equal(wav.toString('latin1', 0, 4) + wav.toString('latin1', 8, 16), 'RIFFWAVEfmt ');
  assert.deepEqual([wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt32LE(28), wav.readUInt16LE(32), wav.readUInt16LE(34)], [1, 1, 16000, 32000, 2, 16]);
  const samples = wav.readUInt32LE(40) / 2;
  assert.equal(wav.length, 44 + samples * 2);
  assert.equal(wav.readUInt32LE(4), 36 + samples * 2);
  // One second of speech and at most 0.32 s of the three quiet seconds before it.
  assert.ok(samples >= 16000 && samples <= 16000 * 1.33, `${samples} samples`);
  // Still 440 Hz: the rate is real, not only written in the header.
  let ups = 0;
  for (let i = samples - 15999; i < samples; i++) if (wav.readInt16LE(44 + (i - 1) * 2) < 0 && wav.readInt16LE(44 + i * 2) >= 0) ups++;
  assert.ok(Math.abs(ups - 440) <= 3, `${ups} Hz`);

  // A pause without the native speech end cuts too, and silence alone sends nothing.
  feed(stt, tone(500, f), f);
  feed(stt, quiet(900, f), f);
  await until(() => got.texts.length === 2, 'the second text');
  feed(stt, quiet(30000, f), f);
  stt.finalize();
  await sleep(50);
  assert.equal(s.uploads.length, 2);
  assert.deepEqual(got.errors, []);
});

test('someone who never pauses is cut at the quietest moment, and no audio is lost', async (t) => {
  const s = await fakeServer();
  t.after(s.close);
  const { stt, got } = provider(t, s.url);
  stt.start();
  feed(stt, tone(10_000));
  feed(stt, tone(100, { amp: 300 })); // a breath, still louder than silence
  feed(stt, tone(3_900));
  stt.notifySpeechEnded();
  await until(() => got.texts.length === 2, 'both clips');
  const ms = s.uploads.map((u) => (u.wav.length - 44) / 32);
  assert.ok(ms[0] > 9_900 && ms[0] <= 10_100, `cut at ${ms[0]} ms`);
  assert.equal(ms[0] + ms[1], 14_000);
});

test('what Whisper makes up for a cough or silence is not a transcript', async (t) => {
  let text;
  const s = await fakeServer(() => ({ body: { text } }));
  t.after(s.close);
  const say = (reply) => { text = reply; return transcribeOnLocalServer({ url: s.url, model: 'm' }, localServerTestClip()); };
  for (const made of ['', ' [BLANK_AUDIO]', 'Thanks for watching!', 'you', '(upbeat music)', 'Thank you. '.repeat(20)]) assert.equal(await say(made), '', made);
  for (const real of ['Yes.', 'Thank you, that helps.', 'What is a B-tree?']) assert.equal(await say(real), real);
});

test('the word list goes along, and its echo is not a transcript', async (t) => {
  setSttDictionaryTerms(['Kubernetes', 'Grafana']);
  t.after(() => setSttDictionaryTerms([]));
  const s = await fakeServer((u, n) => ({ body: { text: n === 1 ? ' Glossary: Kubernetes, Grafana. ' : ' We run Kubernetes. ' } }));
  t.after(s.close);
  const { stt, got } = provider(t, s.url);
  stt.start();
  for (let i = 0; i < 2; i++) { feed(stt, tone(600)); stt.notifySpeechEnded(); }
  await until(() => s.uploads.length === 2 && got.texts.length === 1, 'the second clip');
  assert.match(s.uploads[0].prompt, /^Glossary: .*Kubernetes, Grafana\.$/);
  assert.deepEqual(got.texts, ['We run Kubernetes.']);
});

// ── Outages ─────────────────────────────────────────────────────────────────

test('a server that is not running is said at the start, and speech waits for it in order', async (t) => {
  const port = await freePort();
  const { stt, got } = provider(t, `http://127.0.0.1:${port}`);
  stt.start();
  await until(() => got.errors.length === 1, 'the first error, before anyone spoke');
  assert.deepEqual(got.errors, ['local_server_unreachable']);
  for (const ms of [500, 600, 700]) { feed(stt, tone(ms)); stt.notifySpeechEnded(); }
  assert.equal(stt.hasPendingWork(), false, 'the end of a meeting does not wait for a server that is off');
  assert.equal(got.texts.length, 0);

  const s = await fakeServer(undefined, { port });
  t.after(s.close);
  await until(() => got.texts.length === 3, 'all three clips after the server came back', 12_000);
  assert.equal(got.recovered, 1);
  assert.deepEqual(got.texts, ['text 1', 'text 2', 'text 3']);
  assert.deepEqual(s.uploads.map((u) => (u.wav.length - 44) / 32), [500, 600, 700]);
  assert.ok(got.errors.every((c) => c === 'local_server_unreachable') && got.errors.length <= 5, got.errors.join());
});

test('it recovers by itself with nothing said, and a server that dies in a meeting costs no words', async (t) => {
  const port = await freePort();
  const { stt, got } = provider(t, `http://127.0.0.1:${port}`);
  stt.start();
  await until(() => got.errors.length === 1, 'the error');
  let s = await fakeServer(undefined, { port });
  await until(() => got.recovered === 1, 'recovery without speech');
  assert.equal(s.uploads.length, 0);
  await s.close();

  feed(stt, tone(500)); stt.notifySpeechEnded();
  await until(() => got.errors.length === 2, 'the second outage');
  s = await fakeServer(() => ({ body: { text: 'kept' } }), { port });
  t.after(() => s.close());
  await until(() => got.texts.length === 1, 'the kept words');
  assert.deepEqual(got.texts, ['kept']);
  assert.equal(got.recovered, 2);
});

test('a busy server is retried with the same clip; one it refuses does not hold up the rest', async (t) => {
  const s = await fakeServer((u, n) => (n <= 2 ? { status: 503 } : n === 4 ? { status: 400 } : { body: { text: `clip ${(u.wav.length - 44) / 32}` } }));
  t.after(s.close);
  const { stt, got } = provider(t, s.url);
  stt.start();
  for (const ms of [500, 600, 700]) { feed(stt, tone(ms)); stt.notifySpeechEnded(); }
  await until(() => got.texts.length === 2, 'the clips around the refused one', 12_000);
  assert.deepEqual(got.texts, ['clip 500', 'clip 700']);
  assert.deepEqual(got.errors, ['local_server_error', 'local_server_error', 'local_server_rejected']);
});

test('a long outage keeps the newest two minutes', async (t) => {
  const port = await freePort();
  const { stt, got } = provider(t, `http://127.0.0.1:${port}`);
  stt.start();
  for (let i = 0; i < 20; i++) { feed(stt, tone(8_000 + i * 20)); stt.notifySpeechEnded(); }
  const s = await fakeServer(undefined, { port });
  t.after(s.close);
  await until(() => got.recovered === 1 && s.uploads.length >= 10 && !stt.hasPendingWork(), 'the queue to empty', 12_000);
  const ms = s.uploads.map((u) => (u.wav.length - 44) / 32);
  assert.ok(ms.reduce((a, b) => a + b, 0) <= 120_000 + 8_400, `${ms.reduce((a, b) => a + b, 0)} ms kept`);
  assert.equal(ms.at(-1), 8_380, 'the newest is there');
  assert.deepEqual(got.warnings, ['local_server_audio_dropped']);
});

test('stop during an upload: no text and no error afterwards, and the next meeting starts clean', async (t) => {
  const s = await fakeServer((u, n) => ({ delay: n === 1 ? 300 : 0, body: { text: n === 1 ? 'old meeting' : 'new meeting' } }));
  t.after(s.close);
  const { stt, got } = provider(t, s.url);
  stt.start();
  feed(stt, tone(500)); stt.notifySpeechEnded();
  await until(() => s.uploads.length === 1, 'the upload');
  stt.stop();
  assert.equal(stt.hasPendingWork(), false);
  stt.write(tone(500));
  stt.start();
  feed(stt, tone(500)); stt.notifySpeechEnded();
  await sleep(500);
  assert.deepEqual(got.texts, ['new meeting']);
  assert.deepEqual(got.errors, []);
});

test('text says how long ago its words were said, also for the clips behind the first one', async (t) => {
  const port = await freePort();
  const { stt } = provider(t, `http://127.0.0.1:${port}`);
  const ages = [];
  stt.on('transcript', (s) => ages.push(s.ageMs));
  stt.start();
  await sleep(50);
  for (let i = 0; i < 3; i++) { feed(stt, tone(500)); stt.notifySpeechEnded(); }
  await sleep(1500);
  const s = await fakeServer(undefined, { port });
  t.after(s.close);
  await until(() => ages.length === 3, 'the three clips', 12_000);
  assert.ok(ages.every((ms) => ms >= 1500 && ms < 14_000), ages.join());
  feed(stt, tone(500)); stt.notifySpeechEnded();
  await until(() => ages.length === 4, 'a live clip');
  assert.ok(ages[3] < 1000, `${ages[3]} ms`);
});

test('a refused clip does not cost the last words of the meeting', async (t) => {
  const s = await fakeServer((u, n) => (n === 1 ? { status: 400 } : {}));
  t.after(s.close);
  const { stt, got } = provider(t, s.url);
  stt.start();
  for (let i = 0; i < 2; i++) { feed(stt, tone(500)); stt.notifySpeechEnded(); }
  await until(() => got.errors.length === 1, 'the refusal');
  assert.equal(stt.finalize(), true, 'the end of the meeting waits: the server is there');
  await until(() => got.texts.length === 1, 'the clip after it');
  assert.equal(stt.hasPendingWork(), false);
});

test('correcting the address during an outage keeps what was said', async (t) => {
  const s = await fakeServer((u) => ({ body: { text: `clip ${(u.wav.length - 44) / 32}` } }));
  t.after(s.close);
  const wrong = provider(t, `http://127.0.0.1:${await freePort()}`);
  wrong.stt.start();
  for (const ms of [500, 600]) { feed(wrong.stt, tone(ms)); wrong.stt.notifySpeechEnded(); }
  feed(wrong.stt, tone(700)); // still being said
  const waiting = wrong.stt.takeWaiting();
  wrong.stt.stop();
  const right = provider(t, s.url);
  right.stt.keepWaiting(waiting);
  right.stt.start();
  await until(() => right.got.texts.length === 3, 'the kept clips');
  assert.deepEqual(right.got.texts, ['clip 500', 'clip 600', 'clip 700']);
  assert.deepEqual(wrong.got.texts, []);

  // In main: only from one LocalServerSTT to the next, before the new one starts.
  const main = read('electron/main.ts');
  const rebuild = main.slice(main.indexOf('private async _doReconfigureSttProvider('), main.indexOf('private releaseOrphanedRebuild('));
  const take = rebuild.indexOf('s instanceof LocalServerSTT ? s.takeWaiting() : []');
  const keep = rebuild.indexOf('if (s instanceof LocalServerSTT && isRebuildMeeting()) s.keepWaiting(waiting[i])');
  assert.ok(take > 0 && take < rebuild.indexOf('this.googleSTT.stop()'));
  assert.ok(keep > take && keep < rebuild.indexOf("this.startCaptureChannels('reconfigureSttProvider')"));
});

/** main's ingestSegment as it is written, on a fake AppState. */
function ingest({ practice = null, autoAnswer = false } = {}) {
  const ts = require('typescript');
  const main = read('electron/main.ts');
  const at = main.indexOf('private ingestSegment(');
  const body = main.slice(at, main.indexOf('\n  }\n', at) + 4).replace('private ', '');
  const js = ts.transpileModule(`class A { ${body} }\nreturn A;`, { compilerOptions: { target: 'ES2022' } }).outputText;
  const { LATE_SPEECH_MS, recoveredLineMayBeAnswered } = dist('audio/sttGapRecovery.js');
  const A = new Function('withVoiceEpoch', 'punctuationSourceFor', 'LATE_SPEECH_MS', 'recoveredLineMayBeAnswered', 'require', js)(
    (id) => id, () => 'unavailable', LATE_SPEECH_MS, recoveredLineMayBeAnswered, () => ({ ModesManager: { getInstance: () => ({ isPremiumKnowledgeInterceptAllowed: () => false }) } }));
  const did = { live: [], recovered: [], pressed: [], auto: [], shown: [] };
  const app = Object.assign(new A(), {
    practice, isMeetingActive: true,
    meetingAutoStop: { noteTranscript() {} },
    _micEcho: { noteInterviewer() {}, isEcho: () => false },
    intelligenceManager: { handleTranscript: (s) => did.live.push(s), insertRecoveredTranscript: (s) => did.recovered.push(s) },
    contentTraceEnabled: () => false,
    isAutoAnswerActive: () => autoAnswer,
    trainingUploader: () => ({ noteAutoAnswerRan() {} }),
    simpleAutoAnswer: { ingest: (s) => did.auto.push(s) },
    getHandsFreeAnswers: () => ({ available: true, enabled: true }),
    handsFreeAnswers: { hear: (_who, text) => did.pressed.push(text) },
    sendThrottledTranscript: (p) => did.shown.push(p),
  });
  return { did, say: (who, text, ageMs) => app.ingestSegment(who, { text, isFinal: true, confidence: 1, ageMs }, 'local-server') };
}

test('words from before an outage are kept where they were said, and nothing answers them', () => {
  const { did, say } = ingest({ autoAnswer: true });
  say('interviewer', 'Why did you leave your last job?', 100_000);
  say('user', 'make it shorter', 90_000);
  say('interviewer', 'And what about Kafka?', 30_000);
  assert.deepEqual([did.live, did.pressed], [[], []], 'no hands-free press, no follow-up, no restarted answer');
  assert.deepEqual(did.recovered.map((s) => [s.speaker, s.marker, Math.round((Date.now() - s.timestamp) / 1000)]),
    [['interviewer', 'recovered', 100], ['user', 'recovered', 90], ['interviewer', 'recovered', 30]]);
  assert.deepEqual(did.auto.map((s) => s.text), ['And what about Kafka?'], 'Auto Answer has a judge, and the rule it had for recovered lines');
  assert.ok(did.shown.length === 3 && Date.now() - did.shown[0].timestamp >= 100_000);

  // A normal delay, and a provider that says no age: live, as before.
  say('interviewer', 'Ready?', 4_000);
  say('interviewer', 'So, are you ready?', undefined);
  assert.deepEqual(did.live.map((s) => s.text), ['Ready?', 'So, are you ready?']);
  assert.deepEqual(did.pressed, ['Ready?', 'So, are you ready?']);
  assert.ok(did.live.every((s) => Date.now() - s.timestamp < 1000));
});

test('the Answer button does not take words said before it was pressed', () => {
  const ui = read('src/components/NativelyInterface.tsx');
  assert.match(ui, /recordingSinceRef\.current = Date\.now\(\);\s*isRecordingRef\.current = true;/);
  assert.match(ui, /if \(isRecordingRef\.current && transcript\.speaker === 'user'\) \{[^}]{0,260}if \(\(transcript\.timestamp \?\? Infinity\) < recordingSinceRef\.current\) return;/);
});

test('a switch from a cloud provider to this one opens no second transcription of the same audio', () => {
  assert.match(read('electron/main.ts'), /if \(!LOCAL_STT_PROVIDERS\.has\(effectiveSttId\)\) this\.sttGap\.onProviderError\(gapSource\);/);
});

// ── The rest of the app ─────────────────────────────────────────────────────

test('a failure never plans a cloud provider, whatever keys are saved', () => {
  const { planRecoveryTranscribers, LOCAL_STT_PROVIDERS } = dist('audio/sttGapRecovery.js');
  assert.ok(LOCAL_STT_PROVIDERS.has('local-server'));
  const configuredCloud = ['groq', 'openai', 'deepgram', 'soniox', 'qwen', 'elevenlabs'];
  const base = { primaryProvider: 'local-server', effectiveProvider: 'local-server', localOnly: false, configuredCloud };
  assert.deepEqual(planRecoveryTranscribers({ ...base, localModelAvailable: false }), []);
  assert.deepEqual(planRecoveryTranscribers({ ...base, localModelAvailable: true }), [{ id: 'local-whisper', kind: 'local' }]);
});

test('main reads every fault as one that passes, and the overlay names the server, not a key or the internet', () => {
  const src = read('electron/audio/LocalServerSTT.ts');
  const messages = [...src.matchAll(/^ {4}(local_server_\w+): '([^']+)',$/gm)];
  assert.equal(messages.length, 9);
  const causes = {};
  for (const [, code, message] of messages) {
    const verdict = classifySttError(Object.assign(new Error(message), { code }));
    assert.equal(verdict.kind, 'retry', code);
    // As main sends it once it has given up counting.
    const raw = `STT provider failed (5 consecutive errors): ${verdict.errorMessage}`;
    assert.equal(categorizeSttError(raw).category, 'local_server', code);
    causes[code] = sttConnectionCause(['', raw]);
    assert.equal(speechCodeToSend('local-server', code), code);
  }
  assert.equal(causes.local_server_unreachable, 'local-server-off');
  assert.equal(causes.local_server_error, 'local-server-fault');
  assert.equal(causes.local_server_timeout, 'local-server-fault');
  for (const c of ['needs_key', 'not_found', 'redirect', 'rejected', 'bad_reply', 'address']) assert.equal(causes[`local_server_${c}`], 'local-server-setup', c);
  // The others keep their advice.
  assert.equal(sttConnectionCause(['connect ECONNREFUSED 1.2.3.4:443']), 'unreachable');
});

test('every list of speech providers knows the id', () => {
  assert.equal(speechProviderToSend('local-server'), 'local-server');
  assert.equal(userRunAi('local-server'), 'local-server');
  assert.equal(speechRoute('local-server'), 'local');
  for (const platform of ['darwin', 'win32']) assert.equal(speechStep(platform, { sttProvider: 'local-server' }).state, 'done');
  assert.deepEqual(dist('audio/sttTailTiming.js').sttTailTimingFor('local-server'), { idleMs: 500, timeoutMs: 60_000 });
  assert.equal(dist('audio/sttFailover.js').sttProviderName('local-server'), 'your local speech server');
  assert.equal(dist('llm/punctuationProvenance.js').punctuationSourceFor('local-server', true), 'unavailable');
  assert.match(read('electron/main.ts'), /sttProvider === 'local-server'\) \{[\s\S]{0,200}new LocalServerSTT\(/);
  assert.match(read('electron/audio/sttRecoveryTranscribers.ts'), /case 'local-server': \{/);
  for (const [, values] of read('electron/services/telemetry/eventCatalogue.json').matchAll(/"values": \[([^\]]*"apple-speech"[^\]]*)\]/g)) assert.match(values, /"local-server"/);
});

test('the settings channels check what they are given, save both or neither, and rebuild a running provider', async (t) => {
  const s = await fakeServer();
  t.after(s.close);
  const store = {};
  let provider = 'local-server';
  let failOn = null;
  // Both managers live on globalThis, so the fakes are what every bundle finds.
  globalThis.__nativelyCredentialsManagerV1__ = { getSttProvider: () => provider };
  globalThis.__nativelySettingsManagerV1__ = { get: (k) => store[k], set: (k, v) => { if (k === failOn) return false; store[k] = v; return true; } };
  t.after(() => { delete globalThis.__nativelySettingsManagerV1__; delete globalThis.__nativelyCredentialsManagerV1__; });
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (id, ...rest) {
    if (id === 'electron') return { app: { getPath: () => path.join(os.tmpdir(), 'never-written'), isPackaged: false }, safeStorage: {} };
    return load.call(this, id, ...rest);
  };
  t.after(() => { Module._load = load; });
  const { registerSpeechServerIpc } = dist('services/speechServer/ipc.js');
  const channels = {};
  let rebuilt = 0;
  registerSpeechServerIpc({ reconfigureSttProvider: async () => { rebuilt++; } }, (name, fn) => { channels[name] = (arg) => fn({}, arg); });

  assert.deepEqual(await channels['speech-server:get'](), { success: true, url: 'http://127.0.0.1:8000', model: 'whisper-1' });
  for (const [input, error] of [
    [{ url: 'http://example.com', model: 'm' }, 'not_this_computer'], [{ url: 'http://a:b@127.0.0.1' }, 'address_has_login'],
    [{ url: 5 }, 'invalid_address'], [{ url: '', model: { a: 1 } }, 'invalid_model'],
  ]) {
    assert.deepEqual(await channels['speech-server:save'](input), { success: false, error });
    assert.deepEqual(await channels['speech-server:test'](input), { success: false, error });
  }
  assert.deepEqual(store, {});

  assert.deepEqual(await channels['speech-server:save']({ url: `127.0.0.1:${s.port}/`, model: ' big ' }), { success: true, url: s.url, model: 'big' });
  assert.equal(rebuilt, 1);
  await channels['speech-server:save']({ url: s.url, model: 'big' });
  assert.equal(rebuilt, 1, 'nothing changed, nothing rebuilt');
  failOn = 'localSpeechServerModel';
  assert.deepEqual(await channels['speech-server:save']({ url: 'localhost:1', model: 'x' }), { success: false, error: 'not_saved' });
  assert.deepEqual(store, { localSpeechServerUrl: s.url, localSpeechServerModel: 'big' });
  failOn = null;
  provider = 'deepgram';
  await channels['speech-server:save']({ url: s.url, model: 'small' });
  assert.equal(rebuilt, 1, 'another provider is running');

  const passed = await channels['speech-server:test']({ url: s.url, model: 'small' });
  assert.equal(passed.success, true);
  assert.ok(passed.ms >= 0);
  assert.equal(s.uploads.at(-1).model, 'small');
  assert.deepEqual(await channels['speech-server:test']({ url: `http://127.0.0.1:${await freePort()}`, model: 'm' }), { success: false, error: 'local_server_unreachable' });
});
