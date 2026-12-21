/** The interview setup that HR saved. Same shape as in jobiri-web. */
export interface Question {
  id: string;
  text: string;
  skillId: string;
  expected: string;
  followUp: 'none' | 'mine' | 'ai';
  followUpText: string;
  answerSeconds: number;
}

export interface Script {
  language: string;
  voice: string;
  speed: 'slow' | 'normal' | 'fast';
  durationMinutes: number;
  greeting: string;
  questions: Question[];
  closing: string;
  silenceSeconds: number;
  silenceReply: string;
  timeUpReply: string;
  candidateQuestionReply: string;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
}

export interface JobInfo {
  department: string;
  location: string;
  workMode: string;
  employmentType: string;
  description: string;
  responsibilities: string[];
  requirements: string[];
}

export interface Interview {
  interviewId: string;
  candidateName: string;
  jobTitle: string;
  company: string;
  /** Technical words from the job, so they are heard correctly. */
  jobWords?: string[];
  /** What the AI may tell the candidate. It has no salary, level or experience. */
  jobInfo?: JobInfo;
  setup: {
    scripts: { video: Script; phone?: Script }; calling?: { voicemail: string };
    skills: Skill[]; neverAsk: string; instructions: string; integrityChecks: string[]; recordVideo?: boolean; recordScreen?: boolean;
  };
  /** Both are set only for a phone interview. */
  phoneNumber?: string | null;
  phoneTrunk?: string | null;
}

export interface TranscriptLine {
  speaker: 'ai' | 'candidate';
  text: string;
  /** Seconds since the interview started. */
  startsAt: number;
}

/** One question with everything the candidate said about it, follow-up included. */
export interface GivenAnswer {
  question: Question;
  askedText: string;
  answer: string;
  startsAt: number;
}

export interface ScoredAnswer {
  skillId: string;
  question: string;
  expected: string;
  answer: string;
  note: string;
  score: number;
  startsAt: number;
}

export interface SkillScore {
  skillId: string;
  score: number;
  evidence: string;
}

export interface Scores {
  answers: ScoredAnswer[];
  skills: SkillScore[];
  summary: string;
}

export interface InterviewReport extends Partial<Scores> {
  status: 'completed' | 'interrupted' | 'failed';
  durationSeconds: number;
  transcript: TranscriptLine[];
  /** Moments when someone other than the candidate spoke. Missing when this was not checked. */
  secondVoices?: SecondVoice[];
  problem?: string;
  /** The phone call did not reach the candidate, so the backend may plan another one. */
  noAnswer?: boolean;
}

export interface SecondVoice {
  /** Seconds since the interview started. */
  startsAt: number;
  text: string;
}

/** Who picked up the phone. "unclear" is only a hello, so the greeting is said again. */
export type PickedUp = 'candidate' | 'someone-else' | 'busy' | 'voicemail' | 'unclear';

/** What a reply means. When the model does not know, it counts as an answer. */
export type ReplyKind = 'answer' | 'unfinished' | 'question' | 'repeat' | 'wait' | 'unrelated';
