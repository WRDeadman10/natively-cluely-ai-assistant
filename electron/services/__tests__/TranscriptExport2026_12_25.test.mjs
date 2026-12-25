// A meeting's transcript as a file: what is in it, and how it is saved (the PDF
// export's helper, so Undetectable mode writes to Downloads without a dialog, and
// the dialog opens the way each system needs). Electron is a fake.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DIST = path.join(REPO, 'dist-electron/electron');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const { buildTranscriptFile, spokenLines, transcriptAnswers } = require(path.join(DIST, 'services/outputs/transcriptExport.js'));
const { buildNotesDocument } = require(path.join(DIST, 'services/outputs/notesDocument.js'));
const files = require(path.join(DIST, 'services/outputs/exportFiles.js'));

const T0 = 1_760_000_000_000;
const MEETING = {
    id: 'm1', title: '**Zylotech** interview', date: '2026-12-20T10:00:00.000Z', duration: '32:10',
    detailedSummary: { schemaVersion: 3, speakerLabels: { speaker_1: 'Priya Raman' } },
    transcript: [
        { speaker: 'interviewer', text: 'What is a * b, and\nwhy <T>?', timestamp: T0 },
        { speaker: 'user', text: 'नमस्ते, it depends.', timestamp: T0 + 3_725_000 },
        { speaker: 'speaker_3', text: '私はC#を使います', timestamp: T0 + 3_730_000 },
        { speaker: 'user', text: '   ', timestamp: T0 + 3_740_000 },
    ],
    usage: [
        { type: 'assist', timestamp: T0 + 5_000, question: 'What is a * b?', answer: '<think>hmm</think>\n\n- A product\n- `a * b`\n\n[[GIST]] a product' },
        { type: 'assist', timestamp: T0 - 50, question: null, answer: 'Heard early' },
        { type: 'followup_questions', timestamp: T0, question: null, answer: null, items: ['x'] },
    ],
};
const doc = (over = {}) => buildNotesDocument({ ...MEETING, ...over }, { selfName: 'Evin', locale: 'en-US', timeZone: 'UTC' });

test('Markdown: speaker, time and words; spoken marks are not formatting', () => {
    const out = buildTranscriptFile(doc(), 'md');
    assert.ok(out.startsWith('# Zylotech interview\n\nSunday, December 20, 2026, 32 min\n\n## Transcript\n\n'), out.slice(0, 120));
    assert.ok(out.includes('**Priya Raman** (0:00): What is a \\* b, and why \\<T\\>?\n\n**Evin** (1:02:05): नमस्ते, it depends.\n\n**Speaker 3** (1:02:10): 私はC#を使います\n'), out);
    assert.ok(!out.includes('Questions and answers') && out.endsWith('\n') && !out.endsWith('\n\n'));
});

test('plain text: one line each, nothing escaped', () => {
    const out = buildTranscriptFile(doc(), 'txt');
    assert.ok(out.includes('[0:00] Priya Raman: What is a * b, and why <T>?\n[1:02:05] Evin: नमस्ते, it depends.\n'), out);
    assert.ok(!/[#\\]|\*\*/.test(out.replace('C#', '')));
});

test('questions and answers only when asked for, as the meeting page shows them', () => {
    const answers = transcriptAnswers(MEETING);
    assert.deepEqual(answers, [
        { question: 'What is a * b?', answer: '- A product\n- `a * b`', offsetMs: 5000 },
        { question: '', answer: 'Heard early' },
    ]);
    const md = buildTranscriptFile(doc(), 'md', answers);
    assert.ok(md.includes('## Questions and answers\n\n**What is a \\* b?** (0:05)\n\n- A product\n- `a * b`\n\n**Answer from what was heard**\n\nHeard early\n'), md);
    assert.ok(buildTranscriptFile(doc(), 'txt', answers).includes('Q (0:05): What is a * b?\nA: - A product'));
    assert.deepEqual(transcriptAnswers({}), []);
    assert.deepEqual(transcriptAnswers({ usage: [null, 7, {}], transcript: 'x' }), []);
});

test('a suggested answer is not a speaker: only what was said is exported', () => {
  const said = [{ speaker: 'interviewer', text: 'Q' }, { speaker: 'user', text: 'A' }, { speakerId: 'speaker_2' }];
  const meeting = { id: 'm', transcript: [said[0], { speaker: 'assistant', text: 'suggested' }, { speaker: 'AI' }, said[1], { speaker: 'system' }, said[2]] };
  assert.deepEqual(spokenLines(meeting), { id: 'm', transcript: said });
  assert.deepEqual(spokenLines({}).transcript, []);
});

test('what the user typed to Natively is not in the transcript, and both parts count from the first spoken line', () => {
  const meeting = {
    ...MEETING,
    transcript: [
      { speaker: 'user', text: 'how do I hide that I never used Unity', timestamp: T0 - 60_000, origin: 'manual_chat' },
      { speaker: 'assistant', text: 'suggested', timestamp: T0 - 50_000, origin: 'assistant' },
      { speaker: 'interviewer', text: 'Hello', timestamp: T0, origin: 'stt' },
      { speaker: 'user', text: 'Hi', timestamp: T0 + 5000, origin: 'practice' },
    ],
    usage: [{ timestamp: T0 + 5000, question: 'Why?', answer: 'Because' }],
  };
  const out = buildTranscriptFile(buildNotesDocument(spokenLines(meeting)), 'txt', transcriptAnswers(meeting));
  assert.ok(!out.includes('never used Unity') && !out.includes('suggested'), out);
  assert.ok(out.includes('[0:00] Priya Raman: Hello\n[0:05] Me: Hi\n') && out.includes('Q (0:05): Why?'), out);
});

test('missing names, no times, no words, and a very long meeting', () => {
    const bare = buildNotesDocument({ id: 'x', transcript: [{ text: 'hello' }] });
    assert.ok(buildTranscriptFile(bare, 'txt').includes('[0:00] Speaker: hello'));
    assert.ok(buildTranscriptFile(buildNotesDocument({ id: 'x' }), 'md').endsWith('## Transcript\n'));
    const transcript = Array.from({ length: 20_000 }, (_, i) => ({ speaker: 'user', text: `line ${i}`, timestamp: T0 + i * 1000 }));
    assert.ok(buildTranscriptFile(doc({ transcript }), 'md').includes('line 19999'));
    assert.equal(transcriptAnswers({ transcript: Array.from({ length: 200_000 }, () => ({ timestamp: T0 })), usage: MEETING.usage }).length, 2);
});

test('file names on both systems', () => {
    const stem = `${files.notesFileStem('CON: a/b?', '2026-12-20')} transcript`;
    assert.ok(!/[<>:"/\\|?*]/.test(stem));
    assert.equal(files.defaultExportPath('win32', 'C:\\Users\\A B\\Downloads', stem, 'md'), `C:\\Users\\A B\\Downloads\\${stem}.md`);
    assert.equal(files.defaultExportPath('darwin', '/Users/a b/Downloads', stem, 'txt'), `/Users/a b/Downloads/${stem}.txt`);
    assert.equal(files.withExportExtension('darwin', '/x/notes', 'md'), '/x/notes.md');
    assert.equal(files.withExportExtension('win32', 'C:\\x\\notes.TXT', 'txt'), 'C:\\x\\notes.TXT');
    assert.equal(files.exportDialogTitle('pdf'), 'Export notes as PDF');
});

// ── The handler, with a fake Electron and a fake database driver ───────────

describe('saving', () => {
    const originalLoad = Module._load;
    const SENDER = { id: 1 };
    const window = { isDestroyed: () => false, webContents: SENDER };
    const s = { undetectable: false, dialogs: [], pick: null, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'transcript export é ')) };
    const handlers = new Map();
    const oldUserData = process.env.NATIVELY_TEST_USERDATA;

    /** Just enough of better-sqlite3 to hand back one saved meeting, and one without a transcript. */
    class FakeDatabase {
        pragma() { return []; }
        exec() { return this; }
        loadExtension() {}
        function() {}
        close() {}
        transaction(fn) { return fn; }
        prepare(sql) {
            return {
                run: () => ({ changes: 0 }),
                get: (id) => (/SELECT \* FROM meetings WHERE id/.test(sql) && ['m1', 'silent', 'noqa'].includes(id)
                    ? { id, title: 'Zylotech: C# / Unity?', created_at: MEETING.date, duration_ms: 1_930_000, summary_json: '{}' } : undefined),
                all: (id) => (/FROM transcripts WHERE meeting_id/.test(sql) && id !== 'silent'
                    ? MEETING.transcript.map((r) => ({ speaker: r.speaker, content: r.text, timestamp_ms: r.timestamp }))
                    : /FROM ai_interactions WHERE meeting_id/.test(sql) && id === 'm1'
                        ? [{ type: 'assist', timestamp: T0 + 5000, user_query: 'Why Photon?', ai_response: '- Less code' }] : []),
            };
        }
    }

    before(() => {
        process.env.NATIVELY_TEST_USERDATA = s.dir;
        const electron = {
            app: { getPath: () => s.dir, isPackaged: false, isReady: () => true, getVersion: () => '0.0.0', getLocale: () => 'en-US', on() {}, once() {}, whenReady: () => Promise.resolve(), focus() {} },
            BrowserWindow: { getAllWindows: () => [], fromWebContents: () => window },
            safeStorage: { isEncryptionAvailable: () => false },
            dialog: { showSaveDialog: async (...args) => { s.dialogs.push(args.at(-1)); return s.pick ? { canceled: false, filePath: s.pick } : { canceled: true, filePath: '' }; } },
            shell: {}, clipboard: {}, ipcMain: { handle() {}, on() {} },
        };
        Module._load = function (request, ...rest) {
            if (request === 'electron') return electron;
            if (request === 'better-sqlite3') return FakeDatabase;
            return originalLoad.call(this, request, ...rest);
        };
        require(path.join(DIST, 'services/outputs/outputsIpc.js')).registerOutputsIpc(
            { getUndetectable: () => s.undetectable, getWindowHelper: () => ({ getLauncherWindow: () => window }), processingHelper: { getLLMHelper: () => null } },
            (channel, fn) => handlers.set(channel, fn),
            { connectorsAllowed: () => false }, // no Pro: saving a file never needed it
        );
    });
    after(() => {
        Module._load = originalLoad;
        if (oldUserData === undefined) delete process.env.NATIVELY_TEST_USERDATA; else process.env.NATIVELY_TEST_USERDATA = oldUserData;
    });
    const save = (id, opts, sender = SENDER) => handlers.get('outputs:export-transcript')({ sender }, id, opts);

    test('refuses another window, bad arguments and an empty meeting, without a dialog', async () => {
        assert.equal((await save('m1', { format: 'md' }, {})).kind, 'forbidden');
        for (const opts of [undefined, {}, { format: 'exe' }, { format: ['md'] }]) assert.equal((await save('m1', opts)).kind, 'invalid_input');
        for (const id of [undefined, 7, '', 'x'.repeat(201), 'gone']) assert.equal((await save(id, { format: 'md' })).kind, 'not_found');
        const silent = await save('silent', { format: 'md' });
        assert.equal(silent.message, 'This meeting has no transcript to save.');
        assert.equal(s.dialogs.length, 0);
    });

    test('the dialog: its name, its type, Cancel, and the file that is written', async () => {
        assert.deepEqual(await save('m1', { format: 'md' }), { ok: false, canceled: true });
        const [options] = s.dialogs;
        assert.equal(options.title, 'Save the transcript');
        assert.equal(path.basename(options.defaultPath), 'Zylotech C# Unity 2026-12-20 transcript.md');
        assert.deepEqual(options.filters, [{ name: 'Markdown', extensions: ['md'] }]);

        s.pick = path.join(s.dir, 'my file');
        const res = await save('m1', { format: 'txt', includeAnswers: true });
        assert.deepEqual(res, { ok: true, fileName: 'my file.txt' });
        const out = fs.readFileSync(`${s.pick}.txt`, 'utf8');
        assert.ok(out.includes('Speaker 1: What is a * b') && out.includes('Q (0:05): Why Photon?\nA: - Less code'), out);

        await save('m1', { format: 'md', includeAnswers: 'yes' });
        assert.ok(!fs.readFileSync(`${s.pick}.md`, 'utf8').includes('Photon'), 'only a plain true includes the answers');
        assert.match((await save('noqa', { format: 'md', includeAnswers: true })).message, /^Saved as my file\.md\. This meeting has no questions and answers/);

        s.pick = path.join(s.dir, 'no such folder', 'x.md');
        const failed = await save('m1', { format: 'md' });
        assert.equal(failed.ok, false);
        assert.match(failed.message, /could not be saved/);
        s.pick = null;
    });

    test('Undetectable: no dialog, saved to Downloads, and nothing there is replaced', async () => {
        s.undetectable = true;
        const before = s.dialogs.length;
        const first = await save('m1', { format: 'md' });
        const second = await save('m1', { format: 'md' });
        assert.ok(first.ok && second.ok && first.fileName !== second.fileName);
        assert.match(first.message, /^Saved to Downloads as /);
        assert.ok(fs.existsSync(path.join(s.dir, first.fileName)) && fs.existsSync(path.join(s.dir, second.fileName)));
        assert.equal(s.dialogs.length, before);
    });
});

test('wiring: the shared save helper, a disabled row without a transcript, and no Pro check in the way', () => {
    const ipc = read('electron/services/outputs/outputsIpc.ts');
    const body = ipc.slice(ipc.indexOf("safeHandle('outputs:export-transcript'"), ipc.indexOf("startShareLinks();", ipc.indexOf("safeHandle('outputs:export-transcript'")));
    assert.match(body, /guard\(FORBIDDEN/);
    assert.match(body, /await saveExport\(appState, event, doc, format, buildTranscriptFile\(doc, format, answers\)\)/);
    assert.doesNotMatch(body, /fetch|post|shareLinks|clipboard/i);
    const menu = read('src/components/meeting/ShareMenu.tsx');
    assert.match(menu, /key: 'transcript'[\s\S]{0,220}hasTranscript \? \{\} : \{ unavailable:/);
    assert.match(menu, /aria-disabled=\{item\.unavailable \? true : undefined\}/);
    assert.match(read('electron/preload.ts'), /ipcRenderer\.invoke\('outputs:export-transcript', meetingId, opts\)/);
});
