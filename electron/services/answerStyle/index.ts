/**
 * How the user wants spoken answers written: a format, a tone, and one true
 * story for "tell me about a time" questions. All off by default, and then
 * every prompt is unchanged.
 *
 * One winner when wishes clash: what the question asks for, then the user's
 * skill, then these settings. A skill that sets a format therefore drops the
 * format line here instead of leaving a small model with two. There is no
 * length setting: Answer length is its own feature.
 *
 * No platform branches.
 */

import type { AnswerType } from '../../llm/AnswerPlanner';

export type AnswerFormat = 'off' | 'bullets' | 'script' | 'bullets-script';
export type AnswerTone = 'off' | 'formal' | 'casual' | 'simple';
export interface AnswerStyle {
    answerFormat: AnswerFormat;
    answerTone: AnswerTone;
    starAnswers: boolean;
}

export const ANSWER_FORMATS: readonly AnswerFormat[] = ['off', 'bullets', 'script', 'bullets-script'];
export const ANSWER_TONES: readonly AnswerTone[] = ['off', 'formal', 'casual', 'simple'];

const FORMAT_LINE: Record<Exclude<AnswerFormat, 'off'>, string> = {
    bullets: 'Write the answer as 3 to 5 short bullets, each on its own line starting with "- ", one idea each, with nothing before or after them.',
    script: 'Write the answer as full sentences to say aloud word for word, with no bullets, headings or labels.',
    'bullets-script': 'Write 3 to 5 short bullets with the key points first, each on its own line starting with "- ", then a blank line, then the same answer as full sentences to say aloud.',
};
const TONE_LINE: Record<Exclude<AnswerTone, 'off'>, string> = {
    formal: 'Keep the tone formal and polite, without slang.',
    casual: 'Keep the tone relaxed and conversational, with everyday words and contractions.',
    simple: 'Use simple words and plain sentences that are easy to say for someone who is not a native speaker.',
};
const FORMAT_YIELDS = 'If the question itself asks for another format, or the answer is code, follow that instead.';
const STAR_LINES = 'Tell this as one true story: the situation, the task, the action taken, then the result, in that order and without naming those steps. '
    + 'Use only events and facts written in this prompt about the speaker, and never invent one. '
    + 'If none fits, say there is no exact example to hand and give the closest true fact.';

/** Any stored or received value, made safe. Unknown means off. */
export function cleanAnswerStyle(raw: { answerFormat?: unknown; answerTone?: unknown; starAnswers?: unknown }): AnswerStyle {
    return {
        answerFormat: ANSWER_FORMATS.find((f) => f === raw.answerFormat) ?? 'off',
        answerTone: ANSWER_TONES.find((tone) => tone === raw.answerTone) ?? 'off',
        starAnswers: raw.starAnswers === true,
    };
}

export interface AnswerStylePrompt {
    /** The same on every question, so a local model can reuse the part of the prompt it sits in. */
    style?: string;
    /** Only for a behavioural question. */
    star?: string;
}

/** The settings as two or three short sentences. Empty when there is nothing to ask for. */
export function renderAnswerStyle(style: AnswerStyle, opts: { answerType?: AnswerType; skillSetsFormat?: boolean } = {}): AnswerStylePrompt {
    const format = opts.skillSetsFormat || style.answerFormat === 'off' ? '' : FORMAT_LINE[style.answerFormat];
    const tone = style.answerTone === 'off' ? '' : TONE_LINE[style.answerTone];
    const text = [format, tone, format && FORMAT_YIELDS].filter(Boolean).join(' ');
    return {
        ...(text ? { style: text } : {}),
        ...(style.starAnswers && opts.answerType === 'behavioral_interview_answer' ? { star: STAR_LINES } : {}),
    };
}

/** The skills a getAlwaysOnPromptBlock text holds, without the wrapper's own sentences. */
export function skillsInBlock(block: string): Array<{ name: string; text: string }> {
    return [...block.matchAll(/<active_skill id="[^"]*" name="([^"]*)">([\s\S]*?)<\/active_skill>/g)].map(([, name, body]) => ({
        name: name.replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
        text: body.trim().split(/\n\s*\n/).slice(1).join('\n\n'),
    }));
}

/** Tells the skills that describe the user from those that say how to answer. Text that is in no skill block counts as the latter. */
export function splitBackground(alwaysOnBlock: string | undefined): { background: string; skills: string } {
    const all = skillsInBlock(alwaysOnBlock ?? '');
    if (!all.length) return { background: '', skills: alwaysOnBlock?.trim() ?? '' };
    const { looksLikeResume } = require('../interviewBrief/briefCore') as typeof import('../interviewBrief/briefCore');
    const pick = (about: boolean): string => all.filter((s) => looksLikeResume(s.name, s.text) === about).map((s) => s.text).join('\n\n');
    return { background: pick(true), skills: pick(false) };
}

const SETS_FORMAT_RE = new RegExp([
    // "bullets" alone is not enough: a game developer's background is full of them.
    String.raw`\b(?:short|brief|quick|concise|crisp|clear|tight|spoken|key|few|[1-9]|1[0-2]|two|three|four|five|six|in|as|no|only|use|using) bullets\b`,
    String.raw`\b(?:answer|reply|respond|write|speak|format)\b[^.\n]{0,40}\bbullets\b|\bbullets\b,? (?:only|at most|max|not|no more)\b`,
    String.raw`\bbullet[- ]?(?:points?|list|form)\b|\bshort bullet\b|\bnumbered (?:list|points|steps)\b`,
    String.raw`\b(?:one|two|three|four|five|six|\d+)(?:\s*(?:-|–|to|or)\s*(?:two|three|four|five|six|seven|\d+))?\s+(?:(?:short|full|brief|clear|simple|spoken)\s+){0,2}(?:sentences?|paragraphs?)\b`,
    String.raw`\b(?:answer|reply|respond|write|speak)\b[^.\n]{0,40}\b(?:format|in (?:full )?(?:sentences|paragraphs|prose))\b`,
    String.raw`\b(?:answer|response|reply|output) format\b|\bformat (?:of )?(?:the|your|every|each|all)?\s*(?:answer|response|repl(?:y|ies))s?\b`,
].join('|'), 'i');

/** Does this skill say how an answer must be laid out? A reading of its words, so it errs towards the skill. */
export function setsFormat(skillText: string): boolean {
    return SETS_FORMAT_RE.test(skillText);
}

/** The first "Use in every answer" skill that sets a format, by name; null when none does. */
export function formatSkillName(alwaysOnBlock: string): string | null {
    return skillsInBlock(alwaysOnBlock).find((s) => setsFormat(s.text))?.name ?? null;
}

export function readAnswerStyle(): AnswerStyle {
    const { SettingsManager } = require('../SettingsManager') as typeof import('../SettingsManager');
    const settings = SettingsManager.getInstance();
    return cleanAnswerStyle({ answerFormat: settings.get('answerFormat'), answerTone: settings.get('answerTone'), starAnswers: settings.get('starAnswers') });
}
