export interface Limits {
  /** How long to wait for the first word. */
  silenceSeconds: number;
  /** How long the answer may take in total. */
  answerSeconds: number;
  /** Says if these words are a finished answer. Then there is no need to wait for the long pause. */
  isFinished?: (text: string) => Promise<boolean>;
}

export interface Heard {
  text: string;
  reason: 'answered' | 'silent' | 'time-up';
}

const CHECK_MS = 100;
/** The question "is this finished?" is asked early, so its answer is ready when the short pause is over. */
const ASK_AFTER_MS = 500;

/** Words reach us about a second after someone starts to talk. */
const WORDS_DELAY_MS = 1500;

const wordsOf = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/**
 * Collects one spoken answer. Only new words count as talking, because background sounds
 * can go on for the whole call. A finished answer needs a short pause, and others a long one.
 */
export class Listener {
  private readonly pauseMs: number;
  private readonly shortPauseMs: number;
  private finals: string[] = [];
  private interim = '';
  private speaking = false;
  private spokeAt = 0;
  private lastWordAt = 0;
  private askedAbout = '';
  private finishedText = '';
  private open = false;

  constructor(pauseSeconds: number, shortPauseSeconds: number) {
    this.pauseMs = pauseSeconds * 1000;
    this.shortPauseMs = Math.min(pauseSeconds, shortPauseSeconds) * 1000;
  }

  get listening(): boolean {
    return this.open;
  }

  onSpeaking(speaking: boolean): void {
    if (speaking && !this.speaking) {
      this.spokeAt = Date.now();
    }
    this.speaking = speaking;
  }

  onText(text: string, isFinal: boolean): void {
    if (!this.open) {
      return;
    }
    const before = wordsOf(this.text());
    if (isFinal) {
      this.finals.push(text.trim());
      this.interim = '';
    } else {
      this.interim = text.trim();
    }
    if (wordsOf(this.text()) !== before) {
      this.lastWordAt = Date.now();
    }
  }

  async listen(limits: Limits, stop: AbortSignal): Promise<Heard> {
    const startedAt = Date.now();
    this.finals = [];
    this.interim = '';
    // An answer that was cut off never reports its end.
    this.speaking = false;
    this.lastWordAt = startedAt;
    this.askedAbout = '';
    this.finishedText = '';
    this.open = true;
    try {
      return await new Promise<Heard>((resolve) => {
        const check = (): void => {
          this.askIfFinished(limits);
          const reason = stop.aborted ? 'answered' : this.reason(startedAt, limits);
          if (reason) {
            clearInterval(timer);
            resolve({ text: this.text(), reason });
          }
        };
        const timer = setInterval(check, CHECK_MS);
      });
    } finally {
      this.open = false;
    }
  }

  private askIfFinished({ isFinished }: Limits): void {
    const text = this.text();
    if (!isFinished || !text || text === this.askedAbout || Date.now() - this.lastWordAt < ASK_AFTER_MS) {
      return;
    }
    this.askedAbout = text;
    // Without an answer the long pause decides.
    isFinished(text).then((finished) => finished && (this.finishedText = text)).catch(() => undefined);
  }

  private reason(startedAt: number, limits: Limits): Heard['reason'] | null {
    const now = Date.now();
    const text = this.text();
    if (now - startedAt >= limits.answerSeconds * 1000) {
      return text ? 'time-up' : 'silent';
    }
    if (this.speaking && now - this.spokeAt < WORDS_DELAY_MS) {
      return null;
    }
    const quietFor = now - this.lastWordAt;
    if (!text) {
      return quietFor >= limits.silenceSeconds * 1000 ? 'silent' : null;
    }
    const finished = text === this.finishedText && !this.speaking;
    return quietFor >= (finished ? this.shortPauseMs : this.pauseMs) ? 'answered' : null;
  }

  private text(): string {
    return [...this.finals, this.interim].filter(Boolean).join(' ');
  }
}
