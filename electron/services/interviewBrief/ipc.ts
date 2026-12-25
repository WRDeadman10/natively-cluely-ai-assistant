import path from 'node:path';
import type { RegisterFeature } from '../localFeatures';
import { BRIEF_LIMITS, looksLikeResume, MAX_BRIEFS } from './briefCore';
import { getInterviewBrief } from './index';

/** Text formats a resume or a job description comes in. The extractor's list also has source code. */
const IMPORT_EXTENSIONS = ['pdf', 'docx', 'txt', 'md', 'markdown', 'html', 'htm'];
const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
/** Far over any field's limit: the user trims in the box, where the counter shows what is left. */
const IMPORT_MAX_CHARS = 60_000;

/** The extractor's reasons, as codes the card can explain. */
function importError(error: unknown): string {
    const message = String((error as Error)?.message ?? '');
    if (/unsupported file type|looks binary|not a regular file/.test(message)) return 'unsupported';
    if (/exceeds/.test(message)) return 'too_large';
    if (/empty/.test(message)) return 'no_text';
    return 'unreadable';
}

/** Settings > Interview > Interview brief. */
export const registerInterviewBriefIpc: RegisterFeature = (appState, safeHandle) => {
    safeHandle('interview-brief:list', async () => {
        try {
            const { briefs, activeId, readable } = getInterviewBrief().list();
            let resumeSkill: string | null = null;
            try {
                const { SkillsManager } = require('../SkillsManager') as typeof import('../SkillsManager');
                const { skillsInBlock } = require('../answerStyle') as typeof import('../answerStyle');
                resumeSkill = skillsInBlock(SkillsManager.getInstance().getAlwaysOnPromptBlock()).find((s) => looksLikeResume(s.name, s.text))?.name ?? null;
            } catch { /* the note about a skill is optional */ }
            return { success: readable, ...(readable ? {} : { error: 'unreadable' }), briefs, activeId, limits: BRIEF_LIMITS, maxBriefs: MAX_BRIEFS, resumeSkill };
        } catch (error) {
            console.warn('[InterviewBrief] list failed:', (error as NodeJS.ErrnoException)?.code ?? 'error');
            return { success: false, error: 'unreadable', briefs: [], activeId: null, limits: BRIEF_LIMITS, maxBriefs: MAX_BRIEFS, resumeSkill: null };
        }
    });

    const guarded = (op: (arg: unknown) => unknown) => async (_event: unknown, arg: unknown) => {
        try {
            const result = op(arg);
            // The speech words follow the active brief (audio/sessionTerms.ts).
            appState.refreshSpeechTerms?.();
            return result;
        } catch (error) {
            console.warn('[InterviewBrief] change failed:', (error as NodeJS.ErrnoException)?.code ?? 'error');
            return { success: false, error: 'not_saved' };
        }
    };
    safeHandle('interview-brief:save', guarded((brief) => getInterviewBrief().save(brief)));
    safeHandle('interview-brief:remove', guarded((id) => getInterviewBrief().remove(id)));
    safeHandle('interview-brief:set-active', guarded((id) => getInterviewBrief().setActive(id)));

    // The path comes from the dialog alone, never from the renderer.
    let picking = false;
    safeHandle('interview-brief:import-text', async (event) => {
        if (picking) return { success: false, error: 'busy' };
        picking = true;
        try {
            const { BrowserWindow, dialog } = require('electron') as typeof import('electron');
            const parent = BrowserWindow.fromWebContents(event.sender);
            const options: Electron.OpenDialogOptions = {
                properties: ['openFile'],
                filters: [{ name: 'PDF, Word, text', extensions: IMPORT_EXTENSIONS }],
            };
            const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
            if (picked.canceled || !picked.filePaths[0]) return { success: true, canceled: true };
            const file = picked.filePaths[0];
            if (!IMPORT_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase())) return { success: false, error: 'unsupported' };
            if ((await (require('node:fs') as typeof import('node:fs')).promises.stat(file)).size > IMPORT_MAX_BYTES) return { success: false, error: 'too_large' };
            const { extractSafeDocumentText } = require('../SafeDocumentTextExtractor') as typeof import('../SafeDocumentTextExtractor');
            const text = (await extractSafeDocumentText(file)).content
                .replace(/^\[Page \d+\]$/gm, '') // the extractor's own page marks
                .replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
            if (!text) return { success: false, error: 'no_text' }; // a scan: pages without any text
            return { success: true, text: text.slice(0, IMPORT_MAX_CHARS), cut: text.length > IMPORT_MAX_CHARS };
        } catch (error) {
            const code = importError(error);
            console.warn('[InterviewBrief] import failed:', code);
            return { success: false, error: code };
        } finally {
            picking = false;
        }
    });
};
