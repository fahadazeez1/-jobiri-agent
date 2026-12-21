import { inference, llm } from '@livekit/agents';
import type { Complete } from './brain.ts';
import { SAMPLE_RATE } from './recorder.ts';
import { scriptOf } from './script.ts';
import type { Interview, Script } from './types.ts';

/** The speech service accepts a limited number of special words. */
const MAX_KEY_WORDS = 50;

/** Cartesia voices. The keys are the values HR picks in jobiri-web. */
const VOICES: Record<string, string> = {
  asha: '9626c31c-bec5-4cca-baa8-f8ba9e84c8bc',
  ravi: 'a167e0f3-df7e-4d52-a9c3-f949145efdab',
};
const LANGUAGES: Record<string, { listen: string; speak: string }> = {
  English: { listen: 'en-IN', speak: 'en' },
  // People mix Hindi and English, and "multi" understands both.
  Hindi: { listen: 'multi', speak: 'hi' },
};
const ENGLISH = { listen: 'en-IN', speak: 'en' };

/** tellVoicesApart labels every word with its speaker. Names and technical words are given first, so they are heard correctly. */
export function speechToText(interview: Interview, tellVoicesApart: boolean) {
  const { candidateName, company, jobTitle, jobWords = [] } = interview;
  return new inference.STT({
    model: 'deepgram/nova-3', language: (LANGUAGES[scriptOf(interview).language] ?? ENGLISH).listen,
    modelOptions: {
      diarize: tellVoicesApart,
      keyterm: [...new Set([...candidateName.split(/\s+/), ...jobWords, jobTitle, company])].filter(Boolean).slice(0, MAX_KEY_WORDS),
    },
  });
}

export const textToSpeech = ({ language, voice, speed }: Script) =>
  new inference.TTS({
    model: 'cartesia/sonic-3.6', voice: VOICES[voice] ?? VOICES['asha'], language: (LANGUAGES[language] ?? ENGLISH).speak, modelOptions: { speed },
    sampleRate: SAMPLE_RATE,
  });

export function languageModel(model: string, timeoutMs: number): Complete {
  const client = new inference.LLM({ model });
  return async (system, user) => {
    const chatCtx = llm.ChatContext.empty();
    chatCtx.addMessage({ role: 'system', content: system });
    chatCtx.addMessage({ role: 'user', content: user });
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`${model} took too long`)), timeoutMs).unref();
    });
    const { text } = await Promise.race([client.chat({ chatCtx }).collect(), timeout]);
    return text;
  };
}
