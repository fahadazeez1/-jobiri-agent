import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The backend reads the same file, so every key is pasted only once. */
const ENV_FILE = fileURLToPath(new URL('../../.env', import.meta.url));
const REQUIRED = ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'AGENT_KEY'];

if (existsSync(ENV_FILE)) {
  process.loadEnvFile(ENV_FILE);
}

const read = (name: string, fallback = ''): string => process.env[name]?.trim() || fallback;

export const settings = {
  /** Must match ConstantExtension in jobiri-backend. */
  agentName: 'jobiri-interviewer',
  backendUrl: read('BACKEND_URL', `http://127.0.0.1:${read('BACKEND_PORT', '8085')}`).replace(/\/+$/, ''),
  /** Where a server can ask if the agent is running. */
  healthAddress: read('AGENT_ADDRESS', '127.0.0.1'),
  healthPort: Number(read('AGENT_PORT', '8089')),
  agentKey: read('AGENT_KEY'),
  liveKitUrl: read('LIVEKIT_URL'),
  liveKitKey: read('LIVEKIT_API_KEY'),
  liveKitSecret: read('LIVEKIT_API_SECRET'),
  /** Understands short replies and writes follow-ups, so it has to be fast. */
  talkModel: read('TALK_MODEL', 'google/gemma-4-31b-it'),
  /** Scores the answers after the call. A stronger model gives better ratings. */
  scoringModel: read('SCORING_MODEL', 'google/gemma-4-31b-it'),
  /** A finished answer is over after this much silence. */
  finishedPauseSeconds: Number(read('FINISHED_PAUSE_SECONDS', '1.2')),
  /** Other answers get more time, because people stop to think. */
  answerPauseSeconds: Number(read('ANSWER_PAUSE_SECONDS', '3')),
};

export const missingSettings = (): string[] => REQUIRED.filter((name) => !read(name));
