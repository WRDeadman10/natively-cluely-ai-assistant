// A chosen local or gateway model survives opening AI Providers before its list has loaded. No platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { onlyItsListIsMissing } from '../defaultModelKept.mjs';

const ollama = (models, on = true) => [{ prefix: 'ollama-', on, models }, { prefix: 'litellm/', on: false, models: [] }];

test('kept while the list is loading or the server is off; replaced only when it is really gone', () => {
  assert.equal(onlyItsListIsMissing('ollama-qwen3.5:9b', ollama([])), true, 'seen live: replaced by a cloud model');
  assert.equal(onlyItsListIsMissing('ollama-qwen3.5:9b', ollama(['llama4:8b'])), false, 'uninstalled');
  assert.equal(onlyItsListIsMissing('ollama-qwen3.5:9b', ollama([], false)), false, 'Ollama switched off in Settings');
  assert.equal(onlyItsListIsMissing('gpt-5.4', ollama([])), false);
  assert.equal(onlyItsListIsMissing('litellm/x', ollama([])), false, 'its proxy was removed');
});

test('AI Providers asks before it replaces the saved model, and still shows it', () => {
  const src = fs.readFileSync(new URL('../../components/settings/AIProvidersSettings.tsx', import.meta.url), 'utf8');
  const effect = src.slice(src.indexOf('// Keep the persisted default model from pointing at'), src.indexOf('window.electronAPI?.setDefaultModel?.(next)'));
  assert.match(effect, /onlyItsListIsMissing\(defaultModel, modelServers\)\) return;/);
  assert.match(src, /if \(defaultModel\.startsWith\('ollama-'\) && ollamaModels\.length === 0\)/);
});
