// Measures the answer bank's matcher with the bundled embedding model, offline.
//
//   npm run build:electron
//   node scripts/answer-bank-eval.mjs <answer-bank.json> [--sweep]
//
// Every phrasing is held out in turn and matched against the rest of the bank,
// so a hit is a wording the bank has not seen. The second list holds questions
// it should leave alone. Node only: the same on macOS and Windows.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/services/answerBank/bankCore.js'));

const OUTSIDE = [
  'Can you hear me okay?', 'Shall we wait for my colleague to join?', 'What is the weather like there today?', 'Do you want me to share my screen?',
  'Could you repeat the last part please?', 'What are your salary expectations?', 'When could you start?', 'Tell me about a conflict with a coworker.',
  'What is your biggest weakness?', 'Where do you see yourself in five years?', 'Why are you leaving your current job?', 'How do you set up a Kubernetes cluster?',
  'What is the difference between SQL and NoSQL?', 'How does React handle state?', 'Have you used Terraform in production?', 'What did you think of our latest product?',
  'Do you have any questions for us?', 'How would you price a new subscription plan?', 'What is your favourite book?', 'How does TCP congestion control work?',
  'Explain how a transformer language model works.', 'What is the capital of France?', 'Did you find our office easily?', 'How do you handle GDPR requests?',
  'Can we schedule the next round on Tuesday?', 'What is a Docker image?', 'How would you design a URL shortener?', 'What is your visa status?',
  'How do you centre a div in CSS?', 'What is the CAP theorem?',
];

const { pipeline, env } = await import('@huggingface/transformers');
env.allowRemoteModels = false;
env.localModelPath = path.join(root, 'resources', 'models');
env.cacheDir = env.localModelPath;
const embed = await pipeline('feature-extraction', 'Xenova/multilingual-e5-small', { dtype: 'q8' });
async function vectors(texts, prefix = 'query: ') {
  const out = [];
  for (let i = 0; i < texts.length; i += 16) {
    const t = await embed(texts.slice(i, i + 16).map((x) => prefix + x), { pooling: 'mean', normalize: true });
    out.push(...t.tolist());
  }
  return out;
}

const bank = core.parseBank(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
const asks = bank.flatMap((e, entry) => e.ask.map((text, i) => ({ entry, i, text })));
const [askVectors, pointVectors, outsideVectors] = [await vectors(asks.map((a) => a.text)), await vectors(bank.map(core.entryText), 'passage: '), await vectors(OUTSIDE)];
const full = core.buildIndex(bank, askVectors, pointVectors);

const held = asks.filter((a) => bank[a.entry].ask.length > 1).map((a) => {
  const k = asks.indexOf(a);
  const entries = bank.map((e, j) => (j === a.entry ? { ...e, ask: e.ask.filter((_, i) => i !== a.i) } : e));
  return { text: a.text, id: bank[a.entry].id, ranked: core.rankEntries(a.text, askVectors[k], core.buildIndex(entries, askVectors.filter((_, j) => j !== k), pointVectors)).slice(0, 3) };
});
const outside = OUTSIDE.map((text, k) => ({ text, top: core.rankEntries(text, outsideVectors[k], full)[0] }));
const pct = (n, d) => `${((100 * n) / d).toFixed(1)}%`;

console.log(`${bank.length} entries, ${asks.length} phrasings, ${OUTSIDE.length} outside questions`);
console.log('right entry first:', pct(held.filter((h) => h.ranked[0].entry.id === h.id).length, held.length), ' in top 3:', pct(held.filter((h) => h.ranked.some((r) => r.entry.id === h.id)).length, held.length));
for (const at of process.argv.includes('--sweep') ? [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8] : [core.MATCH_AT]) {
  const pick = (ranked) => ranked.slice(0, 3).filter((m) => m.score >= at && ranked[0].score - m.score <= core.NEAR_BEST);
  const served = held.map((h) => pick(h.ranked).map((m) => m.entry.id));
  console.log(`cut-off ${at}: right notes ${pct(served.filter((s, i) => s.includes(held[i].id)).length, held.length)}`
    + `  only wrong notes ${pct(served.filter((s, i) => s.length && !s.includes(held[i].id)).length, held.length)}`
    + `  no notes ${pct(served.filter((s) => !s.length).length, held.length)}  outside wrongly matched ${outside.filter((o) => o.top.score >= at).length}/${OUTSIDE.length}`
    + `  topics sent ${(served.reduce((n, s) => n + s.length, 0) / (served.filter((s) => s.length).length || 1)).toFixed(1)}`);
}
console.log('closest outside questions:');
for (const o of [...outside].sort((a, b) => b.top.score - a.top.score).slice(0, 8)) console.log(`  ${o.top.score.toFixed(2)} ${o.text} -> ${o.top.entry.id}`);
