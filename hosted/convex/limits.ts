// What an account may keep and send (ADR-0003). The sums stay inside Convex's Free plan, which holds
// 0.5 GB and moves 1 GB a month in all. A byte that is sent moves up to three times: when it is
// written, and when its wave is read and deleted. What is left is for the pages people open.
//
// A page on a running wave reads again with each change, so it reads the wave in parts (ADR-0006). For
// a change of one attempt that is its lane's attempts, the wave document and the tally: about 12 kB of
// a wave of 214 attempts in 8 lanes, where the whole wave is about 78 kB (tests/live.test.ts). A lane
// that changes, or a new one, reads the wave and its lanes, without the attempts. With a change every
// 15 s, an hour on one page reads about 3 MB, 19 MB if each change read the whole wave.
//
// While nothing of a running wave changes, `follow` sends a sign of life, at most one a minute
// (ADR-0007). It counts the tally it writes anew as sent, about 0.7 kB, and keeps nothing more. A wave
// of 8 hours sends at most 480 of them, when not one step of it ends: about 0.34 MB of the account's
// month (tests/alive.test.ts). A page on that wave reads two documents anew with each, the tally and
// the account's row that `access:me` reads: about 0.19 MB in all. With an attempt open that ended
// without its content, it asks for that one again as well.

const MB = 1_000_000;

/** Convex counts every index as another copy of its table: lanes, attempts and contents have one. */
export const COPIES = 2;
export const WAVE_COPIES = 3; // and waves and tallies have two

export interface Limits {
  stored: number; // at once
  sent: number; // in a calendar month
}
export const OPERATOR: Limits = { stored: 200 * MB, sent: 150 * MB };
export const ACCOUNT: Limits = { stored: 10 * MB, sent: 15 * MB };
/** All accounts but the operator's together. */
export const ACCOUNTS: Limits = { stored: 200 * MB, sent: 60 * MB };

/** The most one wave takes, so one transaction can delete it. */
export const WAVE_BYTES = 14 * MB;
/** What of a followed wave's size its content leaves free, so that lanes, attempts and the end of the
 * wave still arrive when the content is full (ADR-0005). It holds about 3000 attempts, the most a wave
 * has. */
export const METADATA_BYTES = 2 * MB;
export const MAX_WAVES = 500;

export const megabytes = (bytes: number): string => `${Number((bytes / MB).toFixed(1))} MB`;
