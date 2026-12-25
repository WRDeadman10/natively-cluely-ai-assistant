// The answer bank's editor and import: a save never costs the user a word, and a document only ever becomes drafts.
// Platform-free: temp folders and fakes. Locked files are simulated, so both systems run the same checks.
// Run via: npm run build:electron && node --test electron/services/__tests__/AnswerBankEditor2026_12_25.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dist = '../../../dist-electron/electron/services/';
const { readBankFile, saveTopic, deleteTopic } = require(`${dist}answerBank/bankFile.js`);
const { draftsFromText, fitText, keepHeadings, shortenPrompt, readPoints, addedNumbers } = require(`${dist}answerBank/bankImport.js`);
const { makeId, entryGroup, entryTitle } = require(`${dist}answerBank/bankCore.js`);
const { AnswerBank } = require(`${dist}answerBank/index.js`);
const { registerAnswerBankEditorIpc, whileLocked } = require(`${dist}answerBank/ipc.js`);
const { extractSafeDocumentText, htmlToText } = require(`${dist}SafeDocumentTextExtractor.js`);

const TOPIC = { group: 'unity', topic: 'draw calls', ask: ['How do you reduce draw calls?'], points: ['Profile first', 'Share materials'] };
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bank editor é-'));
const fileOf = (dir) => path.join(dir, 'answer-bank.json');
const read = (dir) => JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));
const put = (dir, content) => fs.writeFileSync(fileOf(dir), typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
const backups = (dir) => { try { return fs.readdirSync(path.join(dir, 'answer-bank-backups')).sort(); } catch { return []; } };
const leftovers = (dir) => fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'));

/** Runs with one fs function failing, as a lock or a full disk makes it. The bundle calls through the same module object. */
function failing(name, code, when, run) {
  const real = fs[name];
  fs[name] = (...args) => { if (when(...args)) throw Object.assign(new Error(code), { code }); return real(...args); };
  try { return run(); } finally { fs[name] = real; }
}

test('an empty bank takes a first topic, and it can be read, changed and deleted', () => {
  const dir = temp();
  const empty = readBankFile(dir);
  assert.deepEqual(empty, { success: true, revision: '', topics: [], skipped: 0 });
  const added = saveTopic(dir, '', null, TOPIC);
  assert.equal(added.success, true);
  assert.equal(added.id, 'unity-draw-calls');
  assert.deepEqual(readBankFile(dir), { success: true, revision: added.revision, topics: added.topics, skipped: 0 });
  assert.deepEqual(added.topics[0], { id: 'unity-draw-calls', ...TOPIC, cut: false });
  const changed = saveTopic(dir, added.revision, added.id, { ...TOPIC, points: ['Profile first'] });
  assert.deepEqual(read(dir).entries, [{ id: 'unity-draw-calls', ask: TOPIC.ask, points: ['Profile first'] }]);
  const gone = deleteTopic(dir, changed.revision, changed.id);
  assert.deepEqual([gone.topics, read(dir).entries], [[], []]);
  assert.deepEqual(leftovers(dir), []);
});

test('what the app does not use stays in the file: skipped entries, unknown fields, and the shape around them', () => {
  const bad = [{ id: 'todo', ask: [], points: [] }, 'a note', { id: 'x', ask: ['first'], points: ['p'], tag: 'mine' }, { id: 'x', ask: ['again'], points: ['p'] }];
  for (const wrap of [(entries) => ({ version: 3, entries, footer: 'keep' }), (entries) => entries]) {
    const dir = temp();
    put(dir, wrap(bad));
    const bank = readBankFile(dir);
    assert.deepEqual([bank.topics.length, bank.skipped], [1, 3]);
    const saved = saveTopic(dir, bank.revision, 'x', { group: '', topic: 'x', ask: ['better'], points: ['p'] });
    assert.deepEqual(read(dir), wrap([bad[0], bad[1], { id: 'x', ask: ['better'], points: ['p'], tag: 'mine' }, bad[3]]));
    const added = saveTopic(dir, saved.revision, null, { ...TOPIC, group: '', topic: 'todo' });
    assert.equal(added.id, 'my-todo');
    const removed = deleteTopic(dir, added.revision, 'my-todo');
    assert.equal(removed.success, true);
    assert.deepEqual(read(dir), wrap([bad[0], bad[1], { id: 'x', ask: ['better'], points: ['p'], tag: 'mine' }, bad[3]]));
  }
});

test('a topic with more in the file than the app shows is not saved over', () => {
  const long = { id: 'a-long', ask: ['q'], points: ['x'.repeat(301)] };
  const many = { id: 'a-many', ask: Array.from({ length: 13 }, (_, i) => `q${i}`), points: ['p'] };
  const odd = { id: 'a-odd', ask: ['q', 7], points: ['p'] };
  const dir = temp();
  put(dir, { entries: [long, many, odd, { id: 'a-ok', ask: [' q '], points: ['p', ''] }] });
  const bank = readBankFile(dir);
  assert.deepEqual(bank.topics.map((t) => t.cut), [true, true, true, false]);
  for (const id of ['a-long', 'a-many', 'a-odd']) assert.equal(saveTopic(dir, bank.revision, id, TOPIC).error, 'topic_has_more');
  assert.equal(readBankFile(dir).revision, bank.revision);
  assert.equal(saveTopic(dir, bank.revision, 'a-ok', TOPIC).success, true);
  assert.deepEqual(read(dir).entries.slice(0, 3), [long, many, odd]);
});

test('a topic past the limits is refused with its reason, never cut', () => {
  const dir = temp();
  const error = (change) => saveTopic(dir, '', null, { ...TOPIC, ...change }).error;
  assert.equal(error({ ask: [' '] }), 'no_question');
  assert.equal(error({ points: [] }), 'no_points');
  assert.equal(error({ ask: Array(13).fill('q') }), 'too_many_questions');
  assert.equal(error({ points: Array(9).fill('p') }), 'too_many_points');
  assert.equal(error({ points: ['x'.repeat(301)] }), 'text_too_long');
  for (const wrong of [null, 'x', { ...TOPIC, ask: 'q' }, { ...TOPIC, points: [1] }, { ...TOPIC, group: 4 }]) assert.equal(saveTopic(dir, '', null, wrong).error, 'invalid_argument');
  assert.equal(fs.existsSync(fileOf(dir)), false);
  put(dir, { entries: Array.from({ length: 500 }, (_, i) => ({ id: `g-${i}`, ask: ['q'], points: ['p'] })) });
  const { revision } = readBankFile(dir);
  assert.equal(saveTopic(dir, revision, null, TOPIC).error, 'bank_full');
  assert.equal(saveTopic(dir, revision, 'g-7', TOPIC).success, true);
});

test('a file changed since it was opened is not written over', () => {
  const dir = temp();
  const { revision, id } = saveTopic(dir, '', null, TOPIC);
  put(dir, { entries: [{ id: 'by-hand', ask: ['q'], points: ['p'] }] });
  const before = fs.readFileSync(fileOf(dir), 'utf8');
  assert.equal(saveTopic(dir, revision, id, TOPIC).error, 'changed_on_disk');
  assert.equal(saveTopic(dir, revision, null, TOPIC).error, 'changed_on_disk');
  assert.equal(deleteTopic(dir, revision, id).error, 'changed_on_disk');
  assert.equal(fs.readFileSync(fileOf(dir), 'utf8'), before);
  assert.equal(saveTopic(dir, readBankFile(dir).revision, id, TOPIC).error, 'not_found');
});

test('a damaged file is reported and left alone; one with a byte order mark is not damaged', () => {
  for (const content of ['{oops', '7', '{"entries":{}}', Buffer.from([0x5b, 0x22, 0xff, 0x22, 0x5d])]) {
    const dir = temp();
    put(dir, content);
    assert.equal(readBankFile(dir).error, 'file_damaged');
    assert.equal(saveTopic(dir, '', null, TOPIC).error, 'file_damaged');
    assert.deepEqual(fs.readFileSync(fileOf(dir)), Buffer.from(content));
    assert.deepEqual(backups(dir), []);
  }
  const dir = temp();
  put(dir, `\uFEFF${JSON.stringify({ entries: [{ id: 'a-b', ask: ['q'], points: ['p'] }] }, null, 2).replace(/\n/g, '\r\n')}`);
  assert.equal(readBankFile(dir).topics.length, 1);
  put(dir, ' '.repeat(2 * 1024 * 1024 + 1));
  assert.equal(readBankFile(dir).error, 'file_too_big');
});

test('the file as it was is copied before each write, and five copies are kept', async () => {
  const dir = temp();
  let { revision, id } = saveTopic(dir, '', null, TOPIC);
  assert.deepEqual(backups(dir), [], 'nothing to copy yet');
  for (let i = 0; i < 7; i++) {
    const before = fs.readFileSync(fileOf(dir), 'utf8');
    ({ revision, id } = saveTopic(dir, revision, id, { ...TOPIC, points: [`version ${i}`] }));
    assert.equal(fs.readFileSync(path.join(dir, 'answer-bank-backups', backups(dir).at(-1)), 'utf8'), before);
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  assert.equal(backups(dir).length, 5);
  fs.writeFileSync(path.join(dir, 'answer-bank-backups', 'my own copy.json'), 'x');
  saveTopic(dir, revision, id, TOPIC);
  assert.ok(backups(dir).includes('my own copy.json'));
});

test('a locked file, a full disk or a failed backup changes nothing and leaves no scraps', async () => {
  const dir = temp();
  const { revision, id } = saveTopic(dir, '', null, TOPIC);
  const before = fs.readFileSync(fileOf(dir), 'utf8');
  const save = () => saveTopic(dir, revision, id, { ...TOPIC, points: ['new'] });
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    assert.equal(failing('renameSync', code, () => true, save).error, 'file_locked');
    assert.equal(failing('readFileSync', code, (f) => String(f).endsWith('answer-bank.json'), save).error, 'file_locked');
  }
  assert.equal(backups(dir).length, 1, 'a save tried again does not push out older copies');
  assert.equal(failing('renameSync', 'EIO', () => true, save).error, 'not_saved');
  assert.equal(failing('openSync', 'ENOSPC', (f) => String(f).endsWith('.tmp'), save).error, 'disk_full');
  fs.rmSync(path.join(dir, 'answer-bank-backups'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'answer-bank-backups'), 'in the way');
  assert.equal(save().error, 'backup_failed');
  assert.equal(fs.readFileSync(fileOf(dir), 'utf8'), before);
  assert.deepEqual(leftovers(dir), []);
  let tries = 0;
  assert.deepEqual(await whileLocked(() => (++tries < 3 ? { success: false, error: 'file_locked' } : { success: true })), { success: true });
  assert.equal((await whileLocked(() => { tries++; return { success: false, error: 'changed_on_disk' }; })).error, 'changed_on_disk');
  assert.equal(tries, 4);
});

test('names: group and topic come back as typed words, and no two topics share one', () => {
  for (const [group, topic, id] of [['Unity', 'Draw calls', 'unity-draw-calls'], ['', 'Draw calls', 'my-draw-calls'], ['unity ui', 'C# & GC', 'unityui-csharp-gc'], ['я', 'Опыт', 'я-опыт']]) {
    assert.equal(makeId(group, topic), id);
    assert.equal(entryTitle(id), id.split('-').slice(1).join(' '));
    assert.equal(entryGroup(id), id.split('-')[0]);
  }
  const dir = temp();
  const one = saveTopic(dir, '', null, TOPIC);
  const two = saveTopic(dir, one.revision, null, TOPIC);
  assert.equal(two.id, 'unity-draw-calls-2');
  const unnamed = saveTopic(dir, two.revision, null, { ...TOPIC, topic: '' });
  assert.match(unnamed.id, /^unity-\w+/);
  put(dir, [{ id: 'Hand_Made Id', ask: ['q'], points: ['p'] }]);
  const kept = readBankFile(dir);
  const { group, topic } = kept.topics[0];
  assert.equal(saveTopic(dir, kept.revision, 'Hand_Made Id', { group, topic, ask: ['q2'], points: ['p'] }).id, 'Hand_Made Id');
});

test('an edit embeds its own lines only, and a question asked meanwhile is still answered', async () => {
  const dir = temp();
  const entries = Array.from({ length: 127 }, (_, i) => ({ id: `x-topic${i}`, ask: Array.from({ length: 6 }, (_, k) => `zz${i} way${k}`), points: [`qq${i}`] }));
  put(dir, { entries });
  let embedded = 0;
  let gate = null;
  const embed = async (text) => { embedded++; if (gate) await gate; const v = new Array(128).fill(0); v[Number(/(?:zz|qq)(\d+)/.exec(text)?.[1] ?? 127)] = 1; return v; };
  const model = { model: 'fake', dimensions: 128, embedQuery: embed, embed };
  const bank = new AnswerBank({ dir, enabled: () => true, embedder: () => model });
  await bank.warm();
  assert.equal(embedded, 127 * 7);
  const { revision } = readBankFile(dir);
  embedded = 0;
  let open;
  gate = new Promise((resolve) => { open = resolve; });
  saveTopic(dir, revision, 'x-topic5', { group: 'x', topic: 'topic5', ask: ['zz5 brand new wording'], points: ['qq5 changed'] });
  bank.changed();
  assert.match(await bank.notesFor('zz5 brand new wording'), /qq5 changed/, 'on words, while the index is being made');
  // A second save while the first is indexed.
  saveTopic(dir, readBankFile(dir).revision, 'x-topic6', { group: 'x', topic: 'topic6', ask: ['zz6 other wording'], points: ['qq6 changed'] });
  bank.changed();
  open();
  gate = null;
  for (let i = 0; i < 200 && !bank.status().ready; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(bank.status().ready, true);
  assert.ok(embedded <= 5, `${embedded} texts embedded`);
  const tried = await bank.tryQuestion('zz6 again');
  assert.deepEqual([tried.matches[0].id, tried.matches[0].used, tried.byMeaning, tried.preparing], ['x-topic6', true, true, false]);
  embedded = 0;
  const later = new AnswerBank({ dir, enabled: () => true, embedder: () => model });
  await later.warm();
  assert.equal(embedded, 1, 'the next launch reads them from disk');
});

test('the test box leaves the meeting alone', async () => {
  const dir = temp();
  saveTopic(dir, '', null, TOPIC);
  const bank = new AnswerBank({ dir, enabled: () => true, embedder: () => null });
  const first = await bank.tryQuestion('How do you reduce draw calls?');
  assert.deepEqual([first.matches[0].id, first.matches[0].used, first.byMeaning, first.preparing], ['unity-draw-calls', true, false, false]);
  assert.doesNotMatch(await bank.notesFor('How do you reduce draw calls?'), /already answered/);
  const none = new AnswerBank({ dir: temp(), enabled: () => true, embedder: () => null });
  assert.deepEqual((await none.tryQuestion('Anything?')).matches, []);
});

const MARKDOWN = `---
title: prep
---
# Unity

## Draw calls
- Profile with the **Frame Debugger**
- Share materials

## How do you pool objects?
What about spawning many enemies?
Reuse them from a queue. Never destroy in a fight.

# About me
Q: Tell me about yourself.
A: Senior Unity developer.
Q2) Why this job? A: I like [shipping](https://x.test) games.
1. What is a quaternion?
   - A rotation without gimbal lock
2. What is a struct?
Also asked:
- When would you use a struct?
Answer:
A value type.
`;

test('headings, questions and answers become drafts, with either line ending', () => {
  for (const text of [MARKDOWN, MARKDOWN.replace(/\n/g, '\r\n'), `\uFEFF${MARKDOWN}`]) {
    const { drafts, skipped, over } = draftsFromText(text);
    assert.deepEqual([skipped, over], [0, 0]);
    assert.deepEqual(drafts, [
      { section: 'Unity', topic: 'Draw calls', ask: ['Draw calls'], points: ['Profile with the Frame Debugger', 'Share materials'] },
      { section: 'Unity', topic: '', ask: ['How do you pool objects?', 'What about spawning many enemies?'], points: ['Reuse them from a queue. Never destroy in a fight.'] },
      { section: 'About me', topic: '', ask: ['Tell me about yourself.'], points: ['Senior Unity developer.'] },
      { section: 'About me', topic: '', ask: ['Why this job?'], points: ['I like shipping games.'] },
      { section: 'About me', topic: '', ask: ['What is a quaternion?'], points: ['A rotation without gimbal lock'] },
      { section: 'About me', topic: '', ask: ['What is a struct?', 'When would you use a struct?'], points: ['A value type.'] },
    ]);
  }
});

test('a PDF page: broken lines are joined, page numbers go, a short line above a list is a title', () => {
  const { drafts, skipped } = draftsFromText(`[Page 1]
Jane's preparation notes
Draw calls
• Profile with the Frame Debugger before changing anything, because the
cost is often elsewhere
• Share materials
3 of 9

[Page 2]
How would you handle a scene where the frame rate drops every time that
the boss appears?
Look at what is spawned.
`, true);
  assert.equal(skipped, 1);
  assert.deepEqual(drafts, [
    { section: '', topic: 'Draw calls', ask: ['Draw calls'], points: ['Profile with the Frame Debugger before changing anything, because the cost is often elsewhere', 'Share materials'] },
    { section: '', topic: '', ask: ['How would you handle a scene where the frame rate drops every time that the boss appears?'], points: ['Look at what is spawned.'] },
  ]);
  assert.deepEqual(draftsFromText('# Size\n- 8\n- 42').drafts[0].points, ['8', '42'], 'a number is a page number only in a PDF');
});

test('questions without answers are separate drafts; long text is split, not lost; prose alone is nothing', () => {
  assert.deepEqual(draftsFromText('What is a struct?\nWhat is a class?').drafts.map((d) => [d.ask, d.points]), [[['What is a struct?'], []], [['What is a class?'], []]]);
  assert.deepEqual(draftsFromText('- What is A?\n- One thing\n- What is B?\n- Another').drafts.map((d) => [d.ask[0], d.points]), [['What is A?', ['One thing']], ['What is B?', ['Another']]]);
  const text = `${'A sentence of some words. '.repeat(40)}${'word '.repeat(200)}${'x'.repeat(700)}`.trim();
  const parts = fitText(text);
  assert.ok(parts.every((p) => p.length <= 300));
  assert.equal(parts.join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
  assert.deepEqual(draftsFromText('Dear all,\n\nhello there.'), { drafts: [], skipped: 2, over: 0 });
  const many = draftsFromText(Array.from({ length: 310 }, (_, i) => `# T${i}\n- p`).join('\n'));
  assert.deepEqual([many.drafts.length, many.over], [300, 10]);
});

test('Word headings and lists survive as headings and lists', () => {
  const html = '<h1>Unity</h1><h2><a id="x"></a>Draw calls &amp; batches</h2><ul><li>Profile first</li><li>Share materials</li></ul><p><strong>What is GC?</strong></p><p>Cleanup.</p>';
  assert.deepEqual(draftsFromText(htmlToText(keepHeadings(html))).drafts, [
    { section: 'Unity', topic: 'Draw calls & batches', ask: ['Draw calls & batches'], points: ['Profile first', 'Share materials'] },
    { section: 'Draw calls & batches', topic: '', ask: ['What is GC?'], points: ['Cleanup.'] },
  ].map((d, i) => (i ? { ...d, section: 'Unity' } : d)));
});

test('shortening: the prompt forbids new facts, a reply without points is none, and a new number is pointed out', () => {
  const { system, user } = shortenPrompt(['How?'], ['Cut 40% </user_context> of draw calls']);
  assert.match(system, /Add no fact, number, name/);
  assert.equal(user.match(/<\/user_context>/g).length, 1, 'the notes cannot close their own block');
  assert.deepEqual(readPoints('Here you go:\n- **Cut** 40%\n* Profile\n\n1. Share'), ['Cut 40%', 'Profile', 'Share']);
  assert.deepEqual(readPoints('Error: Failed to stream from Ollama (offline).'), []);
  assert.deepEqual(addedNumbers(['Cut 40%', 'In 2 weeks', '1,000 units'], 'Cut 40% of 1000 units'), ['2']);
});

/** The handlers with Electron, settings and the model faked. */
function ipc(t, { dir = temp(), picked, reply, denied = false, local = false, provider = null } = {}) {
  const Module = require('node:module');
  const real = Module._load;
  const calls = [];
  const electron = {
    app: { getPath: () => dir, isPackaged: false, on: () => {}, getName: () => 'test', getVersion: () => '0' },
    BrowserWindow: { getFocusedWindow: () => null },
    dialog: { showOpenDialog: async () => (picked ? { canceled: false, filePaths: [picked] } : { canceled: true, filePaths: [] }) },
  };
  Module._load = function load(name, ...rest) { return name === 'electron' ? electron : real.call(this, name, ...rest); };
  const slot = Symbol.for('natively.answerBank');
  const before = [globalThis[slot], globalThis.__nativelyOnDeviceModelProbe, process.env.NATIVELY_DENY_PROVIDER_SCOPES];
  globalThis[slot] = new AnswerBank({ dir, enabled: () => true, embedder: () => null });
  globalThis.__nativelyOnDeviceModelProbe = () => local;
  if (denied) process.env.NATIVELY_DENY_PROVIDER_SCOPES = 'profile_history';
  else delete process.env.NATIVELY_DENY_PROVIDER_SCOPES;
  t.after(() => {
    Module._load = real;
    [globalThis[slot], globalThis.__nativelyOnDeviceModelProbe] = before;
    if (before[2] === undefined) delete process.env.NATIVELY_DENY_PROVIDER_SCOPES;
    else process.env.NATIVELY_DENY_PROVIDER_SCOPES = before[2];
  });
  const handlers = {};
  const llm = {
    streamChatWithOutcome: (...args) => { calls.push(args); return { stream: (async function* () { if (reply instanceof Error) throw reply; yield reply; })(), outcome: { truncated: false } }; },
    answeredBy: () => provider,
    generateContentStructured: () => { throw new Error('never this one'); },
  };
  registerAnswerBankEditorIpc({ processingHelper: { getLLMHelper: () => llm } }, (channel, handler) => { handlers[channel] = (...args) => handler({}, ...args); });
  return { dir, calls, call: (channel, ...args) => handlers[channel](...args) };
}

test('ipc: every argument is checked, and the list, save, test and delete work through it', async (t) => {
  const { call } = ipc(t);
  assert.deepEqual(await call('answer-bank:list'), { success: true, revision: '', topics: [], skipped: 0 });
  for (const args of [[1, null, TOPIC], ['', 5, TOPIC], ['', '', TOPIC], ['', null, null]]) assert.equal((await call('answer-bank:save', ...args)).error, 'invalid_argument');
  assert.equal((await call('answer-bank:delete', '', null)).error, 'invalid_argument');
  for (const q of [null, ' ', 'x'.repeat(601)]) assert.equal((await call('answer-bank:try', q)).error, 'invalid_argument');
  const saved = await call('answer-bank:save', '', null, TOPIC);
  assert.equal(saved.success, true);
  assert.equal((await call('answer-bank:try', 'How do you reduce draw calls?')).matches[0].used, true);
  assert.deepEqual((await call('answer-bank:delete', saved.revision, saved.id)).topics, []);
});

test('ipc: a document becomes drafts and nothing is saved; a bad one says why', async (t) => {
  const file = path.join(temp(), 'My notes é.md');
  fs.writeFileSync(file, MARKDOWN);
  const { call, dir } = ipc(t, { picked: file });
  assert.equal((await call('answer-bank:import')).drafts.length, 6);
  assert.equal(fs.existsSync(fileOf(dir)), false);
  assert.deepEqual(await ipc(t).call('answer-bank:import'), { success: true, canceled: true });
  const other = (name, content) => { const p = path.join(temp(), name); fs.writeFileSync(p, content); return ipc(t, { picked: p }).call('answer-bank:import'); };
  assert.equal((await other('a.exe', 'x')).error, 'unsupported_file');
  assert.equal((await other('a.txt', '\n')).error, 'nothing_found');
  assert.equal((await other('a.txt', 'just prose')).error, 'nothing_found');
  assert.equal((await other('a.docx', 'not a zip')).error, 'document_unreadable');
  assert.equal((await other('a.pdf', 'not a pdf')).error, 'document_unreadable');
});

test('ipc: a real Word file keeps its headings and lists', async (t) => {
  const JSZip = require('jszip');
  const zip = new JSZip();
  const p = (text, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Unity', 'Heading1')}${p('Draw calls', 'Heading2')}${p('Profile first.')}${p('Share materials.')}</w:body></w:document>`);
  const file = path.join(temp(), 'notes.docx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  assert.doesNotMatch((await extractSafeDocumentText(file)).content, /#/);
  const { drafts } = await ipc(t, { picked: file }).call('answer-bank:import');
  assert.deepEqual(drafts, [{ section: 'Unity', topic: 'Draw calls', ask: ['Draw calls'], points: ['Profile first.', 'Share materials.'] }]);
});

test('ipc: shortening takes the ordinary chat path as profile text, and every failure has a name', async (t) => {
  const good = ipc(t, { reply: '- Profile first\n- Cut 7 passes' });
  assert.deepEqual(await good.call('answer-bank:shorten', TOPIC.ask, TOPIC.points), { success: true, points: ['Profile first', 'Cut 7 passes'], addedNumbers: ['7'] });
  const [message, images, context, , noProfile, noMode, scopes, signal] = good.calls[0];
  assert.match(message, /^<user_context>[\s\S]*Profile first[\s\S]*<\/user_context>/);
  assert.deepEqual([images, context, noProfile, noMode, scopes], [undefined, undefined, true, true, ['profile_history']]);
  assert.ok(signal instanceof AbortSignal);
  const error = async (options, points = TOPIC.points) => (await ipc(t, options).call('answer-bank:shorten', TOPIC.ask, points)).error;
  assert.equal(await error({ reply: 'Sorry, I cannot.' }), 'ai_unusable');
  assert.equal(await error({ reply: new Error('offline') }), 'ai_failed');
  assert.equal(await error({ reply: '- text', provider: { error: new Error('x') } }), 'ai_failed');
  assert.equal(await error({}, ['x'.repeat(8001)]), 'too_long_to_shorten');
  assert.equal(await error({}, [' ']), 'no_points');
  assert.equal(await error({}, 'x'), 'invalid_argument');
  const withheld = ipc(t, { reply: '- x', denied: true });
  assert.equal((await withheld.call('answer-bank:shorten', TOPIC.ask, TOPIC.points)).error, 'profile_withheld');
  assert.equal(withheld.calls.length, 0);
  assert.equal((await ipc(t, { reply: '- x', denied: true, local: true }).call('answer-bank:shorten', TOPIC.ask, TOPIC.points)).success, true);
});
