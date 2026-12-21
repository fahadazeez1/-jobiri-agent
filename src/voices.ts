import type { SecondVoice } from './types.ts';

export interface SpokenWord {
  text: string;
  speakerId?: string | null;
}

interface Piece {
  speaker: string;
  words: string[];
  startsAt: number;
}

/** One word alone is often a cough or a wrong label, so it does not count. */
const MIN_WORDS = 2;
/** Pieces this close together are one moment. */
const SAME_MOMENT_SECONDS = 5;

/** Finds the moments when someone else spoke. Whoever says the most words overall is the candidate. */
export class VoiceWatch {
  private readonly pieces: Piece[] = [];

  onWords(words: SpokenWord[], startsAt: number): void {
    let last: Piece | undefined;
    for (const { text, speakerId } of words) {
      if (!speakerId) {
        continue;
      }
      if (last?.speaker === speakerId) {
        last.words.push(text);
      } else {
        last = { speaker: speakerId, words: [text], startsAt };
        this.pieces.push(last);
      }
    }
  }

  /** Undefined when the speech service never named a speaker, because then nothing was checked. */
  secondVoices(): SecondVoice[] | undefined {
    if (!this.pieces.length) {
      return undefined;
    }
    const totals = new Map<string, number>();
    this.pieces.forEach(({ speaker, words }) => totals.set(speaker, (totals.get(speaker) ?? 0) + words.length));
    const [candidate] = [...totals].sort((first, second) => second[1] - first[1])[0] ?? [];
    const moments: SecondVoice[] = [];
    for (const { speaker, words, startsAt } of this.pieces) {
      if (speaker === candidate || words.length < MIN_WORDS) {
        continue;
      }
      const before = moments.at(-1);
      if (before && startsAt - before.startsAt <= SAME_MOMENT_SECONDS) {
        before.text += ` ${words.join(' ')}`;
      } else {
        moments.push({ startsAt, text: words.join(' ') });
      }
    }
    return moments;
  }
}
