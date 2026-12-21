import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { Listener, type Heard } from '../src/listener.ts';

const LIMITS = { silenceSeconds: 8, answerSeconds: 30 };
let listener: Listener;
let stop: AbortController;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setInterval', 'Date'] });
  listener = new Listener(3, 1.2);
  stop = new AbortController();
});

const pass = (seconds: number): void => mock.timers.tick(seconds * 1000);

test('waits for a pause, not for the first full stop', async () => {
  const heard = listener.listen(LIMITS, stop.signal);
  listener.onSpeaking(true);
  listener.onText('I built', false);
  pass(2.5);
  listener.onText('I built a service.', true);
  listener.onSpeaking(false);
  pass(2.5);
  listener.onSpeaking(true);
  pass(1);
  listener.onText('It pays merchants.', true);
  pass(3.1);
  assert.deepEqual(await heard, { text: 'I built a service. It pays merchants.', reason: 'answered' });
});

test('does not wait for background sounds when there are no new words', async () => {
  const heard = listener.listen(LIMITS, stop.signal);
  listener.onSpeaking(true);
  listener.onText('My name is Priya.', true);
  pass(3.1);
  assert.equal((await heard).reason, 'answered');
  const quiet = listener.listen(LIMITS, stop.signal);
  listener.onSpeaking(true);
  pass(8.1);
  assert.equal((await quiet).reason, 'silent');
});

test('needs only a short pause after a finished answer', async () => {
  const asked: string[] = [];
  const isFinished = async (text: string): Promise<boolean> => {
    asked.push(text);
    return text.endsWith('language.');
  };
  let heard: Heard | undefined;
  void listener.listen({ ...LIMITS, isFinished }, stop.signal).then((result) => (heard = result));
  const wait = async (seconds: number): Promise<void> => {
    pass(seconds);
    await new Promise((resolve) => setImmediate(resolve));
  };
  listener.onText('Java is a', false);
  await wait(2);
  assert.equal(heard, undefined, 'an unfinished sentence gets the long pause');
  listener.onText('Java is a language.', true);
  await wait(0.6);
  await wait(0.7);
  assert.deepEqual(heard, { text: 'Java is a language.', reason: 'answered' });
  assert.deepEqual(asked, ['Java is a', 'Java is a language.']);
});

test('reports silence', async () => {
  const heard = listener.listen(LIMITS, stop.signal);
  pass(8.1);
  assert.deepEqual(await heard, { text: '', reason: 'silent' });
});

test('cuts off at the time limit and keeps unfinished words', async () => {
  const heard = listener.listen(LIMITS, stop.signal);
  listener.onSpeaking(true);
  listener.onText('First part.', true);
  listener.onText('and then', false);
  pass(30);
  assert.deepEqual(await heard, { text: 'First part. and then', reason: 'time-up' });
  const next = listener.listen(LIMITS, stop.signal);
  pass(8.1);
  assert.equal((await next).reason, 'silent', 'the cut-off answer must not block the next question');
});

test('ignores words that arrive while the AI speaks', async () => {
  listener.onText('late words', true);
  const heard = listener.listen(LIMITS, stop.signal);
  pass(8.1);
  assert.equal((await heard).text, '');
});

test('returns what it has when the interview ends', async () => {
  const heard = listener.listen(LIMITS, stop.signal);
  listener.onText('Half', false);
  stop.abort();
  pass(0.1);
  assert.deepEqual(await heard, { text: 'Half', reason: 'answered' });
});
