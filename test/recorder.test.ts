import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CallRecorder, SAMPLE_RATE } from '../src/recorder.ts';

const sound = (seconds: number, loud: number): Int16Array => new Int16Array(seconds * SAMPLE_RATE).fill(loud);
const at = (wav: Buffer, seconds: number): number => wav.readInt16LE(44 + Math.round(seconds * SAMPLE_RATE) * 2);

test('keeps nothing before the AI says that the call is recorded', () => {
  const recorder = new CallRecorder();
  recorder.add('candidate', sound(1, 100));
  assert.equal(recorder.toWav(), null);
});

test('puts both voices at their real time and mixes them', () => {
  const start = Date.now();
  const recorder = new CallRecorder();
  recorder.start();
  // Two seconds of the AI arrive at once, and the candidate talks over the end of it.
  recorder.add('ai', sound(1, 1000), start + 1000);
  recorder.add('ai', sound(1, 1000), start + 1010);
  recorder.add('candidate', sound(1, 300), start + 2500);
  const wav = recorder.toWav(start + 10_000);
  assert.ok(wav);
  assert.equal(wav.toString('latin1', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  assert.deepEqual([0.5, 1.5, 2.7, 3.2].map((second) => at(wav, second)), [0, 1000, 1300, 300]);
});

test('cuts what the AI had not said yet, and never overflows', () => {
  const start = Date.now();
  const recorder = new CallRecorder();
  recorder.start();
  recorder.add('ai', sound(10, 30_000), start);
  recorder.add('candidate', sound(1, 30_000), start);
  const wav = recorder.toWav(start + 2000);
  assert.ok(wav);
  assert.ok(Math.abs((wav.length - 44) / 2 / SAMPLE_RATE - 2) < 0.1);
  assert.equal(at(wav, 0.5), 32_767);
});
