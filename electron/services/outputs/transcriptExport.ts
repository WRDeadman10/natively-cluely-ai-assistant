// A meeting's transcript as a file, in Markdown or plain text: who spoke, when,
// and what was said, then, when asked for, the questions put to Natively and its
// answers. Pure (no Electron, no files); outputsIpc.ts saves it. No platform
// branches: "\n" line ends open in every current editor on both systems.

import { stripLeadingReasoning, stripStrayGistLines } from '../../../src/lib/codingAnswer.mjs';
import { splitGistLine } from '../../../src/lib/displayMarkup';
import type { TranscriptExportFormat } from '../../../src/types/meetingOutputs';
import { formatOffset, type NotesDocument } from './notesDocument';

export interface TranscriptAnswer {
    question: string;
    answer: string;
    /** Milliseconds from the start of the meeting; absent when not known. */
    offsetMs?: number;
}

export function isTranscriptFormat(value: unknown): value is TranscriptExportFormat {
    return value === 'md' || value === 'txt';
}

/**
 * Suggested answers, app notes and what the user typed to Natively are stored
 * beside what was said (the typed lines under the user's own name). Nobody said
 * them, and the file may go to other people; the typed ones are in the answers.
 */
export function spokenLines<T extends { transcript?: unknown }>(meeting: T): T {
    const rows = Array.isArray(meeting.transcript) ? meeting.transcript : [];
    return {
        ...meeting,
        transcript: rows.filter((r: any) => r?.origin !== 'manual_chat' && !['system', 'ai', 'assistant', 'model'].includes(String(r?.speaker ?? '').toLowerCase())),
    };
}

const text = (value: unknown): string => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '');

/**
 * The saved questions and answers (DatabaseManager.getMeetingDetails().usage), as
 * the meeting page shows them: without a leaked reasoning block or [[GIST]] lines.
 */
export function transcriptAnswers(meeting: { usage?: unknown; transcript?: unknown }): TranscriptAnswer[] {
    // From the first spoken line, as the transcript above counts.
    const times = (spokenLines(meeting).transcript as unknown[])
        .map((r: any) => r?.timestamp).filter((n: unknown): n is number => typeof n === 'number' && n > 0);
    // Not Math.min(...times): a long meeting has more lines than a call takes arguments.
    const start = times.reduce((min, n) => Math.min(min, n), Infinity);
    return (Array.isArray(meeting.usage) ? meeting.usage : []).flatMap((u: any) => {
        const question = text(u?.question);
        const raw = text(u?.answer);
        const answer = raw ? stripStrayGistLines(splitGistLine(stripLeadingReasoning(raw)).body).trim() : '';
        if (!question && !answer) return [];
        const at = typeof u?.timestamp === 'number' && Number.isFinite(start) ? u.timestamp - start : -1;
        return [{ question, answer, ...(at >= 0 ? { offsetMs: at } : {}) }];
    });
}

/** Spoken words are not Markdown: "a * b * c" and "<T>" must read as they were said. */
const escapeMd = (value: string): string => value.replace(/[\\`*_[\]<>~]/g, '\\$&');
const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim();

export function buildTranscriptFile(doc: NotesDocument, format: TranscriptExportFormat, answers: readonly TranscriptAnswer[] = []): string {
    const md = format === 'md';
    const plain = (value: string): string => (md ? escapeMd(oneLine(value)) : oneLine(value));
    const heading = (level: number, value: string): string => (md ? `${'#'.repeat(level)} ${value}` : value);
    const blocks: string[] = [heading(1, plain(doc.title))];
    const when = [doc.dateLabel, doc.durationLabel].filter(Boolean).join(', ');
    if (when) blocks.push(when);

    blocks.push(heading(2, 'Transcript'));
    const lines = doc.transcript.map((line) => (md
        ? `**${plain(line.speaker)}** (${formatOffset(line.offsetMs)}): ${plain(line.text)}`
        : `[${formatOffset(line.offsetMs)}] ${plain(line.speaker)}: ${plain(line.text)}`));
    // Markdown runs single line breaks together, so there each line is its own paragraph.
    if (lines.length) blocks.push(lines.join(md ? '\n\n' : '\n'));

    if (answers.length) {
        blocks.push(heading(2, 'Questions and answers'));
        for (const a of answers) {
            const at = a.offsetMs === undefined ? '' : ` (${formatOffset(a.offsetMs)})`;
            const question = a.question ? plain(a.question) : 'Answer from what was heard';
            // An answer is Markdown already, code blocks included: it stays as it was written.
            blocks.push([md ? `**${question}**${at}` : `Q${at}: ${question}`, a.answer && (md ? a.answer : `A: ${a.answer}`)].filter(Boolean).join(md ? '\n\n' : '\n'));
        }
    }
    return `${blocks.join('\n\n')}\n`;
}
