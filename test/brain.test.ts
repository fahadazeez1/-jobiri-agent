import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Brain, type Complete } from '../src/brain.ts';
import type { GivenAnswer } from '../src/types.ts';
import { interview, question } from './sample.ts';

const data = interview([question('a'), question('b')]);
const given = (id: string, answer: string): GivenAnswer => ({ question: question(id), askedText: `Question ${id}?`, answer, startsAt: 5 });
const unused: Complete = async () => assert.fail('This model must not be called');
const SKILLS = [{ skillId: 'technical', score: 8, evidence: 'Good' }, { skillId: 'communication', score: 7, evidence: 'Clear' }];

test('scores answers, limits them to 0 to 10, and gives 0 to an empty answer', async () => {
  let sent = '';
  const judge: Complete = async (_, user) => {
    sent = user;
    return '```json\n' + JSON.stringify({
      answers: [{ number: 1, score: 12, note: 'Great' }, { number: 2, score: 9, note: 'Wrong' }], skills: SKILLS, summary: 'Strong.',
    }) + '\n```';
  };
  const scores = await new Brain(data, unused, judge).score([given('a', 'My answer'), given('b', '')], []);
  assert.deepEqual(scores.answers.map(({ score }) => score), [10, 0]);
  assert.ok(sent.includes('Expected a'));
  assert.equal(scores.summary, 'Strong.');
});

test('tries again after a broken or incomplete reply', async () => {
  const replies = ['sorry', JSON.stringify({ answers: [], skills: SKILLS, summary: 'x' }), JSON.stringify({ answers: [{ number: 1, score: '6.54', note: 'Ok' }], skills: SKILLS, summary: 'Fine.' })];
  const scores = await new Brain(data, unused, async () => replies.shift() ?? '').score([given('a', 'My answer')], []);
  assert.equal(scores.answers[0]?.score, 6.5);
});

test('fails instead of inventing a score', async () => {
  await assert.rejects(new Brain(data, unused, async () => 'no').score([given('a', 'My answer')], []), /could not be scored/);
});

test('needs no model when nothing was answered', async () => {
  const scores = await new Brain(data, unused, unused).score([given('a', '')], []);
  assert.equal(scores.skills[0]?.score, 0);
});

test('treats a reply as an answer when the model is down', async () => {
  const brain = new Brain(data, async () => Promise.reject(new Error('down')), unused);
  assert.equal(await brain.kindOf('Q', 'Hm'), 'answer');
  assert.equal(await brain.replyTo('Salary?'), null);
  assert.equal(await brain.followUp('Q', 'A'), null);
});

test('never shows the expected answer to the model that talks to the candidate', async () => {
  const prompts: string[] = [];
  const brain = new Brain(data, async (...parts) => (prompts.push(...parts), '{"text": null}'), unused);
  await brain.replyTo('What should I say?');
  await brain.followUp('Question a?', 'Something');
  assert.ok(!prompts.join().includes('Expected'));
});
