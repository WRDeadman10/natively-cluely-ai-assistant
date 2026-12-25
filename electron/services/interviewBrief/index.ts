/**
 * Interview briefs: what the user prepares for each interview, kept in
 * <userData>/interview-brief.json, and which one is active.
 *
 * The active brief goes to the selected AI model with every answer; the callers
 * apply the profile_history scope. Reading never throws and never delays an
 * answer. A file that cannot be read is never overwritten, and one that holds
 * more than the app understood is copied aside before the first save. Nothing
 * here logs a name or any text. No platform branches.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readTextFileSync, writeFileAtomicSync } from '../outputs/atomicFile';
import { briefForPrompt, checkBrief, isBriefId, LOCAL_BRIEF_CHARS, MAX_BRIEFS, parseBriefFile, renderBrief, type Brief, type BriefFile, type BriefPrompt, type BriefTextField } from './briefCore';

export { renderBrief, type Brief, type BriefPrompt } from './briefCore';

const BRIEF_FILE = 'interview-brief.json';
/** 50 full briefs in a script of three bytes a character are about 4 MB. */
const MAX_FILE_BYTES = 8 * 1024 * 1024;

export type BriefError = 'invalid_argument' | 'too_long' | 'empty' | 'too_many' | 'not_found' | 'not_saved';
export interface BriefResult {
    success: boolean;
    error?: BriefError;
    field?: BriefTextField;
    brief?: Brief;
    activeId?: string | null;
}

export class InterviewBriefStore {
    private data: BriefFile = { activeId: null, briefs: [] };
    private stamp = '';
    /** 'partial': not valid JSON, or text in it that parseBriefFile left out. */
    private state: 'ok' | 'partial' | 'unreadable' = 'ok';

    constructor(private readonly deps: { dir: string }) {}

    public get file(): string {
        return path.join(this.deps.dir, BRIEF_FILE);
    }

    /** `readable` is false while the file is there but could not be read: nothing can be saved then. */
    public list(): BriefFile & { readable: boolean } {
        this.reload();
        return { activeId: this.data.activeId, briefs: this.data.briefs.map((b) => ({ ...b })), readable: this.state !== 'unreadable' };
    }

    /** The brief for the interview at hand, or null. Never throws. */
    public active(): Brief | null {
        this.reload(false);
        const brief = this.data.briefs.find((b) => b.id === this.data.activeId);
        return brief ? { ...brief } : null;
    }

    /** The active brief as one prompt block, cut for a model on this computer. '' when there is none. */
    public textForPrompt(opts: { local?: boolean } = {}): string {
        return renderBrief(this.active(), { maxChars: opts.local ? LOCAL_BRIEF_CHARS : undefined });
    }

    /** The same in parts, for the composer. Undefined when there is nothing to send. */
    public partsForPrompt(opts: { local?: boolean } = {}): BriefPrompt | undefined {
        const brief = this.active();
        if (!brief) return undefined;
        const parts = briefForPrompt(brief, { maxChars: opts.local ? LOCAL_BRIEF_CHARS : undefined });
        return parts.material || parts.instructions ? parts : undefined;
    }

    /** Adds a brief, or replaces the one with this id. The very first one becomes the active one. */
    public save(input: unknown): BriefResult {
        const checked = checkBrief(input);
        if ('error' in checked) return { success: false, error: checked.error, field: checked.field };
        const id = (input as { id?: unknown }).id;
        if (id !== undefined && id !== null && id !== '' && !isBriefId(id)) return { success: false, error: 'invalid_argument' };
        const brief: Brief = { id: (id as string) || crypto.randomUUID(), ...checked.brief };
        return this.change((data) => {
            const at = data.briefs.findIndex((b) => b.id === brief.id);
            if (at < 0 && data.briefs.length >= MAX_BRIEFS) return 'too_many';
            if (at < 0 && data.briefs.length === 0) data.activeId = brief.id;
            // An id that is gone (deleted in another window) is added again: the user's text is not lost.
            if (at < 0) data.briefs.push(brief); else data.briefs[at] = brief;
            return null;
        }, brief);
    }

    public remove(id: unknown): BriefResult {
        if (!isBriefId(id)) return { success: false, error: 'invalid_argument' };
        return this.change((data) => {
            const at = data.briefs.findIndex((b) => b.id === id);
            if (at < 0) return 'not_found';
            data.briefs.splice(at, 1);
            if (data.activeId === id) data.activeId = null;
            return null;
        });
    }

    public setActive(id: unknown): BriefResult {
        if (id !== null && !isBriefId(id)) return { success: false, error: 'invalid_argument' };
        return this.change((data) => {
            if (id !== null && !data.briefs.some((b) => b.id === id)) return 'not_found';
            data.activeId = id as string | null;
            return null;
        });
    }

    private change(edit: (data: BriefFile) => BriefError | null, brief?: Brief): BriefResult {
        this.reload();
        if (this.state === 'unreadable') return { success: false, error: 'not_saved' };
        const next: BriefFile = { activeId: this.data.activeId, briefs: [...this.data.briefs] };
        const error = edit(next);
        if (error) return { success: false, error };
        try {
            // Someone's text is still in it. Copied, not moved: the save itself can fail. Named after
            // the file's own time, so a save that is tried again makes no second copy.
            if (this.state === 'partial') fs.copyFileSync(this.file, `${this.file}.invalid-${Math.round(fs.statSync(this.file).mtimeMs)}`);
            writeFileAtomicSync(this.file, JSON.stringify(next, null, 2));
        } catch (err) {
            console.warn('[InterviewBrief] could not save:', (err as NodeJS.ErrnoException)?.code ?? 'error');
            this.stamp = ''; // look at the file again before the next answer
            return { success: false, error: 'not_saved' };
        }
        this.data = next;
        this.state = 'ok';
        this.stamp = this.readStamp() ?? '';
        return { success: true, activeId: next.activeId, ...(brief ? { brief } : {}) };
    }

    /** '' when there is no file, null when it could not be looked at. */
    private readStamp(): string | null {
        try {
            const stat = fs.statSync(this.file);
            return `${stat.mtimeMs}:${stat.size}`;
        } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            return code === 'ENOENT' || code === 'ENOTDIR' ? '' : null;
        }
    }

    /**
     * Re-reads the file when it changed, so an edit counts from the next answer.
     * `wait` false: one look at a locked file, not half a second of tries on the main thread.
     */
    private reload(wait = true): void {
        const stamp = this.readStamp();
        if (stamp !== null && stamp === this.stamp && this.state !== 'unreadable') return;
        if (stamp === '') {
            this.data = { activeId: null, briefs: [] };
            this.state = 'ok';
            this.stamp = '';
            return;
        }
        let text: string;
        try {
            if (stamp === null || Number(stamp.split(':')[1]) > MAX_FILE_BYTES) throw new Error('unreadable');
            const read = wait ? readTextFileSync(this.file) : { state: 'read' as const, text: fs.readFileSync(this.file, 'utf8') };
            text = read.state === 'read' ? read.text : '';
        } catch {
            // Briefly locked, no permission, or far too large: keep what we have and look again next time.
            if (this.state !== 'unreadable') console.warn('[InterviewBrief] the file could not be read');
            this.state = 'unreadable';
            return;
        }
        this.stamp = stamp;
        try {
            const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
            this.data = parseBriefFile(raw);
            this.state = JSON.stringify(raw) === JSON.stringify(this.data) ? 'ok' : 'partial';
            console.log(`[InterviewBrief] ${this.data.briefs.length} briefs loaded`);
        } catch {
            this.data = { activeId: null, briefs: [] };
            this.state = 'partial';
            console.warn('[InterviewBrief] the file is not valid JSON');
        }
    }
}

/** One store per process: the bundler gives several output files their own copy of this module. */
const SHARED = Symbol.for('natively.interviewBrief');

export function getInterviewBrief(): InterviewBriefStore {
    const holder = globalThis as { [SHARED]?: InterviewBriefStore };
    holder[SHARED] ??= new InterviewBriefStore({
        dir: (require('electron') as typeof import('electron')).app.getPath('userData'),
    });
    return holder[SHARED];
}
