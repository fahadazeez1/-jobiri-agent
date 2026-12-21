import { RoomServiceClient, ServerError, SipCallError, SipClient } from 'livekit-server-sdk';
import { settings } from './settings.ts';

/** Our own name for the person on the phone, used to hang up. */
const CANDIDATE = 'candidate-phone';
const RING_SECONDS = 40;
/** Time for hello, goodbye and follow-ups on top of the planned length. A lost call never costs more than this. */
const EXTRA_SECONDS = 5 * 60;

/** Not there, busy, or pressed "decline". Any other code is a problem with the phone line. */
const NOT_REACHED: Record<number, string> = {
  408: 'Nobody answered', 480: 'The phone was off or had no signal', 486: 'The line was busy', 487: 'Nobody answered',
  600: 'The line was busy', 603: 'The call was declined',
};

export interface Dialled {
  /** Missing when the candidate picked up. */
  problem?: string;
  /** True when it makes sense to call again later. */
  noAnswer: boolean;
}

export interface PhoneLine {
  dial(trunk: string, phoneNumber: string, room: string, maxSeconds: number): Promise<void>;
  hangUp(room: string): Promise<void>;
}

/** The same server answers wss:// for calls and https:// for requests. */
const host = (): string => settings.liveKitUrl.replace(/^ws/, 'http');

export const liveKitLine: PhoneLine = {
  dial: async (trunk, phoneNumber, room, maxSeconds) => {
    // Never repeated by itself in another region, because that could ring the same phone twice.
    const client = new SipClient(host(), settings.liveKitKey, settings.liveKitSecret, { failover: false });
    await client.createSipParticipant(trunk, phoneNumber, room, {
      participantIdentity: CANDIDATE, participantName: 'Candidate', waitUntilAnswered: true,
      ringingTimeout: RING_SECONDS, maxCallDuration: maxSeconds, hidePhoneNumber: true,
    });
  },
  hangUp: (room) => new RoomServiceClient(host(), settings.liveKitKey, settings.liveKitSecret).removeParticipant(room, CANDIDATE),
};

/** Rings the candidate, and waits until they pick up or do not. */
export async function callCandidate(line: PhoneLine, trunk: string, phoneNumber: string, room: string, minutes: number): Promise<Dialled> {
  try {
    await line.dial(trunk, phoneNumber, room, minutes * 60 + EXTRA_SECONDS);
    return { noAnswer: false };
  } catch (error) {
    // The phone may still be ringing when only our request ended.
    await hangUp(line, room);
    const reason = reasonFor(error);
    if (reason) {
      return { problem: reason, noAnswer: true };
    }
    console.error('The phone line refused the call', error);
    const code = error instanceof SipCallError && error.sipStatusCode ? ` (code ${error.sipStatusCode})` : '';
    return { problem: `The phone line refused the call${code}. Check the SIP trunk in LiveKit.`, noAnswer: false };
  }
}

/** Nobody stays on the line after the goodbye. The call may be over already, so a failure does not matter. */
export async function hangUp(line: PhoneLine, room: string): Promise<void> {
  await line.hangUp(room).catch(() => undefined);
}

function reasonFor(error: unknown): string | undefined {
  if (error instanceof SipCallError && error.sipStatusCode) {
    return NOT_REACHED[error.sipStatusCode];
  }
  const tooLong = (error instanceof ServerError && error.code === 'deadline_exceeded') || (error instanceof Error && error.name === 'TimeoutError');
  return tooLong ? NOT_REACHED[408] : undefined;
}
