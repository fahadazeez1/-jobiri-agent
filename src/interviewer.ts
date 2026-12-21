import type { Heard, Limits } from './listener.ts';
import { scriptOf } from './script.ts';
import type { GivenAnswer, Interview, PickedUp, Question, ReplyKind, Script, TranscriptLine } from './types.ts';

/** The same sentences as InterviewScriptService.notice in jobiri-web, so the preview stays true. */
export const noticeFor = (recorded: boolean): string =>
  `Before we start: I am an AI interviewer. ${recorded ? 'This interview is recorded. ' : ''}I write down and score your answers for the hiring team.`;

/**
 * Always the first question, before HR's. Same words as INTRO_QUESTION in jobiri-web.
 * Its own skill id, so it adds no average to a rated skill. The AI still hears it when it rates communication.
 */
export const INTRO_QUESTION: Question = {
  id: 'intro',
  text: 'First, please introduce yourself. Tell me about your studies, your work so far, and what you are good at.',
  skillId: 'introduction',
  expected: 'Their name, their studies or work so far, their main skills, and what kind of work they want.',
  followUp: 'none',
  followUpText: '',
  answerSeconds: 90,
};

/** Longer replies without a question mark are always answers, so no time is lost asking the model. */
const SHORT_REPLY_WORDS = 12;
/** Stops endless "please repeat" loops. */
const MAX_SIDE_TURNS = 4;
const MIN_LISTEN_SECONDS = 5;

/** A short reply to "am I speaking with…". A voicemail message runs longer, and is cut off here. */
const PICK_UP_SECONDS = 12;
const PICK_UP_TRIES = 2;
const WHO_IS_IT = 'Hello, am I speaking with {name}?';

/** Why the interview did not start, and what the AI says before it hangs up. */
const NOT_STARTED: Record<Exclude<PickedUp, 'candidate' | 'unclear'>, { problem: string; goodbye: string; callAgain: boolean }> = {
  'someone-else': { problem: 'Someone else answered. Check the phone number', goodbye: 'Sorry for the trouble. Goodbye.', callAgain: false },
  busy: { problem: 'They could not talk now', goodbye: 'No problem. We will contact you again later. Goodbye.', callAgain: true },
  voicemail: { problem: 'Voicemail answered', goodbye: '', callAgain: true },
};

export interface NotStarted {
  problem: string;
  callAgain: boolean;
}

export interface Voice {
  /** Resolves when the candidate has heard everything. */
  say(text: string): Promise<void>;
  listen(limits: Limits): Promise<Heard>;
  showQuestion(number: number, answerSeconds: number): void;
  /** Only for phone calls. The browser records a video interview. */
  startRecording?(): void;
}

export interface Thinker {
  /** Only for phone calls, where anyone can pick up. */
  whoAnswered(greeting: string, reply: string): Promise<PickedUp>;
  kindOf(question: string, reply: string): Promise<ReplyKind>;
  /** Null when HR's instructions do not cover it. */
  replyTo(candidateQuestion: string): Promise<string | null>;
  followUp(question: string, answer: string): Promise<string | null>;
}

interface Reply {
  text: string;
  timeUp: boolean;
}

/** Runs HR's script from the greeting to the closing. It never changes the words HR wrote. */
export class Interviewer {
  readonly answers: GivenAnswer[] = [];
  readonly transcript: TranscriptLine[] = [];
  /** Set when a phone call did not reach the candidate. Then there is nothing to score. */
  notStarted: NotStarted | null = null;
  /** Many people hang up during the goodbye. Their interview is complete. */
  reachedGoodbye = false;
  private readonly interview: Interview;
  private readonly script: Script;
  /** The introduction, then HR's questions. */
  private readonly questions: Question[];
  private readonly voice: Voice;
  private readonly thinker: Thinker;
  private readonly stop: AbortSignal;
  private readonly startedAt = Date.now();
  private ranOutOfTime = false;

  constructor(interview: Interview, voice: Voice, thinker: Thinker, stop: AbortSignal) {
    this.interview = interview;
    this.script = scriptOf(interview);
    this.questions = [INTRO_QUESTION, ...this.script.questions];
    this.voice = voice;
    this.thinker = thinker;
    this.stop = stop;
  }

  elapsedSeconds(): number {
    return Math.round((Date.now() - this.startedAt) / 1000);
  }

  async run(): Promise<void> {
    const byPhone = !!this.interview.phoneNumber;
    if (byPhone) {
      this.notStarted = await this.greetByPhone();
      if (this.notStarted) {
        return;
      }
    } else {
      await this.say(this.script.greeting);
    }
    const { recordVideo, recordScreen } = this.interview.setup;
    if (recordVideo !== false) {
      this.voice.startRecording?.();
    }
    await this.say(noticeFor(recordVideo !== false || (!byPhone && !!recordScreen)));
    const { questions } = this;
    for (const [index, question] of questions.entries()) {
      this.ranOutOfTime = this.secondsLeft() <= 0;
      if (this.stop.aborted || this.ranOutOfTime) {
        break;
      }
      this.voice.showQuestion(index + 1, question.answerSeconds);
      await this.ask(question, index === questions.length - 1);
    }
    this.reachedGoodbye = !this.stop.aborted;
    await this.say(this.script.closing);
  }

  /**
   * Questions the candidate never heard because they chose to end early. They score 0.
   * Questions that did not fit in the planned time are not held against the candidate.
   */
  skipped(): GivenAnswer[] {
    const startsAt = this.elapsedSeconds();
    const left = this.ranOutOfTime ? [] : this.questions.slice(this.answers.length);
    return left.map((question) => ({ question, askedText: this.fill(question.text), answer: '', startsAt }));
  }

  /** Makes sure that the right person is listening before anything about the job is asked. Null means yes. */
  private async greetByPhone(): Promise<NotStarted | null> {
    const { greeting } = this.script;
    // A greeting without a question gets no reply, and can tell a stranger about the job. So it waits for a yes.
    const opening = greeting.includes('?') ? greeting : WHO_IS_IT;
    const blocked = await this.checkWhoAnswered(opening);
    if (!blocked && opening !== greeting) {
      await this.say(greeting);
    }
    return blocked;
  }

  private async checkWhoAnswered(opening: string): Promise<NotStarted | null> {
    let spoke = false;
    for (let attempt = 0; attempt < PICK_UP_TRIES && !this.stop.aborted; attempt++) {
      await this.say(opening);
      // Always the short pause, because silence on the phone sounds like a lost call.
      const { text } = await this.voice.listen({ silenceSeconds: this.script.silenceSeconds, answerSeconds: PICK_UP_SECONDS, isFinished: async () => true });
      if (!text) {
        continue;
      }
      spoke = true;
      this.write('candidate', text);
      if (this.stop.aborted) {
        // They cut the call, so half a sentence must not decide who it was.
        return null;
      }
      const who = await this.thinker.whoAnswered(this.fill(opening), text);
      if (who === 'candidate') {
        return null;
      }
      if (who !== 'unclear') {
        const { problem, goodbye, callAgain } = NOT_STARTED[who];
        await this.say(who === 'voicemail' ? (this.interview.setup.calling?.voicemail ?? '') : goodbye);
        return { problem, callAgain };
      }
    }
    // They said hello twice, so someone is there and listening.
    return spoke || this.stop.aborted ? null : { problem: 'Someone picked up, but nobody spoke', callAgain: true };
  }

  private async ask(question: Question, isLast: boolean): Promise<void> {
    const askedText = this.fill(question.text);
    const given: GivenAnswer = { question, askedText, answer: '', startsAt: this.elapsedSeconds() };
    this.answers.push(given);
    await this.say(askedText);
    let reply = await this.waitForReply(askedText, question.answerSeconds);
    given.answer = reply.text;
    if (reply.text && !reply.timeUp) {
      const followUp = await this.followUpFor(question, askedText, reply.text);
      if (followUp && !this.stop.aborted && this.secondsLeft() > 0) {
        await this.say(followUp);
        reply = await this.waitForReply(followUp, question.answerSeconds);
        given.answer += `\n\nFollow-up: ${followUp}\n${reply.text || 'No answer'}`;
      }
    }
    if ((reply.timeUp || !reply.text) && !isLast) {
      await this.say(this.script.timeUpReply);
    }
  }

  private async followUpFor(question: Question, askedText: string, answer: string): Promise<string | null> {
    if (question.followUp === 'mine') {
      return this.fill(question.followUpText).trim() || null;
    }
    return question.followUp === 'ai' && !this.stop.aborted ? this.thinker.followUp(askedText, answer) : null;
  }

  /** Handles silence, "please repeat" and questions from the candidate, until there is a real answer. */
  private async waitForReply(askedText: string, answerSeconds: number): Promise<Reply> {
    let silences = 0;
    let askedAgain = false;
    const kinds = new Map<string, Promise<ReplyKind>>();
    const kindOf = (text: string): Promise<ReplyKind> => {
      const kind = kinds.get(text) ?? this.thinker.kindOf(askedText, text);
      kinds.set(text, kind);
      return kind;
    };
    for (let turn = 0; !this.stop.aborted; turn++) {
      const heard = await this.voice.listen({
        silenceSeconds: this.script.silenceSeconds,
        answerSeconds: Math.max(MIN_LISTEN_SECONDS, Math.min(answerSeconds, this.secondsLeft())),
        isFinished: async (text) => (await kindOf(text)) !== 'unfinished',
      });
      if (heard.text) {
        this.write('candidate', heard.text);
      }
      if (heard.reason === 'silent') {
        if (++silences > 1 || this.stop.aborted) {
          break;
        }
        await this.say(this.script.silenceReply);
        continue;
      }
      const kind = this.needsThought(heard) && turn < MAX_SIDE_TURNS ? await kindOf(heard.text) : 'answer';
      // Misheard words or someone else in the room. Asked again once, so a real answer is never refused.
      if (kind === 'unrelated' && !askedAgain) {
        askedAgain = true;
        await this.say(askedText);
        continue;
      }
      if (kind === 'answer' || kind === 'unfinished' || kind === 'unrelated') {
        return { text: heard.text, timeUp: heard.reason === 'time-up' };
      }
      if (kind === 'repeat') {
        await this.say(askedText);
      }
      if (kind === 'question') {
        await this.say((await this.thinker.replyTo(heard.text)) ?? this.script.candidateQuestionReply);
      }
    }
    return { text: '', timeUp: false };
  }

  private needsThought({ text, reason }: Heard): boolean {
    return !this.stop.aborted && reason === 'answered' && (text.includes('?') || text.split(/\s+/).length <= SHORT_REPLY_WORDS);
  }

  private async say(text: string): Promise<void> {
    const line = this.fill(text).trim();
    if (!line || this.stop.aborted) {
      return;
    }
    this.write('ai', line);
    await this.voice.say(line);
  }

  private write(speaker: TranscriptLine['speaker'], text: string): void {
    this.transcript.push({ speaker, text, startsAt: this.elapsedSeconds() });
  }

  private secondsLeft(): number {
    return this.script.durationMinutes * 60 - (Date.now() - this.startedAt) / 1000;
  }

  private fill(text: string): string {
    const { candidateName, jobTitle, company } = this.interview;
    return text.replaceAll('{name}', candidateName.split(' ')[0] ?? '').replaceAll('{job}', jobTitle).replaceAll('{company}', company);
  }
}
