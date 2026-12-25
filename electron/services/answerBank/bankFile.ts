/**
 * The answer bank's file, for the editor in Settings: read it whole, change one
 * topic, write it back. Everything the app does not use (entries the matcher
 * skips, fields it does not know) is the user's and stays as it was.
 *
 * Every write first copies the file to answer-bank-backups/ (the last five are
 * kept), and is refused when the file is no longer the one the editor read.
 * No Electron and no platform branches; a locked file is reported, not worked around.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { contentWords, entryGroup, entryTitle, makeId, MAX_ASK, MAX_ENTRIES, MAX_POINTS, MAX_TEXT, readItems, type BankItem } from './bankCore';
import { BANK_FILE, MAX_BANK_BYTES } from './index';

export const BACKUP_DIR = 'answer-bank-backups';
const BACKUP_NAME = /^answer-bank-[\dTZ-]+\.json$/;
const KEEP_BACKUPS = 5;
const MAX_NAME = 80;

export interface TopicInput {
    group: string;
    topic: string;
    ask: string[];
    points: string[];
}

export interface TopicView extends TopicInput {
    id: string;
    /** The file holds more in this topic than the app reads; it is edited there, not here. */
    cut: boolean;
}

export interface BankView {
    success: true;
    /** Names this exact content. '' while there is no file. */
    revision: string;
    topics: TopicView[];
    /** Entries in the file the app cannot use. They stay in it. */
    skipped: number;
}

export interface BankFailure {
    success: false;
    error: 'file_locked' | 'file_damaged' | 'file_too_big' | 'changed_on_disk' | 'not_found' | 'bank_full' | 'topic_has_more'
        | 'no_question' | 'no_points' | 'too_many_questions' | 'too_many_points' | 'text_too_long' | 'invalid_argument'
        | 'backup_failed' | 'disk_full' | 'not_saved';
}

const failure = (error: BankFailure['error']): BankFailure => ({ success: false, error });

function codeOf(error: unknown, otherwise: BankFailure['error']): BankFailure['error'] {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') return 'file_locked';
    return code === 'ENOSPC' ? 'disk_full' : otherwise;
}

interface OpenBank {
    bytes: Buffer | null;
    revision: string;
    /** The parsed file, and the list inside it that holds the entries. */
    doc: unknown;
    list: unknown[];
    items: BankItem[];
}

function open(dir: string): OpenBank | BankFailure {
    let bytes: Buffer | null = null;
    try {
        bytes = fs.readFileSync(path.join(dir, BANK_FILE));
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return failure(codeOf(error, 'file_damaged'));
    }
    if (bytes && bytes.length > MAX_BANK_BYTES) return failure('file_too_big');
    let doc: unknown = { entries: [] };
    try {
        // Fatal: bytes that are not UTF-8 would come back as question marks and be saved that way.
        const text = bytes ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : '';
        if (text.trim()) doc = JSON.parse(text);
    } catch {
        return failure('file_damaged');
    }
    if (doc && typeof doc === 'object' && !Array.isArray(doc) && (doc as { entries?: unknown }).entries === undefined) doc = { ...doc, entries: [] };
    const list = Array.isArray(doc) ? doc : (doc as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(list)) return failure('file_damaged');
    return { bytes, revision: bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : '', doc, list, items: readItems(doc) };
}

function view(bank: OpenBank): BankView {
    return {
        success: true,
        revision: bank.revision,
        topics: bank.items.map(({ entry, cut }) => ({ ...entry, group: entryGroup(entry.id), topic: entryTitle(entry.id), cut })),
        skipped: bank.list.length - bank.items.length,
    };
}

export function readBankFile(dir: string): BankView | BankFailure {
    const bank = open(dir);
    return 'success' in bank ? bank : view(bank);
}

function lines(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length > 1000 || value.some((v) => typeof v !== 'string')) return null;
    return (value as string[]).map((v) => v.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** The topic as it would be saved, or why it cannot be. Nothing is cut to fit. */
export function checkTopic(input: unknown): TopicInput | BankFailure {
    const t = input as Partial<TopicInput> | null;
    const ask = lines(t?.ask);
    const points = lines(t?.points);
    if (!ask || !points || typeof t?.group !== 'string' || typeof t.topic !== 'string') return failure('invalid_argument');
    if (!ask.length) return failure('no_question');
    if (!points.length) return failure('no_points');
    if (ask.length > MAX_ASK) return failure('too_many_questions');
    if (points.length > MAX_POINTS) return failure('too_many_points');
    if ([...ask, ...points].some((s) => s.length > MAX_TEXT) || t.group.length > MAX_NAME || t.topic.length > MAX_NAME) return failure('text_too_long');
    return { group: t.group.trim(), topic: t.topic.trim(), ask, points };
}

/** A name no entry in the file has, the skipped ones included. */
function freeId(topic: TopicInput, list: readonly unknown[], own: number): string {
    const taken = new Set(list.map((e, i) => (i === own ? '' : (e as { id?: unknown } | null)?.id)).map((id) => (typeof id === 'string' ? id.trim() : '')));
    const name = topic.topic || [...contentWords(topic.ask[0])].slice(0, 4).join(' ') || 'topic';
    const base = makeId(topic.group, name);
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    return id;
}

/** Adds a topic (`id` null) or replaces one. `revision` is the content the editor was opened on. */
export function saveTopic(dir: string, revision: string, id: string | null, input: unknown): (BankView & { id: string }) | BankFailure {
    const topic = checkTopic(input);
    if ('success' in topic) return topic;
    const bank = open(dir);
    if ('success' in bank) return bank;
    if (bank.revision !== revision) return failure('changed_on_disk');
    const item = id === null ? null : bank.items.find((i) => i.entry.id === id);
    if (item === undefined) return failure('not_found');
    if (item?.cut) return failure('topic_has_more');
    if (!item && bank.items.length >= MAX_ENTRIES) return failure('bank_full');
    // Renamed only when asked: an id written by hand need not be one makeId would write.
    const renamed = !item || topic.group !== entryGroup(item.entry.id) || topic.topic !== entryTitle(item.entry.id);
    const savedId = renamed ? freeId(topic, bank.list, item?.at ?? -1) : item.entry.id;
    const entry = { ...(item ? (bank.list[item.at] as object) : {}), id: savedId, ask: topic.ask, points: topic.points };
    const list = [...bank.list];
    if (item) list[item.at] = entry;
    else list.push(entry);
    const saved = write(dir, bank, list);
    return saved.success ? { ...saved, id: savedId } : saved;
}

export function deleteTopic(dir: string, revision: string, id: string): BankView | BankFailure {
    const bank = open(dir);
    if ('success' in bank) return bank;
    if (bank.revision !== revision) return failure('changed_on_disk');
    const item = bank.items.find((i) => i.entry.id === id);
    if (!item) return failure('not_found');
    return write(dir, bank, bank.list.filter((_, at) => at !== item.at));
}

function write(dir: string, bank: OpenBank, list: unknown[]): BankView | BankFailure {
    const doc = Array.isArray(bank.doc) ? list : { ...(bank.doc as object), entries: list };
    const bytes = Buffer.from(`${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    if (bytes.length > MAX_BANK_BYTES) return failure('file_too_big');
    try {
        if (bank.bytes) backUp(dir, bank.bytes);
    } catch (error) {
        const code = codeOf(error, 'backup_failed');
        return failure(code === 'disk_full' ? code : 'backup_failed');
    }
    let tmp = '';
    try {
        const named = path.join(dir, BANK_FILE);
        // A link to a synced folder stays a link.
        const file = bank.bytes ? fs.realpathSync(named) : named;
        tmp = `${file}.${process.pid}.tmp`;
        writeDurably(tmp, bytes);
        fs.renameSync(tmp, file);
    } catch (error) {
        try { if (tmp) fs.rmSync(tmp, { force: true }); } catch { /* the next save reuses the name */ }
        return failure(codeOf(error, 'not_saved'));
    }
    return view({ bytes, revision: crypto.createHash('sha256').update(bytes).digest('hex'), doc, list, items: readItems(doc) });
}

function writeDurably(file: string, bytes: Buffer): void {
    try {
        const handle = fs.openSync(file, 'w', 0o600);
        try {
            fs.writeFileSync(handle, bytes);
            fs.fsyncSync(handle);
        } finally {
            fs.closeSync(handle);
        }
    } catch (error) {
        try { fs.rmSync(file, { force: true }); } catch { /* the error below is the one to report */ }
        throw error;
    }
}

function backUp(dir: string, bytes: Buffer): void {
    const folder = path.join(dir, BACKUP_DIR);
    fs.mkdirSync(folder, { recursive: true });
    const names = (): string[] => fs.readdirSync(folder).filter((n) => BACKUP_NAME.test(n)).sort();
    const newest = names().at(-1);
    // A save that is tried again must not push out the older copies with the same one.
    if (newest && fs.readFileSync(path.join(folder, newest)).equals(bytes)) return;
    writeDurably(path.join(folder, `answer-bank-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), bytes);
    for (const old of names().slice(0, -KEEP_BACKUPS)) {
        try { fs.rmSync(path.join(folder, old), { force: true }); } catch { /* one too many is no reason to fail the save */ }
    }
}
