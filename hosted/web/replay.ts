import type { Attempt, Lane, Recording } from "../convex/recording";

// The replay: what a recording looked like at a moment of the wave's own time. Every function here
// is pure; the page owns the clock.

/** How long a replay takes, whatever the wave took. */
export const REPLAY_MS = 120_000;

export type LaneView = Lane & { attempts: Attempt[] };

export interface WaveView {
  /** The moment shown, in ms since the epoch. */
  now: number;
  start: number;
  end: number;
  ended: boolean;
  /** `running` until the wave ended, then the state it was recorded with. */
  status: string;
  lanes: LaneView[];
  /** The attempts of the wave's own steps. */
  steps: Attempt[];
  tokens: number;
  cost_usd: number | null;
  cost_usd_estimated: number | null;
}

type Totals = Pick<Lane, "tokens" | "cost_usd" | "cost_usd_estimated">;

const ms = (iso: string): number => Date.parse(iso);
const add = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);

export function sum(parts: Totals[]): Totals {
  return parts.reduce<Totals>(
    (all, part) => ({
      tokens: all.tokens + part.tokens,
      cost_usd: add(all.cost_usd, part.cost_usd),
      cost_usd_estimated: add(all.cost_usd_estimated, part.cost_usd_estimated),
    }),
    { tokens: 0, cost_usd: null, cost_usd_estimated: null },
  );
}

export const span = ({ wave }: Recording): { start: number; end: number } => ({
  start: ms(wave.started_at),
  end: ms(wave.finished_at),
});

/** How many times faster than the wave the replay runs; a wave shorter than the replay runs as it was. */
export function speed(recording: Recording): number {
  const { start, end } = span(recording);
  return Math.max(1, (end - start) / REPLAY_MS);
}

/** An attempt as it looked at `now`: one that had not ended shows nothing of its end. */
function attemptAt(attempt: Attempt, now: number, ended: boolean): Attempt {
  if (ended || (attempt.ended_at !== null && ms(attempt.ended_at) <= now)) return attempt;
  return {
    ...attempt,
    status: "running",
    ended_at: null,
    tokens: 0,
    cost_usd: null,
    cost_usd_estimated: null,
    findings: null,
    edge: null,
  };
}

function laneAt(lane: Lane, attempts: Attempt[], now: number, ended: boolean): LaneView {
  if (ended || (lane.finished_at !== null && ms(lane.finished_at) <= now)) return { ...lane, attempts };
  const started = lane.started_at !== null && ms(lane.started_at) <= now;
  return {
    ...lane,
    attempts,
    status: started ? "running" : "queued",
    park: null,
    started_at: started ? lane.started_at : null,
    finished_at: null,
    ...sum(attempts),
  };
}

/**
 * The wave at `moment` (ms since the epoch), without anything that happened later: an attempt shows
 * once it started and its result once it ended, a lane's end and the reason it parked show once its
 * run ended, and a pool's lanes show, queued, once the pool started its first one. From the end on,
 * everything shows as it was recorded.
 */
export function waveAt(recording: Recording, moment: number): WaveView {
  const { start, end } = span(recording);
  const now = Math.min(Math.max(moment, start), end);
  const ended = now >= end;
  const byLane = new Map<string, Attempt[]>();
  for (const attempt of recording.attempts) {
    if (!ended && ms(attempt.started_at) > now) continue;
    const list = byLane.get(attempt.lane) ?? [];
    list.push(attemptAt(attempt, now, ended));
    byLane.set(attempt.lane, list);
  }
  const opened = new Set(
    recording.lanes.filter((lane) => lane.started_at !== null && ms(lane.started_at) <= now).map((lane) => lane.pool),
  );
  const lanes = recording.lanes
    .filter((lane) => ended || opened.has(lane.pool))
    .map((lane) => laneAt(lane, byLane.get(lane.key) ?? [], now, ended));
  const steps = byLane.get(recording.wave.run_id) ?? [];
  const status = ended ? recording.wave.status : "running";
  return { now, start, end, ended, status, lanes, steps, ...sum([...lanes, ended ? recording.wave : sum(steps)]) };
}

export interface Clock {
  /** The moment the replay stood at when `since` was read. */
  moment: number;
  /** The page's clock at that time, null while the replay is paused. */
  since: number | null;
}

/** The moment the replay stands at when the page's clock reads `at`. */
export function momentOf(clock: Clock, at: number, rate: number, end: number): number {
  return clock.since === null ? clock.moment : Math.min(end, clock.moment + (at - clock.since) * rate);
}

/** The moment `?at=` names: `end`, or a share of the wave between 0 and 1; null for anything else. */
export function momentFromQuery(value: string | null, start: number, end: number): number | null {
  if (value === "end") return end;
  const share = value === null || value.trim() === "" ? Number.NaN : Number(value);
  return share >= 0 && share <= 1 ? start + share * (end - start) : null;
}
