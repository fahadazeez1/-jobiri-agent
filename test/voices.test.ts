import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VoiceWatch, type SpokenWord } from '../src/voices.ts';

const says = (speakerId: string | null, text: string): SpokenWord[] => text.split(' ').map((word) => ({ text: word, speakerId }));

test('says when someone else spoke, and what was heard', () => {
  const voices = new VoiceWatch();
  voices.onWords(says('S0', 'Java is an object oriented language'), 5);
  voices.onWords([...says('S0', 'and it'), ...says('S1', 'tell them about the JVM')], 12);
  voices.onWords(says('S1', 'and bytecode'), 15);
  voices.onWords(says('S0', 'It runs on the JVM'), 20);
  voices.onWords(says('S2', 'is lunch ready'), 40);
  assert.deepEqual(voices.secondVoices(), [
    { startsAt: 12, text: 'tell them about the JVM and bytecode' }, { startsAt: 40, text: 'is lunch ready' },
  ]);
});

test('ignores one voice, single words and missing labels', () => {
  const voices = new VoiceWatch();
  voices.onWords([...says('S0', 'My name is'), ...says('S1', 'Okay'), ...says(null, 'without a label')], 3);
  assert.deepEqual(voices.secondVoices(), []);
  const unlabelled = new VoiceWatch();
  unlabelled.onWords(says(null, 'nobody is named here'), 3);
  assert.equal(unlabelled.secondVoices(), undefined);
});
