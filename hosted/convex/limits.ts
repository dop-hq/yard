// What an account may keep and send (ADR-0003). The sums stay inside Convex's Free plan, which holds
// 0.5 GB and moves 1 GB a month in all. A byte that is sent moves up to three times: when it is
// written, and when its wave is read and deleted. What is left is for the pages people open.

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
