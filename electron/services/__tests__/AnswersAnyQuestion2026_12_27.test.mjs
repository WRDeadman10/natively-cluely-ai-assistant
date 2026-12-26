// The short local prompt answers whatever is asked. A 9B model that saw the user's background on every question
// answered a machine learning interview with "My focus is Unity and C#, not machine learning engineering".
// Platform-free text rules. Run via: npm run build:electron && node --test <this file>
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dist = (p) => require(`../../../dist-electron/electron/services/${p}`);
const { questionScope, askedField, backgroundCovers, scopeGuide, cloudGuide } = dist('answerBank/questionScope.js');
const { buildLocalPrompt } = dist('answerBank/localPrompt.js');
const { splitBackground } = dist('answerStyle/index.js');

const FACTS = 'FACT Senior Unity Developer at Acme. Unity and C#. Image recognition and machine learning pipelines in Python. Photon networking. Led a team of 3 developers.';
const SKILLS = '- Write 3 to 5 bullets.';
const prompt = (question, extra = {}) => buildLocalPrompt({ question, background: FACTS, skills: SKILLS, ...extra });

describe('is the question about the user?', () => {
  test('the background is sent for questions about them, and only then', () => {
    for (const q of ['Tell me about yourself.', 'How big was your team at Acme?', 'What is your greatest strength?', 'Tell me about your Unity experience.', 'Have you worked with Photon?',
      'Walk me through your journey in machine learning.', 'Describe a complex machine learning system you have designed.', 'Tell me about a time you led a team.', 'What was the result?', 'Why should we hire you?']) assert.equal(questionScope(q, FACTS).background, true, q);
    for (const q of ['How does a HashMap work in Java?', 'What is the difference between precision and recall?', 'As a nurse, how would you calm a patient?', 'What would you do if your car broke down?',
      'How do you travel to the office?', 'Explain inflation to a ten year old.', 'How would you cook rice for fifty people?', 'Tell me about your sales experience.', 'Tell me about a time you failed.']) assert.equal(questionScope(q, FACTS).background, false, q);
  });

  test('the field somebody is asked about', () => {
    for (const [q, field] of [['Tell me about your experience as a Java developer.', 'the Java role'], ['Tell me about your sales experience.', 'sales'], ['What experience do you have with accounting?', 'accounting'],
      ['Have you used React in production?', 'React'], ['Have you worked with Kubernetes?', 'Kubernetes'], ['Describe a marketing campaign you ran.', 'marketing campaign'], ['Tell me about your work experience.', null], ['How does React work?', null]]) assert.equal(askedField(q), field, q);
    assert.equal(backgroundCovers('machine learning system', FACTS), true);
    assert.equal(backgroundCovers('project management', FACTS), false, 'a general word is not evidence');
  });
});

describe('the prompt', () => {
  test('a field nothing is written about: answered in that field, with no background to fall back on and no yes to give', () => {
    const { system, user } = prompt('Have you used React in production?');
    assert.doesNotMatch(system + user, /FACT/);
    assert.match(user, /# Question\nWhat is your approach to React/);
    assert.match(user, /beginning with "My approach to React is"/);
    assert.match(user, /starts with "- "/, 'the wanted format survives');
  });

  test('a story nothing is written about is told as a way of working, not made up', () => {
    for (const q of ['Tell me about a time you failed.', 'Tell me about a conflict with a colleague.']) assert.match(prompt(q, { star: 'STAR' }).user, /beginning with "When that happens, I"/, q);
    assert.doesNotMatch(prompt('Tell me about a time you failed.', { star: 'STAR' }).user, /STAR/);
    assert.match(prompt('Tell me about a time you led a team.', { star: 'STAR' }).user, /STAR/);
  });

  test('notice period and salary: never a guess, the real answer once it is written', () => {
    const { system, user } = prompt('What is your notice period?');
    assert.match(user, /beginning with "Let me confirm the exact details and get back to you"/);
    assert.doesNotMatch(system + user, /FACT|3 to 5 bullets/);
    assert.match(prompt('What is your notice period?', { background: `${FACTS} Notice period: 60 days.` }).system, /60 days/);
    assert.equal(questionScope('What is your notice period?', 'Never guess my salary or notice period.').background, false);
  });

  test('selling oneself, and being asked for questions', () => {
    assert.match(prompt('Why should we hire you as a data analyst?').user, /helps data analyst[\s\S]*beginning with "I bring"/);
    assert.match(prompt('Do you have any questions for us?').user, /three good questions/);
  });

  test('prepared points are the user\'s own answer: nothing is added, and the question stays as asked', () => {
    const { user } = prompt('Tell me about your sales experience.', { notes: 'NOTE: sales of a product' });
    assert.match(user, /NOTE[\s\S]*# Question\nTell me about your sales experience\./);
    assert.doesNotMatch(user, /My approach to/);
  });

  test('prepared points about something else are left out: "Java developer" was matched with "first job"', () => {
    const { user } = prompt('Tell me about your experience as a Java developer.', { notes: 'NOTE: junior Unity role' });
    assert.doesNotMatch(user, /NOTE/);
    assert.match(user, /beginning with "My approach to the Java role is"/);
  });

  test('an event is not made out of points about something else, but a story the user wrote is used', () => {
    const q = 'Tell me about a time you had a conflict with a colleague.';
    assert.doesNotMatch(prompt(q, { notes: 'Topic: Git\n- NOTE merge conflict in a scene file' }).user, /NOTE/);
    assert.match(prompt(q, { notes: 'Topic: a conflict with a colleague\n- NOTE we disagreed on deadlines' }).user, /NOTE/);
  });

  test('a cloud model keeps the background and gets the same guide, only where it is needed', () => {
    assert.match(cloudGuide('Have you worked with Kubernetes?', FACTS, 'NOTE: octrees'), /^Begin the answer with "My approach to Kubernetes is"[\s\S]*do not claim to have used/);
    for (const q of ['How does DNS work?', 'Tell me about yourself.', 'Tell me about your Unity experience.']) assert.equal(cloudGuide(q, FACTS, undefined), '', q);
  });

  test('the brief: the job stays, its resume facts go with the background', () => {
    const brief = { material: '<candidate_brief>\nInterview for: Nurse\n\n<resume_facts>\nBRIEFFACT nursing ward\n</resume_facts>\n\n<job_description>\nJOB\n</job_description>\n</candidate_brief>', facts: 'BRIEFFACT nursing ward', instructions: 'WISH' };
    const other = prompt('How does DNS work?', { brief });
    assert.match(other.system, /JOB[\s\S]*WISH/);
    assert.doesNotMatch(other.system, /BRIEFFACT/);
    assert.match(prompt('Tell me about your nursing experience.', { brief }).system, /BRIEFFACT/, 'facts written for this interview count');
  });

  test('knowledge questions get no extra line, and the rules never name what the user is not', () => {
    assert.deepEqual(scopeGuide(questionScope('How does DNS work?', FACTS)), { line: '', opening: '' });
    assert.doesNotMatch(prompt('How does DNS work?').system, /Unity|not my background/i);
  });
});

test('skills are told apart: facts about the user, and how to answer', () => {
  const block = (name, text) => `<active_skill id="${name}" name="${name}">\nwrapper\n\n${text}\n</active_skill>`;
  const { background, skills } = splitBackground([block('my-background', 'FACT'), block('short-bullets', 'BULLETS')].join('\n\n'));
  assert.equal(background, 'FACT');
  assert.equal(skills, 'BULLETS');
  assert.deepEqual(splitBackground('plain text'), { background: '', skills: 'plain text' });
  assert.deepEqual(splitBackground(undefined), { background: '', skills: '' });
});
