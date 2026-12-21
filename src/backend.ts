import { setTimeout as sleep } from 'node:timers/promises';
import { settings } from './settings.ts';
import type { Interview, InterviewReport } from './types.ts';

const TRIES = 4;
const PART_BYTES = 4 * 1024 * 1024;

async function send<Body>(interviewId: string, path: string, init: RequestInit = {}): Promise<Body | null> {
  const response = await fetch(`${settings.backendUrl}/api/agent/interviews/${encodeURIComponent(interviewId)}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init.headers, 'X-Agent-Key': settings.agentKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`The backend answered ${response.status} for ${path || 'the interview'}: ${await response.text()}`);
  }
  return response.status === 204 ? null : ((await response.json()) as Body);
}

export async function loadInterview(interviewId: string): Promise<Interview> {
  const interview = await send<Interview>(interviewId, '');
  if (!interview) {
    throw new Error('The backend sent an empty interview');
  }
  return interview;
}

export async function setStatus(interviewId: string, status: 'live' | 'scoring'): Promise<void> {
  await send(interviewId, '/status', { method: 'PUT', body: JSON.stringify({ status }) });
}

/** Tried several times, because losing the report means losing the whole interview. */
export async function sendReport(interviewId: string, report: InterviewReport): Promise<void> {
  await sendSafely(interviewId, '/result', { method: 'POST', body: JSON.stringify(report) });
}

/** In small parts, because proxies refuse very large requests. The backend ignores a part that it already has. */
export async function sendRecording(interviewId: string, wav: Buffer<ArrayBuffer>): Promise<void> {
  for (let part = 0; part * PART_BYTES < wav.length; part++) {
    const body = wav.subarray(part * PART_BYTES, (part + 1) * PART_BYTES);
    await sendSafely(interviewId, `/recording/${part}`, { method: 'POST', body, headers: { 'Content-Type': 'audio/wav' } });
  }
}

async function sendSafely(interviewId: string, path: string, init: RequestInit): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await send(interviewId, path, init);
      return;
    } catch (error) {
      if (attempt === TRIES) {
        throw error;
      }
      await sleep(attempt * 2000);
    }
  }
}
