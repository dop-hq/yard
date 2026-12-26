// What an account may keep and send (ADR-0003). The sums stay inside Convex's Free plan, which holds
// 0.5 GB and moves 1 GB a month in all. A byte that is sent moves up to three times: when it is
// written, and when its wave is read and deleted. What is left is for the pages people open.
//
// A page on a running wave reads again with each change, so it reads the wave in parts (ADR-0006). For
// a change of one attempt that is its lane's attempts and the wave document twice: about 15 kB of a
// wave of 214 attempts in 8 lanes, where the whole wave is about 78 kB (tests/live.test.ts). A lane
// that changes, or a new one, reads the wave and its lanes, without the attempts. With a change every
// 15 s, an hour on one page reads about 4 MB, 19 MB if each change read the whole wave.

const MB = 1_000_000;

/** Convex counts every index as another copy of its table: lanes, attempts and contents have one. */
export const COPIES = 2;
export const WAVE_COPIES = 3; // and waves have two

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
export const MAX_WAVES = 500;

export const megabytes = (bytes: number): string => `${Number((bytes / MB).toFixed(1))} MB`;
