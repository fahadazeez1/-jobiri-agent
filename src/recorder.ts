/** Clear speech, about 2 MB a minute. The AI voice is made at this rate too. */
export const SAMPLE_RATE = 16_000;

const WAV_HEADER_BYTES = 44;
const SAMPLE_BYTES = 2;

interface Sound {
  /** The first sample, counted from the start of the interview. */
  from: number;
  samples: Int16Array;
}

/**
 * Keeps both voices of a phone call and mixes them into one sound file.
 * The time in the file is the time of the interview, so HR can jump to a flag.
 */
export class CallRecorder {
  private readonly startedAt = Date.now();
  private readonly sounds: Sound[] = [];
  private readonly ends = { ai: 0, candidate: 0 };
  private on = false;

  /** Called when the AI says that the call is recorded. Nothing is kept before that. */
  start(): void {
    this.on = true;
  }

  stop(): void {
    this.on = false;
  }

  /** The AI voice arrives faster than it is heard, so each piece waits for the end of the one before it. */
  add(speaker: 'ai' | 'candidate', samples: Int16Array, now = Date.now()): void {
    if (!this.on || !samples.length) {
      return;
    }
    const from = Math.max(this.ends[speaker], Math.round(((now - this.startedAt) / 1000) * SAMPLE_RATE));
    this.ends[speaker] = from + samples.length;
    this.sounds.push({ from, samples: samples.slice() });
  }

  /** Null when nothing was recorded. What the AI had not said yet when the call ended is cut off. */
  toWav(now = Date.now()): Buffer<ArrayBuffer> | null {
    if (!this.sounds.length) {
      return null;
    }
    const spoken = Math.round(((now - this.startedAt) / 1000) * SAMPLE_RATE);
    const length = Math.min(spoken, Math.max(this.ends.ai, this.ends.candidate));
    // Clamped by hand, because two loud voices together can be too big for 16 bits.
    const mixed = new Int16Array(length);
    for (const { from, samples } of this.sounds) {
      const end = Math.min(length, from + samples.length);
      for (let at = from; at < end; at++) {
        mixed[at] = Math.max(-32_768, Math.min(32_767, (mixed[at] ?? 0) + (samples[at - from] ?? 0)));
      }
    }
    return Buffer.concat([header(length * SAMPLE_BYTES), Buffer.from(mixed.buffer)]);
  }
}

/** The standard header of a WAV file with one channel of 16 bits. */
function header(dataBytes: number): Buffer {
  const bytes = Buffer.alloc(WAV_HEADER_BYTES);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(WAV_HEADER_BYTES - 8 + dataBytes, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(SAMPLE_RATE, 24);
  bytes.writeUInt32LE(SAMPLE_RATE * SAMPLE_BYTES, 28);
  bytes.writeUInt16LE(SAMPLE_BYTES, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(dataBytes, 40);
  return bytes;
}
