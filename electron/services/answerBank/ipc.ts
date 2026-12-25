/**
 * Settings > Interview > Answer bank: read, change and import topics. The file
 * work is in bankFile.ts, the import rules in bankImport.ts. The renderer names
 * no path: main opens the file dialog and owns the bank's place on disk.
 */

import type { RegisterFeature } from '../localFeatures';
import path from 'node:path';
import fs from 'node:fs';
import { deleteTopic, readBankFile, saveTopic, type BankFailure, type BankView } from './bankFile';
import { addedNumbers, draftsFromText, IMPORT_EXTENSIONS, keepHeadings, MAX_SHORTEN_CHARS, readPoints, shortenPrompt } from './bankImport';
import { getAnswerBank, MAX_QUESTION_CHARS } from './index';

const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
/** A model on this computer may have to load first. */
const SHORTEN_TIMEOUT_MS = 120_000;

const failed = (error: string): { success: false; error: string } => ({ success: false, error });
const dir = (): string => path.dirname(getAnswerBank().file);
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * Antivirus and sync tools hold a file for a moment after it changes. Each try
 * reads the file again, so a change made in between is still noticed.
 */
export async function whileLocked<T extends { success: boolean }>(run: () => T | BankFailure): Promise<T | BankFailure> {
    for (let left = 4; ; left--) {
        const result = run();
        if (left === 0 || result.success || (result as BankFailure).error !== 'file_locked') return result;
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
}

async function change<T extends BankView>(run: () => T | BankFailure): Promise<T | BankFailure> {
    const result = await whileLocked(run);
    if (result.success) getAnswerBank().changed();
    else console.warn('[AnswerBank] not saved:', result.error);
    return result;
}

async function readDocument(file: string): Promise<string> {
    const { extractSafeDocumentText, htmlToText } = require('../SafeDocumentTextExtractor') as typeof import('../SafeDocumentTextExtractor');
    const { content, extension } = await extractSafeDocumentText(file);
    if (extension !== '.docx') return content;
    // The plain text of a Word file has lost its headings and lists; its HTML has both.
    try {
        const mammoth = require('mammoth');
        const { value } = await mammoth.convertToHtml({ path: file }, { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) });
        return htmlToText(keepHeadings(value)) || content;
    } catch {
        return content;
    }
}

export const registerAnswerBankEditorIpc: RegisterFeature = (appState, safeHandle) => {
    safeHandle('answer-bank:list', () => whileLocked(() => readBankFile(dir())));

    safeHandle('answer-bank:save', (_event, revision: unknown, id: unknown, topic: unknown) => {
        if (typeof revision !== 'string' || (id !== null && !isId(id))) return failed('invalid_argument');
        return change(() => saveTopic(dir(), revision, id, topic));
    });

    safeHandle('answer-bank:delete', (_event, revision: unknown, id: unknown) => {
        if (typeof revision !== 'string' || !isId(id)) return failed('invalid_argument');
        return change(() => deleteTopic(dir(), revision, id));
    });

    safeHandle('answer-bank:try', async (_event, question: unknown) => {
        if (typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION_CHARS) return failed('invalid_argument');
        try {
            const { answeredOnThisDevice, isScopeDenied, readProviderScopePolicy } = require('../../context-intelligence/policies/provider-scope-policy') as typeof import('../../context-intelligence/policies/provider-scope-policy');
            const local = answeredOnThisDevice();
            // As engine-bridge decides it: the test must not say points are sent that are held back.
            const withheld = !local && isScopeDenied('profile_history', readProviderScopePolicy());
            return { success: true, withheld, ...await getAnswerBank().tryQuestion(question, local) };
        } catch (error) {
            console.warn('[AnswerBank] test failed:', (error as Error)?.name);
            return failed('test_failed');
        }
    });

    safeHandle('answer-bank:import', async () => {
        try {
            const { BrowserWindow, dialog } = require('electron') as typeof import('electron');
            const parent = BrowserWindow.getFocusedWindow();
            const options: Electron.OpenDialogOptions = { properties: ['openFile'], filters: [{ name: 'Documents', extensions: IMPORT_EXTENSIONS }] };
            const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
            const file = picked.filePaths[0];
            if (picked.canceled || !file) return { success: true, canceled: true };
            const extension = path.extname(file).slice(1).toLowerCase();
            if (!IMPORT_EXTENSIONS.includes(extension)) return failed('unsupported_file');
            if ((await fs.promises.stat(file)).size > MAX_IMPORT_BYTES) return failed('document_too_big');
            const found = draftsFromText(await readDocument(file), extension === 'pdf');
            console.log(`[AnswerBank] import: ${found.drafts.length} drafts from .${extension}`);
            return found.drafts.length ? { success: true, ...found } : failed('nothing_found');
        } catch (error) {
            const { code, message } = error as NodeJS.ErrnoException;
            console.warn('[AnswerBank] import failed:', code ?? (error as Error)?.name);
            if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') return failed('document_locked');
            // A scanned PDF has pages and no text.
            return failed(/empty/.test(message ?? '') ? 'nothing_found' : 'document_unreadable');
        }
    });

    safeHandle('answer-bank:shorten', async (_event, ask: unknown, points: unknown) => {
        const isText = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');
        if (!isText(ask) || !isText(points)) return failed('invalid_argument');
        const notes = points.map((p) => p.trim()).filter(Boolean);
        if (!notes.length) return failed('no_points');
        if ([...ask, ...notes].join('\n').length > MAX_SHORTEN_CHARS) return failed('too_long_to_shorten');
        const { answeredOnThisDevice, isScopeDenied, readProviderScopePolicy } = require('../../context-intelligence/policies/provider-scope-policy') as typeof import('../../context-intelligence/policies/provider-scope-policy');
        if (isScopeDenied('profile_history', readProviderScopePolicy()) && !answeredOnThisDevice()) return failed('profile_withheld');
        const llm = appState.processingHelper?.getLLMHelper?.();
        if (!llm) return failed('ai_failed');
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), SHORTEN_TIMEOUT_MS);
        try {
            const { system, user } = shortenPrompt(ask, notes);
            // The chat path of the selected model, without the mode, the profile or the meeting.
            const { stream, outcome } = llm.streamChatWithOutcome(user, undefined, undefined, system, true, true, ['profile_history'], abort.signal);
            const read = (async () => { let text = ''; for await (const piece of stream) text += piece; return text; })();
            const reply = await Promise.race([read, new Promise<null>((resolve) => abort.signal.addEventListener('abort', () => resolve(null), { once: true }))]);
            if (reply === null) { read.catch(() => { /* given up on */ }); return failed('ai_timeout'); }
            if (outcome.truncated || (llm.answeredBy(abort.signal) as { error?: unknown } | null)?.error) return failed('ai_failed');
            const shorter = readPoints(reply);
            if (!shorter.length) return failed('ai_unusable');
            return { success: true, points: shorter, addedNumbers: addedNumbers(shorter, [...ask, ...notes].join('\n')) };
        } catch (error) {
            // The name only: a provider's message can quote the request.
            console.warn('[AnswerBank] shorten failed:', (error as Error)?.name);
            return failed('ai_failed');
        } finally {
            clearTimeout(timer);
        }
    });
};
