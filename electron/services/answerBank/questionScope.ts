/**
 * Is this question about the user, and does what is written about them bear on it?
 *
 * A 9B model that has the user's background in front of it brings it up: asked
 * about sales or Java it opened with "My professional background is Unity, not
 * Java" in 3 to 9 of 15 answers, whatever the rules said, and telling it not to
 * made it worse. So the background is left out of the short local prompt when
 * the question does not need it. Pure text rules: no model call, no platform
 * branches. Unsure means include: a missing fact is worse than an extra one.
 */

/** "your experience in sales", "worked with Kubernetes", "as a Java developer" → the field. */
const FIELD_RES = [
    /\b(?:experience|background|journey|career|expertise|knowledge|skills?)\s+(?:do you have\s+)?(?:in|with|of|as|on|using|around)\s+(?:an?\s+|the\s+)?([^,.?!;]+)/i,
    /\b(?:have|did|do) you (?:ever )?(?:work(?:ed)?|used?|built|build|designed|design|implemented|done|managed|written|deployed)\s+(?:with\s+|in\s+|on\s+|as\s+)?(?:an?\s+|the\s+|any\s+)?([^,.?!;]+)/i,
    /\b(?:describe|about|through|example of)\s+(?:an?|the|any|some)\s+([^,.?!;]{3,60}?)\s+(?:that\s+)?you(?:'ve| have)?\s+(?:designed|built|developed|created|led|run|ran|managed|worked|delivered|launched|implemented)\b/i,
    /\byour ([a-z][^,.?!;]{1,40}?) (?:experience|background|journey|career|skills)\b/i,
];
const FIELD_TAIL = /\s+(?:and (?:what|how|why)|that|which|in (?:production|the past|your)|before|professionally|so far|developer$|engineer$)\b.*$/i;
/** Words of the asking, not of a field: "your professional experience", "your work experience". */
const NOT_A_FIELD = /^(?:own|work(?:ing)?|professional|past|previous|prior|relevant|current|overall|general|total|recent|this|that|it|them|there|life)$/i;

export function askedField(question: string): string | null {
    for (const re of FIELD_RES) {
        const found = re.exec(question)?.[1]?.replace(FIELD_TAIL, '').trim();
        const role = /\b(?:as|like) an?\s*$/i.test(question.slice(0, question.indexOf(found ?? '')));
        if (found && !NOT_A_FIELD.test(found) && !/^(?:time|situation|project|challenge|problem|team)$/i.test(found) && found.split(/\s+/).length <= 6) return role ? `the ${found} role` : found;
    }
    return null;
}

const ABOUT_ME_RE = new RegExp([
    String.raw`\byourself\b|\bhire you\b|\bfit (?:for|you)\b|\bwho are you\b|\bintroduce\b`,
    String.raw`\byour (?:\w+ )?(?:strengths?|weakness(?:es)?|achievements?|accomplishments?|team|projects?|roles?|jobs?|company|employer|work|career|resume|cv|education|degree|manager|boss|salary|notice|responsibilit\w+|colleagues?|clients?)\b`,
    String.raw`\bhow (?:many|long|big|much|old)\b[^?]*\byou(?:r)?\b`,
    String.raw`\bwhy (?:do|did|are|should|would)\b[^?]*\b(?:you|we)\b`,
    String.raw`\b(?:a|the|any) (?:time|situation|project|example|challenge|instance)\b[^?]*\b(?:you|your)\b`,
    String.raw`\b(?:proud(?:est)?|where (?:do|did) you (?:work|study)|what did you|you mentioned)\b`,
].join('|'), 'i');

const FOLLOW_UP_RE = /\b(?:that|this|it|there|then|those|more|again|elaborate|results?|outcome|happen(?:ed)?|next)\b/i;
const words = (text: string): string[] => text.toLowerCase().replace(/c#/g, 'csharp').replace(/c\+\+/g, 'cplusplus').match(/[\p{L}\p{N}]{2,}/gu) ?? [];
const COMMON = new Set(('used use worked built made had have did do were was your my and or the of in on for with to an as at by is are developer development engineer engineering programmer programming specialist expert manager management system systems software technology technologies '
    + 'project projects tools tool field area industry role work working application applications app apps product large complex new').split(' '));

/** Does the background say something about this field? Every telling word of it must be there. */
export function backgroundCovers(field: string, background: string): boolean {
    const has = new Set(words(background));
    const telling = words(field).filter((w) => !COMMON.has(w));
    return telling.length > 0 && telling.every((w) => has.has(w) || has.has(w.replace(/s$/, '')) || has.has(`${w}s`));
}

/** "a time you disagreed with your manager" → "disagreed with your manager". */
const STORY_RE = /\b(?:a|the|any) (?:time|situation|moment|occasion)\b(?: when| where| that| in which)?,? (?:you|your)\b(?:'ve| have| had)?\s+([^.?!;]+)/i;
/** "Tell me about a conflict with a colleague", "your biggest mistake" */
const EVENT_RE = /\b(?:about|describe|share|example of|was|is)\s+(?:an?|your|the|any)\s+(?:\w+\s+)?((?:conflict|failure|mistake|disagreement|argument|setback|crisis|regret)s?\b[^.?!;]*)/i;
const ASK_BACK_RE = /\bquestions? (?:for|to ask) (?:us|me)\b|\banything you (?:want|would like|'d like) to ask\b/i;
/** Terms of employment: a guess here is one the user is held to. */
const TERMS_RE = /\b(?:notice period|salary|compensation|ctc|pay expectations?|expected pay|joining date|start date|(?:when|how soon) (?:can|could) you (?:start|join)|visa)\b/i;
const TERMS_WRITTEN_RE = /\b(?:notice period|salary|compensation|ctc|joining|start date|visa)\b[^\n]{0,60}(?:\d|\bimmediate|\bno visa|\bcitizen)/i;
const PITCH_RE = /\bhire you\b|\b(?:right|good|best|great) (?:fit|person|candidate)\b/i;

export interface QuestionScope {
    /** Send what is written about the user. */
    background: boolean;
    /** The user is asked for experience in a field nothing is written about. */
    field?: string;
    /** They are asked for an event, and nothing like it is written: a model makes one up. */
    noStory?: string;
    /** They are asked to sell themselves, perhaps for a named role. */
    pitch?: string;
    /** "Do you have any questions for us?" */
    askBack?: true;
    /** Notice period, salary and the like, with nothing written about it. */
    confirmLater?: true;
}

export function questionScope(question: string, background: string): QuestionScope {
    if (ASK_BACK_RE.test(question)) return { background: false, askBack: true };
    if (TERMS_RE.test(question)) return TERMS_WRITTEN_RE.test(background) ? { background: true } : { background: false, confirmLater: true };
    if (PITCH_RE.test(question)) return { background: true, pitch: /\b(?:as|for) (?:an?|the|this|our)\s+([^,.?!;]+)/i.exec(question)?.[1]?.trim() || 'this job' };
    const field = askedField(question);
    if (field) return backgroundCovers(field, background) ? { background: true } : { background: false, field };
    const story = (STORY_RE.exec(question) ?? EVENT_RE.exec(question))?.[1];
    if (story) return backgroundCovers(story, background) ? { background: true } : { background: false, noStory: story };
    if (ABOUT_ME_RE.test(question)) return { background: true };
    // "What was the result?", "Could you say more about that?": a follow-up that names nothing stays with what was being talked about.
    return { background: FOLLOW_UP_RE.test(question) && words(question).length < 9 };
}

/** Are the prepared points about what was asked? */
export function notesFit(scope: QuestionScope, notes: string | undefined): boolean {
    // Matching by meaning takes "Java developer" for "first job": such points brought the wrong background back in.
    // The same for events: "a conflict with a colleague" was matched with Git merge conflicts, and a story was made of it.
    const asked = scope.field ?? scope.noStory;
    return Boolean(notes?.trim()) && (!asked || backgroundCovers(asked, notes!));
}

/** The same guide as one section, for a cloud model that keeps the whole background. '' when the question needs none. */
export function cloudGuide(question: string, background: string, notes: string | undefined): string {
    const scope = questionScope(question, background);
    if (notesFit(scope, notes)) return '';
    const { line, opening } = scopeGuide(scope);
    if (!opening) return '';
    return `Begin the answer with ${opening}. ${line}\n`
        + 'It is spoken by somebody who wants this job: answer the question itself. Do not mention missing experience or work in another field, and do not claim to have used or done something that is not written about the user.';
}

/**
 * How the answer goes, for the questions a small model gets wrong: `line` says
 * what to write, `opening` is how it starts and is repeated in the prompt's last
 * sentence, where a 9B model follows it. Naming what to avoid put it in the answer.
 */
export function scopeGuide(scope: QuestionScope): { line: string; opening: string; question?: string } {
    if (scope.field) {
        return {
            line: `(Then the tasks, tools, terms and hard parts of ${scope.field}, and how I would handle them, as "I would ...".)`,
            opening: `"My approach to ${scope.field} is"`,
            // "Have you used React?" was answered "Yes, extensively", whatever the rules said. Asked this way there is no yes to give.
            question: `What is your approach to ${scope.field}, and how would you handle the hard parts?`,
        };
    }
    if (scope.noStory) return { line: '(Then how I handle that situation, step by step, in the present tense.)', opening: '"When that happens, I"' };
    if (scope.pitch) return { line: `(Each point is one fact of mine and how it helps ${scope.pitch}.)`, opening: '"I bring" and the fact of mine that is most useful there' };
    if (scope.askBack) return { line: '(Give three good questions to ask them: about the work itself, the team, and what success looks like in the first months.)', opening: '"Yes,"' };
    if (scope.confirmLater) return { line: '(One point only, one sentence.)', opening: '"Let me confirm the exact details and get back to you"' };
    return { line: '', opening: '' };
}
