import { TransformStream } from 'node:stream/web';
import { AutoSubscribe, type JobContext, defineAgent, stt, voice } from '@livekit/agents';
import { type AudioFrame, AudioStream, RoomEvent, type Track, TrackKind } from '@livekit/rtc-node';
import { loadInterview, sendRecording, sendReport, setStatus } from './backend.ts';
import { Brain } from './brain.ts';
import { Interviewer, type Voice } from './interviewer.ts';
import { Listener } from './listener.ts';
import { languageModel, speechToText, textToSpeech } from './models.ts';
import { callCandidate, hangUp, liveKitLine } from './phone.ts';
import { CallRecorder, SAMPLE_RATE } from './recorder.ts';
import { scriptOf } from './script.ts';
import { settings } from './settings.ts';
import type { Interview, InterviewReport } from './types.ts';
import { VoiceWatch } from './voices.ts';

/** These names must match InterviewCallService in jobiri-web. */
const QUESTION = 'jobiri.question';
const ANSWER_SECONDS = 'jobiri.answerSeconds';
const ENDED = 'jobiri.ended';
const END_METHOD = 'end-interview';
const SECOND_VOICE = 'second-voice';

const CANDIDATE_JOIN_MS = 60_000;
const TALK_TIMEOUT_MS = 8000;
const SCORING_TIMEOUT_MS = 60_000;

const { AgentSessionEventTypes: Events } = voice;

/** finished: score it. left: the candidate closed the tab or lost the connection. broken: our own problem. */
type Ending = 'finished' | 'left' | 'broken';

/** The normal events name one speaker for a whole sentence. This also passes on the speaker of every word, and the sound of the AI voice. */
class WordAgent extends voice.Agent {
  private readonly onSentence: (sentence: stt.SpeechData) => void;
  private readonly onVoice: (frame: AudioFrame) => void;

  constructor(onSentence: (sentence: stt.SpeechData) => void, onVoice: (frame: AudioFrame) => void) {
    super({ instructions: 'Run the interview script.' });
    this.onSentence = onSentence;
    this.onVoice = onVoice;
  }

  override async ttsNode(...[text, modelSettings]: Parameters<voice.Agent['ttsNode']>): ReturnType<voice.Agent['ttsNode']> {
    const sound = await voice.Agent.default.ttsNode(this, text, modelSettings);
    return sound && sound.pipeThrough(new TransformStream<AudioFrame, AudioFrame>({
      transform: (frame, next) => {
        this.onVoice(frame);
        next.enqueue(frame);
      },
    }));
  }

  override async sttNode(...[audio, modelSettings]: Parameters<voice.Agent['sttNode']>): ReturnType<voice.Agent['sttNode']> {
    const events = await voice.Agent.default.sttNode(this, audio, modelSettings);
    return events && events.pipeThrough(new TransformStream<stt.SpeechEvent | string, stt.SpeechEvent | string>({
      transform: (event, next) => {
        if (typeof event !== 'string' && event.type === stt.SpeechEventType.FINAL_TRANSCRIPT && event.alternatives?.[0]) {
          this.onSentence(event.alternatives[0]);
        }
        next.enqueue(event);
      },
    }));
  }
}

async function runCall(ctx: JobContext, interview: Interview): Promise<void> {
  const { interviewId, setup } = interview;
  const script = scriptOf(interview);
  const room = ctx.room;
  const stop = new AbortController();
  const ending = { kind: 'finished' as Ending, problem: '' };
  const end = (kind: Ending, problem = ''): void => {
    if (!stop.signal.aborted) {
      Object.assign(ending, { kind, problem });
      stop.abort();
    }
  };

  const session = new voice.AgentSession({
    stt: speechToText(interview, setup.integrityChecks.includes(SECOND_VOICE)),
    tts: textToSpeech(script),
    // The interviewer below decides when an answer is over, and the AI always finishes its sentence.
    turnHandling: { turnDetection: 'manual', interruption: { enabled: false } },
    userAwayTimeout: null,
  });
  const listener = new Listener(settings.answerPauseSeconds, settings.finishedPauseSeconds);
  const voices = new VoiceWatch();
  session.on(Events.UserInputTranscribed, ({ transcript, isFinal }) => listener.onText(transcript, isFinal));
  session.on(Events.UserStateChanged, ({ newState }) => listener.onSpeaking(newState === 'speaking'));
  session.on(Events.Close, ({ reason, error }) => {
    if (!stop.signal.aborted) {
      end(error ? 'broken' : 'left', error ? `The voice service stopped: ${String(error)}` : `The call closed: ${reason}`);
    }
  });
  const left = interview.phoneNumber ? 'The candidate cut the call' : 'The candidate left the call';
  room.on(RoomEvent.ParticipantDisconnected, () => end('left', left));
  room.on(RoomEvent.Disconnected, () => end('left', 'The call was disconnected'));
  if (!room.remoteParticipants.size) {
    end('left', left);
  }
  room.localParticipant?.registerRpcMethod(END_METHOD, async () => {
    end('finished');
    return 'ok';
  });

  await session.start({
    agent: new WordAgent(({ words = [], startTime, endTime }) => {
      if (listener.listening) {
        voices.onWords(words, Math.max(0, Math.round(interviewer.elapsedSeconds() - (endTime - startTime))));
      }
    }, (frame) => recorder.add('ai', frame.data)),
    room,
    inputOptions: { closeOnDisconnect: false },
    record: false,
  });
  await setStatus(interviewId, 'live');

  const stopped = new Promise<void>((resolve) => stop.signal.addEventListener('abort', () => resolve(), { once: true }));
  const call: Voice = {
    say: async (text) => {
      const speech = session.say(text, { allowInterruptions: false });
      await Promise.race([speech.waitForPlayout(), stopped]);
    },
    listen: async (limits) => {
      const heard = await listener.listen(limits, stop.signal);
      if (!stop.signal.aborted) {
        // Late words must not count as the next answer.
        session.clearUserTurn();
      }
      return heard;
    },
    showQuestion: (number, seconds) =>
      void room.localParticipant?.setAttributes({ [QUESTION]: String(number), [ANSWER_SECONDS]: String(seconds) }).catch(() => undefined),
  };
  if (interview.phoneNumber) {
    call.startRecording = () => {
      recorder.start();
      for (const person of room.remoteParticipants.values()) {
        for (const { track } of person.trackPublications.values()) {
          if (track?.kind === TrackKind.KIND_AUDIO) {
            void recordTrack(track, recorder).catch((error: unknown) => console.error('The candidate\'s voice was not recorded', error));
          }
        }
      }
    };
  }
  const brain = new Brain(interview, languageModel(settings.talkModel, TALK_TIMEOUT_MS), languageModel(settings.scoringModel, SCORING_TIMEOUT_MS));
  // Made together, so a moment in the recording is the same moment in the interview.
  const recorder = new CallRecorder();
  const interviewer = new Interviewer(interview, call, brain, stop.signal);
  await interviewer.run().catch((error: unknown) => end('broken', String(error)));
  end('finished');
  const recording = recorder.toWav();
  recorder.stop();
  if (interview.phoneNumber) {
    // Before scoring, so nobody waits on a silent line.
    await hangUp(liveKitLine, interviewId);
  }

  const { transcript, notStarted } = interviewer;
  const durationSeconds = interviewer.elapsedSeconds();
  let report: InterviewReport = { status: 'interrupted', durationSeconds, transcript, problem: ending.problem };
  if (notStarted) {
    report = { ...report, problem: notStarted.problem, noAnswer: notStarted.callAgain };
  } else if (ending.kind === 'finished' || (ending.kind === 'left' && interviewer.reachedGoodbye)) {
    // The browser shows "scoring" as soon as it sees this.
    await room.localParticipant?.setAttributes({ [ENDED]: '1' }).catch(() => undefined);
    await setStatus(interviewId, 'scoring').catch((error: unknown) => console.error('Could not save the status', error));
    const answers = [...interviewer.answers, ...interviewer.skipped()];
    report = await brain.score(answers, transcript).then(
      (scores): InterviewReport => ({ status: 'completed', durationSeconds, transcript, secondVoices: voices.secondVoices(), ...scores }),
      (error: unknown): InterviewReport => {
        console.error(error);
        return { status: 'failed', durationSeconds, transcript, problem: String(error) };
      },
    );
  }
  if (ending.kind === 'broken') {
    report = { ...report, status: 'failed' };
  }
  // Like video, only a finished interview keeps its recording. A lost recording must not lose the scores.
  if (recording && report.status === 'completed') {
    await sendRecording(interviewId, recording).catch((error: unknown) => console.error('The recording was not saved', error));
  }
  await sendReport(interviewId, report);
  await session.close();
}

async function recordTrack(track: Track, recorder: CallRecorder): Promise<void> {
  for await (const frame of new AudioStream(track, { sampleRate: SAMPLE_RATE, numChannels: 1 })) {
    // The frame is complete now, so it began a little earlier.
    recorder.add('candidate', frame.data, Date.now() - (frame.samplesPerChannel / frame.sampleRate) * 1000);
  }
}

async function waitForCandidate(ctx: JobContext): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), CANDIDATE_JOIN_MS)));
  const joined = await Promise.race([ctx.waitForParticipant().then(() => true), late]);
  clearTimeout(timer);
  return joined;
}

async function work(ctx: JobContext): Promise<void> {
  const interviewId = ctx.job.metadata;
  const interview = await loadInterview(interviewId);
  try {
    // The AI only listens. The browser records the video and checks the face.
    await ctx.connect(undefined, AutoSubscribe.AUDIO_ONLY);
    if (interview.phoneNumber) {
      const { problem, noAnswer } = await callCandidate(
        liveKitLine, interview.phoneTrunk ?? '', interview.phoneNumber, interviewId, scriptOf(interview).durationMinutes,
      );
      if (problem) {
        await sendReport(interviewId, { status: noAnswer ? 'interrupted' : 'failed', durationSeconds: 0, transcript: [], problem, noAnswer });
        return;
      }
    }
    if (await waitForCandidate(ctx)) {
      await runCall(ctx, interview);
    } else if (interview.phoneNumber) {
      await sendReport(interviewId, { status: 'interrupted', durationSeconds: 0, transcript: [], problem: 'They hung up at once', noAnswer: true });
    }
  } catch (error) {
    if (interview.phoneNumber) {
      await hangUp(liveKitLine, interviewId);
    }
    console.error(`Interview ${interviewId} stopped`, error);
    await sendReport(interviewId, { status: 'failed', durationSeconds: 0, transcript: [], problem: String(error) });
  }
}

export default defineAgent({
  entry: async (ctx) => {
    const done = work(ctx);
    // The room closes when the candidate leaves. Scoring must still finish.
    ctx.addShutdownCallback(() => done.catch(() => undefined));
    await done;
    ctx.shutdown('interview over');
  },
});
