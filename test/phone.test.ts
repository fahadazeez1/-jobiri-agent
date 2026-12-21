import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SipCallError } from 'livekit-server-sdk';
import { INTRO_QUESTION, Interviewer, noticeFor, type Thinker } from '../src/interviewer.ts';
import type { Heard } from '../src/listener.ts';
import { callCandidate, type PhoneLine } from '../src/phone.ts';
import type { Interview, PickedUp } from '../src/types.ts';
import { interview, question } from './sample.ts';

const LONG = 'I built the payment service myself and used one unique key for each payout so retries are safe';
const answered = (text: string): Heard => ({ text, reason: 'answered' });
const SILENT: Heard = { text: '', reason: 'silent' };
const HELLO = 'Hello, am I speaking with Priya?';

function byPhone(greeting: string): Interview {
  const data = interview([question('video')]);
  const { video } = data.setup.scripts;
  return {
    ...data, phoneNumber: '+919123456789', phoneTrunk: 'ST_test',
    setup: {
      ...data.setup, calling: { voicemail: 'This is {company}. We will call again.' },
      scripts: { video, phone: { ...video, greeting, questions: [question('phone')] } },
    },
  };
}

/** Marks in "said" when the recording starts. */
const RECORDING = '(recording starts)';

function call(who: PickedUp[], replies: Heard[], greeting = 'Hello, am I speaking with {name}?', recordVideo = true) {
  const data = byPhone(greeting);
  data.setup.recordVideo = recordVideo;
  const said: string[] = [];
  const stop = new AbortController();
  const voice = {
    say: async (text: string) => void said.push(text),
    listen: async () => replies.shift() ?? assert.fail('Listened more often than expected'),
    showQuestion: () => undefined,
    startRecording: () => void said.push(RECORDING),
  };
  const brain: Thinker = {
    whoAnswered: async () => who.shift() ?? assert.fail('Asked who it is too often'),
    kindOf: async () => 'answer', replyTo: async () => null, followUp: async () => null,
  };
  return { said, stop, voice, interviewer: new Interviewer(data, voice, brain, stop.signal) };
}

test('does not record a phone call, or say so, when HR turned it off', async () => {
  const { interviewer, said } = call(['candidate'], [answered('Yes speaking'), answered(LONG), answered(LONG)], undefined, false);
  await interviewer.run();
  assert.deepEqual(said.slice(0, 2), [HELLO, noticeFor(false)]);
});

test('uses the phone script, and records only after the right person answered', async () => {
  const { interviewer, said } = call(['candidate'], [answered('Yes speaking'), answered(LONG), answered(LONG)]);
  await interviewer.run();
  assert.deepEqual(said, [HELLO, RECORDING, noticeFor(true), INTRO_QUESTION.text, 'Question phone?', 'Goodbye Priya.']);
  assert.equal(interviewer.notStarted, null);
  assert.equal(interviewer.answers.length, 2);
  assert.equal(interviewer.reachedGoodbye, true);
});

test('tells a stranger nothing about the interview, and does not call them again', async () => {
  const { interviewer, said } = call(['someone-else'], [answered('Wrong number')]);
  await interviewer.run();
  assert.deepEqual(said, [HELLO, 'Sorry for the trouble. Goodbye.']);
  assert.equal(interviewer.notStarted?.callAgain, false);
});

test('asks who it is first when the greeting has no question', async () => {
  const { interviewer, said } = call(['candidate'], [answered('Yes'), answered(LONG), answered(LONG)], 'Hi {name}, welcome to your interview.');
  await interviewer.run();
  assert.deepEqual(said.slice(0, 4), [HELLO, 'Hi Priya, welcome to your interview.', RECORDING, noticeFor(true)]);
});

test('calls again later when they are busy', async () => {
  const { interviewer } = call(['busy'], [answered('I am driving')]);
  await interviewer.run();
  assert.equal(interviewer.notStarted?.callAgain, true);
  assert.equal(interviewer.answers.length, 0);
});

test('leaves the message that HR wrote on voicemail', async () => {
  const { interviewer, said } = call(['voicemail'], [{ text: 'Please leave a message', reason: 'time-up' }]);
  await interviewer.run();
  assert.equal(said.at(-1), 'This is Acme. We will call again.');
  assert.equal(interviewer.notStarted?.callAgain, true);
});

test('says the greeting again after a plain hello, then starts', async () => {
  const { interviewer, said } = call(['unclear', 'candidate'], [answered('Hello?'), answered('Yes'), answered(LONG), answered(LONG)]);
  await interviewer.run();
  assert.deepEqual(said.slice(0, 4), [HELLO, HELLO, RECORDING, noticeFor(true)]);
});

test('gives up when nobody speaks', async () => {
  const { interviewer, said } = call([], [SILENT, SILENT]);
  await interviewer.run();
  assert.deepEqual(said, [HELLO, HELLO]);
  assert.equal(interviewer.notStarted?.callAgain, true);
});

test('does not count an interview as complete when they hang up in the middle', async () => {
  const { interviewer, stop, voice } = call(['candidate'], []);
  let turn = 0;
  voice.listen = async () => {
    if (++turn === 2) {
      stop.abort();
    }
    return answered('Yes');
  };
  await interviewer.run();
  assert.equal(interviewer.reachedGoodbye, false);
});

test('does not guess who it was when they cut the call during the hello', async () => {
  const { interviewer, stop, voice } = call([], []);
  voice.listen = async () => {
    stop.abort();
    return answered('No');
  };
  await interviewer.run();
  assert.equal(interviewer.notStarted, null);
  assert.equal(interviewer.reachedGoodbye, false);
  assert.equal(interviewer.transcript.at(-1)?.text, 'No');
});

function lineThat(error?: Error) {
  const done: string[] = [];
  const line: PhoneLine = {
    dial: async (trunk, phoneNumber, room, maxSeconds) => {
      done.push(`dial ${trunk} ${phoneNumber} ${room} ${maxSeconds}`);
      if (error) {
        throw error;
      }
    },
    hangUp: async (room) => void done.push(`hang up ${room}`),
  };
  return { line, done };
}
const sipError = (code: number): Error => new SipCallError('twirp', 'failed', 400, 'unavailable', { sip_status_code: String(code), sip_status: 'x' });

test('dials once, with a limit on the length of the call', async () => {
  const { line, done } = lineThat();
  assert.deepEqual(await callCandidate(line, 'ST_test', '+919123456789', 'room', 10), { noAnswer: false });
  assert.deepEqual(done, ['dial ST_test +919123456789 room 900']);
});

test('tells a busy phone from a broken phone line', async () => {
  const busy = lineThat(sipError(486));
  assert.deepEqual(await callCandidate(busy.line, 'ST', '+91', 'room', 10), { problem: 'The line was busy', noAnswer: true });
  assert.equal(busy.done.at(-1), 'hang up room');
  const refused = await callCandidate(lineThat(sipError(403)).line, 'ST', '+91', 'room', 10);
  assert.equal(refused.noAnswer, false);
  assert.match(refused.problem ?? '', /code 403/);
});
