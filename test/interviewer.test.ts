import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INTRO_QUESTION, Interviewer, noticeFor, type Thinker } from '../src/interviewer.ts';
import type { Heard } from '../src/listener.ts';
import type { Interview } from '../src/types.ts';
import { interview, question } from './sample.ts';

const LONG = 'I built the payment service myself and used one unique key for each payout so retries are safe';
const answered = (text: string): Heard => ({ text, reason: 'answered' });
const SILENT: Heard = { text: '', reason: 'silent' };
const INTRO = 'I am Priya from Pune, I studied computer science and I have built two web apps in Java';

/** Every interview starts with the introduction, so it is answered first. */
function setup(data: Interview, replies: Heard[], thinker: Partial<Thinker> = {}) {
  replies.unshift(answered(INTRO));
  const said: string[] = [];
  const shown: number[] = [];
  const stop = new AbortController();
  const voice = {
    say: async (text: string) => void said.push(text),
    listen: async () => replies.shift() ?? assert.fail('Listened more often than expected'),
    showQuestion: (number: number) => void shown.push(number),
  };
  const brain: Thinker = { whoAnswered: async () => 'candidate', kindOf: async () => 'answer', replyTo: async () => null, followUp: async () => null, ...thinker };
  return { said, shown, stop, replies, voice, interviewer: new Interviewer(data, voice, brain, stop.signal) };
}

test('says exactly what HR wrote, in order', async () => {
  const data = interview([question('a', { followUp: 'mine', followUpText: 'Why, {name}?' }), question('b')]);
  const { interviewer, said, shown } = setup(data, [answered(LONG), answered(LONG), answered(LONG)]);
  await interviewer.run();
  assert.deepEqual(said, [
    'Hello Priya, welcome to Acme for the Java Developer role.', noticeFor(true), INTRO_QUESTION.text,
    'Question a?', 'Why, Priya?', 'Question b?', 'Goodbye Priya.',
  ]);
  assert.deepEqual(shown, [1, 2, 3]);
  assert.equal(interviewer.answers[1]?.answer, `${LONG}\n\nFollow-up: Why, Priya?\n${LONG}`);
  assert.equal(interviewer.transcript.filter(({ speaker }) => speaker === 'candidate').length, 4);
});

test('always asks for an introduction first, under its own skill', async () => {
  const { interviewer, said } = setup(interview([question('a')]), [answered(LONG)]);
  await interviewer.run();
  assert.equal(said[2], INTRO_QUESTION.text);
  assert.equal(interviewer.answers[0]?.answer, INTRO);
  assert.equal(interviewer.answers[0]?.question.skillId, 'introduction');
  assert.equal(interviewer.answers.length, 2);
});

test('asks the follow-up that the AI wrote, and none when it has nothing to ask', async () => {
  const data = interview([question('a', { followUp: 'ai' }), question('b', { followUp: 'ai' })]);
  const { interviewer, said } = setup(data, [answered(LONG), answered(LONG), answered(LONG)], {
    followUp: async (asked) => (asked === 'Question a?' ? 'Which key?' : null),
  });
  await interviewer.run();
  assert.deepEqual(said.slice(3, -1), ['Question a?', 'Which key?', 'Question b?']);
});

test('offers to repeat after silence, then moves on', async () => {
  const { interviewer, said } = setup(interview([question('a'), question('b')]), [SILENT, SILENT, answered(LONG)]);
  await interviewer.run();
  assert.deepEqual(said.slice(3, -1), ['Question a?', 'Shall I repeat?', 'Next question.', 'Question b?']);
  assert.equal(interviewer.answers[1]?.answer, '');
});

test('repeats the question, and answers a candidate question with HR words', async () => {
  const kinds = ['repeat', 'question', 'question', 'answer'] as const;
  let turn = 0;
  const { interviewer, said } = setup(
    interview([question('a')]),
    [answered('Repeat please'), answered('What is the salary?'), answered('Are you human?'), answered('No idea')],
    { kindOf: async () => kinds[turn++] ?? 'answer', replyTo: async (text) => (text.includes('salary') ? 'HR will discuss it later.' : null) },
  );
  await interviewer.run();
  assert.deepEqual(said.slice(3, -1), ['Question a?', 'Question a?', 'HR will discuss it later.', 'I will pass it on.']);
  assert.equal(interviewer.answers[1]?.answer, 'No idea');
});

test('keeps an answer that ran out of time, without a follow-up', async () => {
  const data = interview([question('a', { followUp: 'mine', followUpText: 'Why?' }), question('b')]);
  const { interviewer, said } = setup(data, [{ text: LONG, reason: 'time-up' }, answered(LONG)]);
  await interviewer.run();
  assert.deepEqual(said.slice(3, -1), ['Question a?', 'Next question.', 'Question b?']);
  assert.equal(interviewer.answers[1]?.answer, LONG);
});

test('never loops forever', async () => {
  const { interviewer } = setup(interview([question('a')]), Array.from({ length: 5 }, () => answered('Again')), { kindOf: async () => 'repeat' });
  await interviewer.run();
  assert.equal(interviewer.answers[1]?.answer, 'Again');
});

test('stops talking when the candidate ends early, and lists what was skipped', async () => {
  const { interviewer, said, stop, voice } = setup(interview([question('a'), question('b {name}')]), []);
  voice.listen = async () => {
    stop.abort();
    return answered('Half an answer');
  };
  await interviewer.run();
  assert.equal(said.at(-1), INTRO_QUESTION.text);
  assert.equal(interviewer.answers[0]?.answer, 'Half an answer');
  assert.deepEqual(interviewer.skipped().map(({ askedText }) => askedText), ['Question a?', 'Question b Priya?']);
});

test('does not hold unasked questions against the candidate when the planned time is over', async () => {
  const { interviewer, said } = setup(interview([question('a')], 0), []);
  await interviewer.run();
  assert.equal(said.at(-1), 'Goodbye Priya.');
  assert.deepEqual(interviewer.skipped(), []);
});

test('asks again once when the words cannot be an answer, then accepts what it hears', async () => {
  const { interviewer, said } = setup(interview([question('a')]), [answered('Nobody came here'), answered('Nobody came')], { kindOf: async () => 'unrelated' });
  await interviewer.run();
  assert.deepEqual(said.slice(3, -1), ['Question a?', 'Question a?']);
  assert.equal(interviewer.answers[1]?.answer, 'Nobody came');
});
