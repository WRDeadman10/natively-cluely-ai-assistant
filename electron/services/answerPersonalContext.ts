// What the user told the app about themselves, for every V3 answer
// (what-to-answer, typed chat, the transcript surfaces, manual answers).
//
// One reader so the four buildV3Prompt call sites cannot drift. Before
// 2026-11-09 they passed About you only; the facts in a mode's Real-time prompt
// and every skill not typed as /name never reached an answer, so a user who
// wrote "I'm from the Philippines" there, or a skill to "answer with my voice
// and my experience", heard an invented background instead.
//
// No platform branches: this is prompt content only. Each read is isolated, so
// a failing source drops just itself and the turn still composes.

import type { AnswerType } from '../llm/AnswerPlanner';
import type { BriefPrompt } from './interviewBrief/briefCore';

export interface AnswerPersonalContext {
  /** About you (Cue Cards, Pro or trial). '' when unset or without access. */
  userBio: string;
  /** Facts from the active mode's Real-time prompt, gated for this answer type. */
  modeNotes?: string;
  /** Skills switched to "Use in every answer", rendered. */
  standingSkills?: string;
  /** Rule-headed sections of the mode's reference files (autopilot 2026-11-27). */
  answeringRules?: string;
  /**
   * The user's own name as the app has it (résumé, else Calendar account), 2026-12-17. Used to tell a question put
   * to the user from one put to a colleague by name. Not printed as a section of its own.
   */
  userName?: string;
  /** The active interview brief (services/interviewBrief), shorter for a model on this computer. Profile data. */
  interviewBrief?: BriefPrompt;
  /** The user's answer format and tone (services/answerStyle). */
  answerStyle?: string;
  /** The one-true-story line, on a behavioural question only. */
  starStory?: string;
}

const OWN_LAYOUT_TYPES: ReadonlySet<AnswerType> = new Set<AnswerType>([
  'coding_question_answer', 'dsa_question_answer', 'system_design_answer', 'debugging_question_answer',
]);

export interface AnswerPersonalContextOptions {
  /** The planner's verdict for this turn, when the caller has one. */
  answerType?: AnswerType;
  /** The mode the turn is pinned to (else the active mode). */
  modeId?: string | null;
  /** A skill the user typed as /name this turn: carried separately, so left out here. */
  explicitSkillId?: string | null;
}

export interface PersonalContextBlockOptions {
  /** false when the caller carries the skills in its own slot (Direct Assist's skill field). */
  includeSkills?: boolean;
}

/**
 * The same context as ONE text block, for every path that does not go through
 * the V3 composer: the legacy typed chat V3 falls back to when a provider
 * fails, the legacy What to answer / manual answer prompts, and Direct Assist.
 * Before 2026-11-09 none of them carried any of it, so a provider hiccup or V3
 * switched off silently dropped the user's skill and background.
 *
 * Rendered with the composer's own section builders, so the wording cannot
 * drift between paths, and with the same privacy rule the V3 bridge applies:
 * About you leaves only when the "Profile and history" provider scope allows
 * it (read live — never cached, see readProviderScopePolicy). Order: About
 * you, the mode's notes, the own-words notice that points at them, then the
 * skills (the notice says "below" for those). '' when there is nothing.
 */
export function renderPersonalContextBlock(ctx: AnswerPersonalContext, opts: PersonalContextBlockOptions = {}): string {
  const composer = require('../context-intelligence/generation/prompt-composer') as typeof import('../context-intelligence/generation/prompt-composer');
  let bio = ctx.userBio?.trim() ?? '';
  if (bio) {
    try {
      const scopes = require('../context-intelligence/policies/provider-scope-policy') as typeof import('../context-intelligence/policies/provider-scope-policy');
      if (scopes.isScopeDenied('profile_history', scopes.readProviderScopePolicy())) bio = '';
    } catch {
      // The policy could not be read: fail closed, as for any withheld profile data.
      bio = '';
    }
  }
  const notes = ctx.modeNotes?.trim() ?? '';
  const skills = opts.includeSkills === false ? '' : (ctx.standingSkills?.trim() ?? '');
  const brief = briefMayLeave() ? ctx.interviewBrief : undefined;
  return [
    bio ? composer.aboutUserSection(bio) : '',
    notes ? composer.modeNotesSection(notes) : '',
    brief?.material ? composer.interviewBriefSection(brief.material) : '',
    composer.ownWordsNotice({ bio: Boolean(bio), notes: Boolean(notes), brief: Boolean(brief?.facts), skill: Boolean(skills) }),
    opts.includeSkills === false ? '' : wishesBeforeSkills(ctx),
    skills ? composer.standingSkillsSection(skills) : '',
  ].filter(Boolean).join('\n\n');
}

/** The brief is about the user: it leaves under the "Profile and history" scope, or stays on this computer. */
function briefMayLeave(): boolean {
  try {
    const scopes = require('../context-intelligence/policies/provider-scope-policy') as typeof import('../context-intelligence/policies/provider-scope-policy');
    return scopes.answeredOnThisDevice() || !scopes.isScopeDenied('profile_history', scopes.readProviderScopePolicy());
  } catch {
    return false;
  }
}

/** The weaker wishes first: the style settings, then what this interview's brief asks for. The skills follow and win. */
function wishesBeforeSkills(ctx: AnswerPersonalContext): string {
  const composer = require('../context-intelligence/generation/prompt-composer') as typeof import('../context-intelligence/generation/prompt-composer');
  const style = [ctx.answerStyle, ctx.starStory].filter(Boolean).join('\n');
  const instructions = briefMayLeave() ? ctx.interviewBrief?.instructions : '';
  return [
    style ? composer.answerStyleSection(style) : '',
    instructions ? composer.briefInstructionsSection(instructions) : '',
  ].filter(Boolean).join('\n\n');
}

/** What Direct Assist carries in its skill slot besides a typed /name skill. '' when there is nothing. */
export function instructionsForSkillSlot(ctx: AnswerPersonalContext): string {
  return [wishesBeforeSkills(ctx), ctx.standingSkills].filter(Boolean).join('\n\n');
}

/** personalContextForAnswers + renderPersonalContextBlock, for the legacy paths. */
export function personalContextBlockForAnswers(
  opts: AnswerPersonalContextOptions = {},
  blockOpts: PersonalContextBlockOptions = {},
): string {
  try {
    const ctx = personalContextForAnswers(opts);
    // These legacy paths sent a coding / system-design / debugging answer no
    // context at all, on purpose (the plan forbids profile and custom layers
    // there). The mode's notes are already gated by type; About you is too,
    // here, so a solution is not framed by the user's background. The skills
    // still ride: a style skill ("answer in Spanish") applies to code as well.
    const technical = (require('../llm/customContextClassifier') as typeof import('../llm/customContextClassifier')).isSelfFactsForbiddenType(opts.answerType);
    if (!technical) return renderPersonalContextBlock(ctx, blockOpts);
    // The brief likewise: its instructions ride, its facts and the job description do not.
    const interviewBrief = ctx.interviewBrief && { material: '', facts: '', instructions: ctx.interviewBrief.instructions };
    return renderPersonalContextBlock({ ...ctx, userBio: '', interviewBrief }, blockOpts);
  } catch {
    return '';
  }
}

/**
 * The user's GitHub repository briefs cut to this question (#781), as ONE block
 * for the legacy paths (V3 off or failed, the manual answer, typed chat's
 * fallback). The V3 composer carries the same text as its code_repos section;
 * this renders it with the same section builder so the wording cannot drift.
 * Profile data: '' when the "Profile and history" scope is off or unreadable
 * (fail closed, as for About you). Never throws.
 */
export async function codeReposBlockForAnswers(
  question: string,
  opts: { sessionId?: string; isFollowUp?: boolean } = {},
): Promise<string> {
  try {
    const scopes = require('../context-intelligence/policies/provider-scope-policy') as typeof import('../context-intelligence/policies/provider-scope-policy');
    if (scopes.isScopeDenied('profile_history', scopes.readProviderScopePolicy())) return '';
    const text = await (require('./repoBrief') as typeof import('./repoBrief')).repoContextForQuestion(question, opts);
    if (!text.trim()) return '';
    const composer = require('../context-intelligence/generation/prompt-composer') as typeof import('../context-intelligence/generation/prompt-composer');
    // No question section on these paths to sit after: the answer shape
    // follows the block directly.
    return [composer.codeReposSection(text), composer.repoAnswerShapeSection(text)].filter(Boolean).join('\n\n');
  } catch {
    return '';
  }
}

export function personalContextForAnswers(opts: AnswerPersonalContextOptions = {}): AnswerPersonalContext {
  const out: AnswerPersonalContext = { userBio: '' };
  try {
    out.userBio = (require('./proAccess') as typeof import('./proAccess')).userBioForAnswers();
  } catch { /* About you unavailable: the turn composes without it */ }
  try {
    const name = (require('./userNameSource') as typeof import('./userNameSource')).currentUserName();
    if (name) out.userName = name;
  } catch { /* name unavailable: the turn composes without it */ }
  try {
    const { ModesManager } = require('./ModesManager') as typeof import('./ModesManager');
    const notes = ModesManager.getInstance().getActiveModeUserNotes(opts.answerType, opts.modeId ?? undefined);
    if (notes) out.modeNotes = notes;
  } catch { /* mode notes unavailable */ }
  try {
    const { ModesManager } = require('./ModesManager') as typeof import('./ModesManager');
    // V3 composer only (answeringRulesSection); the legacy block above leaves it out (not measured there).
    const rules = ModesManager.getInstance().getActiveModeAnsweringRules(opts.answerType, opts.modeId ?? undefined);
    if (rules) out.answeringRules = rules;
  } catch { /* answering rules unavailable */ }
  try {
    const { SkillsManager } = require('./SkillsManager') as typeof import('./SkillsManager');
    const block = SkillsManager.getInstance().getAlwaysOnPromptBlock(opts.explicitSkillId ?? undefined);
    if (block) out.standingSkills = block;
  } catch { /* skills unavailable */ }
  try {
    const { answeredOnThisDevice } = require('../context-intelligence/policies/provider-scope-policy') as typeof import('../context-intelligence/policies/provider-scope-policy');
    const brief = (require('./interviewBrief') as typeof import('./interviewBrief')).getInterviewBrief().partsForPrompt({ local: answeredOnThisDevice() });
    if (brief) out.interviewBrief = brief;
  } catch { /* interview brief unavailable */ }
  try {
    const answerStyle = require('./answerStyle') as typeof import('./answerStyle');
    const wanted = answerStyle.readAnswerStyle();
    // Code, designs and diagrams keep the layout their own contract gives them.
    if (!opts.answerType || !OWN_LAYOUT_TYPES.has(opts.answerType)) {
      let skillSetsFormat = answerStyle.formatSkillName(out.standingSkills ?? '') !== null;
      if (!skillSetsFormat && opts.explicitSkillId && wanted.answerFormat !== 'off') {
        const { SkillsManager } = require('./SkillsManager') as typeof import('./SkillsManager');
        skillSetsFormat = answerStyle.setsFormat(SkillsManager.getInstance().getSkill(opts.explicitSkillId)?.instructions ?? '');
      }
      const { style, star } = answerStyle.renderAnswerStyle(wanted, { answerType: opts.answerType, skillSetsFormat });
      if (style) out.answerStyle = style;
      if (star) out.starStory = star;
    }
  } catch { /* answer style unavailable */ }
  return out;
}

