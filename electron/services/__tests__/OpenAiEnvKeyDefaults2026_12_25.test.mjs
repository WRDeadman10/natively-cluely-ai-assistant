// A source build with only OPENAI_API_KEY in the environment must answer and
// transcribe with OpenAI, without the key reaching disk, a packaged build, a
// custom endpoint, or a user who chose another speech provider.
//
// Run via: npm run build:electron && node --test electron/services/__tests__/OpenAiEnvKeyDefaults2026_12_25.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { hasOwnAiKey } from '../../../src/lib/trialPolicy.mjs';

const require = createRequire(import.meta.url);
const COMPILED = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../dist-electron/electron/services/CredentialsManager.js',
);
const ENV_KEY = 'sk-env-TEST-only';
const VARS = ['OPENAI_API_KEY', 'GEMINI_API_KEY'];
const saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));

let electron;
const origLoad = Module._load;
Module._load = function patched(request) {
  return request === 'electron' ? electron : origLoad.apply(this, arguments);
};

/** A cold start against `userData` (a new empty profile by default). */
function start({ isPackaged = false, userData = fs.mkdtempSync(path.join(os.tmpdir(), 'openai-env-')) } = {}) {
  electron = {
    app: { getPath: () => userData, isPackaged, getVersion: () => '0.0.0-test' },
    safeStorage: { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'basic_text' },
  };
  delete require.cache[require.resolve(COMPILED)];
  delete globalThis.__nativelyCredentialsManagerV1__;
  const mod = require(COMPILED);
  const cm = mod.CredentialsManager.getInstance();
  cm.init();
  return { cm, mod, userData };
}

beforeEach(() => { process.env.OPENAI_API_KEY = ENV_KEY; delete process.env.GEMINI_API_KEY; });
after(() => {
  Module._load = origLoad;
  for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; }
});

test('only OPENAI_API_KEY set: OpenAI answers and transcribes, and nothing is written', () => {
  const { cm, mod, userData } = start();
  assert.equal(cm.getDefaultModel(), 'gpt-5.4');
  assert.equal(cm.getSttProvider(), 'openai');
  assert.equal(cm.getOpenAiSttApiKey(), ENV_KEY);
  assert.deepEqual(mod.resolveSttTestKey('openai', mod.USE_STORED_KEY_SENTINEL), { ok: true, apiKey: ENV_KEY });
  assert.equal(cm.getAllCredentials().openAiSttApiKey, undefined);
  assert.deepEqual(fs.readdirSync(userData).filter((f) => f.endsWith('.enc')), []);
});

test('a packaged build ignores the environment key', () => {
  const { cm } = start({ isPackaged: true });
  assert.equal(cm.getDefaultModel(), 'gemini-3.1-flash-lite');
  assert.equal(cm.getSttProvider(), 'none');
  assert.equal(cm.getOpenAiSttApiKey(), undefined);
});

test('an explicit choice wins, also after a restart, and never exposes the key to STT recovery', () => {
  for (const choice of ['none', 'local-whisper']) {
    const { cm, userData } = start();
    assert.equal(cm.setSttProvider(choice), true);
    for (const m of [cm, start({ userData }).cm]) {
      assert.equal(m.getSttProvider(), choice);
      assert.equal(m.getOpenAiSttApiKey(), undefined);
    }
  }
});

test('the environment key is never offered to a custom speech endpoint', () => {
  const { cm } = start();
  cm.setOpenAiSttBaseUrl('https://speech.example.test/v1');
  assert.equal(cm.getOpenAiSttApiKey(), undefined);
});

test('a key saved in Settings beats the environment', () => {
  const { cm } = start();
  cm.setOpenAiSttApiKey('sk-saved-TEST-only');
  assert.equal(cm.getOpenAiSttApiKey(), 'sk-saved-TEST-only');
});

test('the environment key counts as an AI key of the user\'s own, so no trial starts', () => {
  assert.equal(hasOwnAiKey(start().cm.getCredentialsForOwnKeyCheck()), true);
  assert.equal(hasOwnAiKey(start({ isPackaged: true }).cm.getCredentialsForOwnKeyCheck()), false);
  delete process.env.OPENAI_API_KEY;
  assert.equal(hasOwnAiKey(start().cm.getCredentialsForOwnKeyCheck()), false);
});

test('a trial or Natively key does not take over the model or speech', () => {
  const { cm, userData } = start();
  cm.setNativelyApiKey('natively-TEST-only');
  for (const m of [cm, start({ userData }).cm]) {
    assert.equal(m.getDefaultModel(), 'gpt-5.4');
    assert.equal(m.getSttProvider(), 'openai');
  }
  delete process.env.OPENAI_API_KEY;
  const plain = start().cm;
  plain.setNativelyApiKey('natively-TEST-only');
  assert.equal(plain.getDefaultModel(), 'natively');
  assert.equal(plain.getSttProvider(), 'natively');
});

test('a trial that took the settings before gives them back to the environment key when it ends', () => {
  const { cm, userData } = start();
  cm.setDefaultModel('natively');
  cm.setSttProvider('natively');
  cm.setNativelyApiKey('');
  for (const m of [cm, start({ userData }).cm]) {
    assert.equal(m.getDefaultModel(), 'gpt-5.4');
    assert.equal(m.getSttProvider(), 'openai');
  }
  delete process.env.OPENAI_API_KEY;
  const plain = start().cm;
  plain.setDefaultModel('natively');
  plain.setSttProvider('natively');
  plain.setNativelyApiKey('');
  assert.equal(plain.getDefaultModel(), 'gemini-3.1-flash-lite');
  assert.equal(plain.getSttProvider(), 'none');
});

test('speech switched off stays off through a Natively key', () => {
  const { cm } = start();
  cm.setSttProvider('none');
  cm.setNativelyApiKey('natively-TEST-only');
  assert.equal(cm.credentials.sttProvider, 'none');
});

test('a key saved in Settings leaves the default to the model repair', () => {
  const { cm } = start();
  cm.setOpenaiApiKey('sk-saved-TEST-only');
  assert.equal(cm.getDefaultModel(), 'gemini-3.1-flash-lite');
});

test('no environment key: defaults are unchanged', () => {
  delete process.env.OPENAI_API_KEY;
  const { cm } = start();
  assert.equal(cm.getDefaultModel(), 'gemini-3.1-flash-lite');
  assert.equal(cm.getSttProvider(), 'none');
});
