// The answer bank: which entry a question gets, and that it can only ever help an answer.
// Platform-free: temp folders and fakes, no branch depends on the operating system.
// Run via: npm run build:electron && node --test electron/services/__tests__/AnswerBank2026_12_25.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../../../dist-electron/electron/services/answerBank/bankCore.js');
const { AnswerBank } = require('../../../dist-electron/electron/services/answerBank/index.js');
const { buildLocalPrompt } = require('../../../dist-electron/electron/services/answerBank/localPrompt.js');
const { preparedNotesSection } = require('../../../dist-electron/electron/context-intelligence/generation/prompt-composer.js');

const ENTRIES = [
  { id: 'unity-drawcalls', ask: ['How do you reduce draw calls?', 'Too many batches, what now?'], points: ['Profile with the Frame Debugger', 'Share materials'] },
  { id: 'me-intro', ask: ['Tell me about yourself', 'Give me a quick intro'], points: ['Senior Unity Developer', '8 years of Unity'] },
];
// Enough other topics for matching by meaning to switch on.
const FILLER = Array.from({ length: 24 }, (_, i) => ({ id: `x-other${i}`, ask: [`zzother${i}`], points: [`qqpoint${i}`] }));
const TOPICS = [/draw call|batches|frame rate tanks/i, /yourself|intro|background/i, ...FILLER.map((_, i) => new RegExp(`(?:zzother|qqpoint)${i}\\b`))];

/** Embeds by topic, so meaning is exact and the clock is ours. */
function setup({ entries = [...ENTRIES, ...FILLER], embed, enabled = true, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-bank-')) } = {}) {
  if (entries) fs.writeFileSync(path.join(dir, 'answer-bank.json'), JSON.stringify({ entries }));
  const s = { now: 1_000_000, embeds: 0, enabled, dir };
  const embedQuery = embed ?? (async (text) => {
    s.embeds++;
    const v = [...TOPICS.map((t) => (t.test(text) ? 1 : 0)), 0];
    if (!v.some(Boolean)) v[TOPICS.length] = 1;
    return v;
  });
  s.model = { model: 'fake', dimensions: TOPICS.length + 1, embedQuery, embed: embedQuery };
  s.bank = new AnswerBank({ dir, enabled: () => s.enabled, now: () => s.now, embedder: () => s.model });
  return s;
}

test('a bad entry is dropped, never the bank', () => {
  const good = core.parseBank({ entries: [null, 7, { id: 'x' }, { id: 'a', ask: ['q'], points: [] }, { id: 'b', ask: [' q  q ', 4], points: ['p'] }, { id: 'b', ask: ['dup'], points: ['dup'] }] });
  assert.deepEqual(good, [{ id: 'b', ask: ['q q'], points: ['p'] }]);
  for (const raw of [null, 'x', {}, { entries: 'x' }]) assert.deepEqual(core.parseBank(raw), []);
});

test('a question gets its own topic, in any wording, and an unrelated one gets nothing', async () => {
  const s = setup();
  await s.bank.warm();
  assert.deepEqual(s.bank.status(), { count: 26, enabled: true, ready: true });
  const notes = await s.bank.notesFor('The frame rate tanks in a busy level. What now?');
  assert.match(notes, /Frame Debugger/);
  assert.doesNotMatch(notes, /Senior Unity/);
  assert.equal(await s.bank.notesFor('What is the capital of France?'), '');
});

test('asked twice, the second answer is told to differ; a restart of the same turn is not a repeat', async () => {
  const s = setup();
  await s.bank.warm();
  const first = await s.bank.notesFor('Tell me about yourself');
  assert.doesNotMatch(first, /already answered/);
  s.now += 2_000;
  assert.equal(await s.bank.notesFor('Tell me about yourself and your work'), first, 'run again on the finished question');
  s.now += 60_000;
  const later = await s.bank.notesFor('Tell me about yourself');
  assert.match(later, /already answered/);
  assert.notEqual(later.split('\n')[0], first.split('\n')[0], 'a different way in');
  s.bank.newMeeting();
  assert.equal(await s.bank.notesFor('Tell me about yourself'), first, 'another interviewer has heard nothing yet');
});

test('a follow-up keeps the topic for a while, and only a follow-up does', async () => {
  const s = setup();
  await s.bank.warm();
  await s.bank.notesFor('How do you reduce draw calls?');
  assert.match(await s.bank.notesFor('Why that way?', { isFollowUp: true }), /follows on from this topic[\s\S]*Frame Debugger/);
  assert.equal(await s.bank.notesFor('Why that way?'), '');
  await s.bank.notesFor('How do you reduce draw calls?');
  s.now += 4 * 60_000;
  assert.equal(await s.bank.notesFor('Why that way?', { isFollowUp: true }), '');
  await s.bank.notesFor('How do you reduce draw calls?');
  await s.bank.notesFor('What salary are you after?');
  assert.equal(await s.bank.notesFor('Is that flexible?', { isFollowUp: true }), '', 'the talk moved on');
});

test('the index is cached on disk, and an edit is picked up by the next question', async () => {
  const s = setup();
  await s.bank.warm();
  const again = setup({ entries: null, dir: s.dir });
  await again.bank.warm();
  assert.equal(again.embeds, 1, 'only the warm-up');
  assert.match(await again.bank.notesFor('Give me a quick intro'), /8 years/);
  fs.writeFileSync(path.join(s.dir, 'answer-bank.json'), JSON.stringify([{ ...ENTRIES[1], points: ['Nine years of Unity now'] }, ...FILLER]));
  await again.bank.warm();
  assert.match(await again.bank.notesFor('Give me a quick intro'), /Nine years/);
});

test('a file that goes away and comes back is indexed again', async () => {
  const s = setup();
  await s.bank.warm();
  const file = path.join(s.dir, 'answer-bank.json');
  fs.renameSync(file, `${file}.away`);
  assert.deepEqual(s.bank.status(), { count: 0, enabled: true, ready: false });
  fs.renameSync(`${file}.away`, file);
  assert.equal(s.bank.status().ready, false);
  await s.bank.warm();
  assert.match(await s.bank.notesFor('The frame rate tanks in a busy level. What now?'), /Frame Debugger/);
});

test('warming up never throws, and a replaced model stops the indexing', async () => {
  const s = setup();
  s.bank.deps.enabled = () => { throw new Error('settings are not ready'); };
  await s.bank.warm();
  const swapped = setup({ embed: async () => { swapped.model = null; return new Array(TOPICS.length + 1).fill(0.1); } });
  await swapped.bank.warm();
  assert.equal(swapped.bank.status().ready, false);
  assert.equal(fs.existsSync(path.join(swapped.dir, 'answer-bank.vectors.bin')), false);
});

test('a small bank matches on words, without loading the model', async () => {
  const s = setup({ entries: ENTRIES, embed: async () => { throw new Error('must not load'); } });
  await s.bank.warm();
  assert.equal(s.bank.status().ready, true);
  assert.match(await s.bank.notesFor('How would you reduce draw calls here?'), /Frame Debugger/);
  assert.equal(await s.bank.notesFor('What is the capital of France?'), '');
});

test('it never delays or breaks an answer', async () => {
  const slow = setup({ embed: () => new Promise(() => {}) });
  const t0 = Date.now();
  assert.match(await slow.bank.notesFor('Tell me about yourself'), /Senior Unity/, 'words alone match while the model loads');
  assert.ok(Date.now() - t0 < 300);
  const broken = setup({ embed: async () => { throw new Error('no model'); } });
  await broken.bank.warm();
  assert.match(await broken.bank.notesFor('How do you reduce draw calls?'), /Share materials/);
  const starting = setup();
  starting.model = null;
  await starting.bank.warm();
  assert.match(await starting.bank.notesFor('Tell me about yourself'), /Senior Unity/, 'the pipeline has no local model yet');
  const none = setup({ entries: null });
  await none.bank.warm();
  assert.equal(await none.bank.notesFor('Tell me about yourself'), '');
  const off = setup({ enabled: false });
  assert.equal(await off.bank.notesFor('Tell me about yourself'), '');
  const invalid = setup({ entries: null });
  fs.writeFileSync(path.join(invalid.dir, 'answer-bank.json'), '{oops');
  assert.equal(await invalid.bank.notesFor('Tell me about yourself'), '');
});

test('a model on this computer gets one topic, or two that tie', async () => {
  const ranked = [1.2, 1.15, 1.0, 0.9].map((score, i) => ({ score, entry: { id: String(i) } }));
  assert.deepEqual(core.pickMatches(ranked, true).map((m) => m.entry.id), ['0', '1', '2']);
  assert.deepEqual(core.pickMatches(ranked, true, true).map((m) => m.entry.id), ['0', '1']);
  assert.deepEqual(core.pickMatches(ranked.slice(1).concat({ score: 0.1, entry: { id: 'x' } }), true, true).map((m) => m.entry.id), ['1']);
});

test('the short prompt: a fixed system part, the user\'s facts and format, and only the end of a long talk', () => {
  const a = buildLocalPrompt({ question: 'Q1?', skills: 'SKILL', notes: '- point', now: new Date(2026, 11, 25),
    speech: `${'old line\n'.repeat(400)}last line`, history: `${'old answer\n'.repeat(400)}last answer`, transcriptEvidence: 'EARLIER' });
  const b = buildLocalPrompt({ question: 'Q2?', skills: 'SKILL' });
  assert.equal(a.system, b.system, 'reused between questions');
  assert.match(a.user, /Q1\?[\s\S]*SKILL[\s\S]*Write my answer now/, 'a short format is kept better beside the closing line');
  assert.match(buildLocalPrompt({ question: 'Q?', skills: 'LONG '.repeat(600) }).system, /LONG/, 'a long one is read once');
  assert.ok(a.user.length < 5_000);
  assert.match(a.user, /25 December 2026[\s\S]*last answer[\s\S]*EARLIER[\s\S]*last line[\s\S]*- point[\s\S]*Q1\?/);
  assert.doesNotMatch(b.user, /Just said|Earlier questions|Prepared points/);
  const plain = { question: 'Q?', defaultLength: 'LENGTH' };
  assert.match(buildLocalPrompt(plain).user, /LENGTH/);
  assert.doesNotMatch(buildLocalPrompt({ ...plain, skills: 'my format' }).user, /LENGTH/);
});

test('the model is told to speak from the points, not to recite them', () => {
  const section = preparedNotesSection('Topic: x\n- a point');
  assert.match(section, /fresh wording/);
  assert.match(section, /Never read a point out as written/);
  assert.match(section, /Add no new fact, number or story about the user/);
  assert.match(section, /<candidate_points>\nTopic: x\n- a point\n<\/candidate_points>/);
});
