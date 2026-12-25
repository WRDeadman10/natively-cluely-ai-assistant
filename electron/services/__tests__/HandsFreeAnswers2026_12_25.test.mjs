// When hands-free answers presses What to Answer, and when it must not.
// Platform-free: no branch depends on the operating system.
// Run via: npm run build:electron && node --test electron/services/__tests__/HandsFreeAnswers2026_12_25.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { HandsFreeAnswers, asksSomething, QUIET_MS, UNFINISHED_QUIET_MS, MAX_WAIT_MS, RETRY_MS } =
  createRequire(import.meta.url)('../../../dist-electron/electron/services/handsFreeAnswers.js');

/** The trigger on a hand-wound clock. */
function setup() {
  const s = { now: 100_000, free: true, presses: 0, timer: null };
  const it = new HandsFreeAnswers({
    canPress: () => s.free,
    press: () => { s.presses++; },
    now: () => s.now,
    setTimer: (fn, ms) => (s.timer = { fn, at: s.now + ms }),
    clearTimer: (h) => { if (s.timer === h) s.timer = null; },
  });
  s.wait = (ms) => {
    const end = s.now + ms;
    while (s.timer && s.timer.at <= end) { const t = s.timer; s.now = t.at; s.timer = null; t.fn(); }
    s.now = end;
  };
  s.they = (text, final = true) => it.hear('interviewer', text, final);
  s.me = (text, final = true) => it.hear('user', text, final);
  s.it = it;
  return s;
}

test('reads questions, with or without a question mark', () => {
  for (const q of [
    'Can you hear me okay?', 'And why this role.', 'Thanks for joining. Tell me about yourself.',
    'So how would you design a rate limiter', 'Okay, walk me through your last project.',
    'What draws you to this role? No rush.', 'Where do you see yourself in five years', '¿Por qué este puesto?',
    'Is this service written in Node.js?', 'Was uptime 99.95%?', 'What kind of teams have you led.', 'How many people do you manage.',
  ]) assert.equal(asksSomething(q), true, q);
  for (const s of [
    '', 'Hello, John.', 'Thanks for joining me today.', 'What we do here is build payment systems.',
    'When I joined, the team was small.', 'How we work is pretty flexible.', 'Great.', 'What?',
    'What a great answer.', 'How interesting.', 'What matters to us is ownership.', 'What you did there was great.',
    'Should you have any questions, email me.', 'We use Node.js here.',
  ]) assert.equal(asksSomething(s), false, s);
});

test('one press, after the pause', () => {
  const s = setup();
  s.they('How would you design a rate limiter?');
  s.wait(QUIET_MS - 1);
  assert.equal(s.presses, 0);
  s.wait(1);
  assert.equal(s.presses, 1);
  s.wait(60_000);
  assert.equal(s.presses, 1);
});

test('still talking holds it, and a question split over lines is one question', () => {
  const s = setup();
  s.they('Tell me about a time');
  s.wait(QUIET_MS);
  s.they('you had to', false);
  s.wait(UNFINISHED_QUIET_MS - 1);
  assert.equal(s.presses, 0);
  s.they('you had to disagree with your manager.');
  s.wait(QUIET_MS);
  assert.equal(s.presses, 1);
});

test('statements never press', () => {
  const s = setup();
  s.they('We are a team of twelve.');
  s.wait(60_000);
  assert.equal(s.presses, 0);
});

test('waits for a running answer, but not forever', () => {
  const s = setup();
  s.free = false;
  s.they('What is your notice period?');
  s.wait(QUIET_MS + 3_000);
  assert.equal(s.presses, 0);
  s.free = true;
  s.wait(RETRY_MS);
  assert.equal(s.presses, 1);

  s.free = false;
  s.they('What is your notice period?');
  s.wait(QUIET_MS + MAX_WAIT_MS + RETRY_MS);
  s.free = true;
  s.wait(60_000);
  assert.equal(s.presses, 1, 'an old question is dropped');
});

test('a press before the line is final covers that line, and the next question still counts', () => {
  const s = setup();
  s.they('What is your notice', false);
  s.it.pressed();
  s.wait(500);
  s.they('What is your notice period?');
  s.wait(60_000);
  assert.equal(s.presses, 0);
  s.they('Can you start in March?');
  s.wait(QUIET_MS);
  assert.equal(s.presses, 1);
});

test('the same for a provider that sends no live text', () => {
  const s = setup();
  s.it.pressed();
  s.wait(800);
  s.they('What is your notice period?');
  s.wait(60_000);
  assert.equal(s.presses, 0);
});

test('a line in progress holds a question that already ended', () => {
  const s = setup();
  s.they('Tell me about your last project.');
  s.wait(300);
  s.they('And in particular', false);
  s.wait(1_500);
  assert.equal(s.presses, 0);
  s.they('And in particular, what was your role?');
  s.wait(60_000);
  assert.equal(s.presses, 1);
});

test('the user answering, a press of their own, or the meeting ending drops it', () => {
  const s = setup();
  s.they('What is your notice period?');
  s.me('It is one month from the day that I resign.');
  s.wait(60_000);
  s.they('What is your notice period?');
  s.it.pressed();
  s.wait(60_000);
  s.they('What is your notice period?');
  s.it.reset();
  s.wait(60_000);
  assert.equal(s.presses, 0);
  s.they('What is your notice period?');
  s.me('Good question.');
  s.wait(QUIET_MS);
  assert.equal(s.presses, 1, 'a filler does not count as answering');
});
