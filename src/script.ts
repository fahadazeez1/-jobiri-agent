import type { Interview, Script } from './types.ts';

/** HR writes one script for video and one for phone. */
export const scriptOf = ({ phoneNumber, setup: { scripts } }: Interview): Script => (phoneNumber && scripts.phone) || scripts.video;
