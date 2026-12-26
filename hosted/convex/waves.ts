import { v } from "convex/values";
import { type QueryCtx, query } from "./_generated/server";
import { reader } from "./access";
import { attemptFields, detailValidator, listedValidator, MAX_ATTEMPTS, MAX_LANES, MAX_LISTED, shownValidator } from "./recording";

// A signed-in account reads its own waves here, everybody else the public ones; `demo` asks for the
// public ones in either case. A wave of another account is as absent as one that never was. A wave
// that still runs is read in parts, so a change reads what it touched (ADR-0006): `show` for the wave
// and its lanes, `attempts` for one lane and `pulse` for when the last change or sign of life came.

const demo = v.optional(v.boolean());

/** Whether all of a wave is here. */
const shows = (wave: { loading?: boolean }): boolean => !wave.loading;

/** The wave of `run_id` as the visitor may read it. */
async function waveOf(ctx: QueryCtx, run_id: string, demo: boolean | undefined) {
  const owner = demo ? undefined : await reader(ctx);
  const versions = await ctx.db
    .query("waves")
    .withIndex("by_owner_and_run_id", (q) => q.eq("owner", owner).eq("run_id", run_id))
    .collect();
  return versions.find(shows);
}

/** The latest wave of the visitor that is whole, read no further than that. */
async function latest(ctx: QueryCtx, demo: boolean | undefined) {
  const owner = demo ? undefined : await reader(ctx);
  const waves = ctx.db
    .query("waves")
    .withIndex("by_owner_and_started_at", (q) => q.eq("owner", owner))
    .order("desc");
  for await (const wave of waves) if (shows(wave)) return wave;
  return undefined;
}

/**
 * The wave `run_id` names, or the latest one, as the page draws it: the wave's totals for the
 * summary, its lanes in order for the departure board, and the workflow's steps with every attempt
 * in start order for the train graph. A wave that still runs has no attempts here. Null when there is
 * no such wave, or not all of it yet.
 */
export const show = query({
  args: { run_id: v.optional(v.string()), demo },
  returns: v.union(shownValidator, v.null()),
  handler: async (ctx, { run_id, demo }) => {
    const wave = run_id === undefined ? await latest(ctx, demo) : await waveOf(ctx, run_id, demo);
    if (!wave) return null;
    const lanes = await ctx.db
      .query("lanes")
      .withIndex("by_wave_and_order", (q) => q.eq("wave", wave._id))
      .take(MAX_LANES);
    const attempts =
      wave.finished_at === null
        ? []
        : await ctx.db
            .query("attempts")
            .withIndex("by_wave_and_lane_and_started_at", (q) => q.eq("wave", wave._id))
            .take(MAX_ATTEMPTS);
    attempts.sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at) || a._creationTime - b._creationTime);
    const { _id, _creationTime, source, workflow, details = false, ...rest } = wave;
    const { loading, owner: _owner, bytes, held, retired, ...totals } = rest;
    return {
      version: 1 as const,
      source,
      wave: totals,
      workflow,
      lanes: lanes.map(({ _id, _creationTime, wave, ...lane }) => lane),
      attempts: attempts.map(({ _id, _creationTime, wave, content, ...attempt }) => attempt),
      details,
    };
  },
});

/** The attempts of one lane of a wave, or of the wave's own steps under its run id, in start order. */
export const attempts = query({
  args: { run_id: v.string(), lane: v.string(), demo },
  returns: v.array(v.object(attemptFields)),
  handler: async (ctx, { run_id, lane, demo }) => {
    const wave = await waveOf(ctx, run_id, demo);
    if (!wave) return [];
    const found = await ctx.db
      .query("attempts")
      .withIndex("by_wave_and_lane_and_started_at", (q) => q.eq("wave", wave._id).eq("lane", lane))
      .take(MAX_ATTEMPTS);
    return found.map(({ _id, _creationTime, wave, content, ...attempt }) => attempt);
  },
});

/**
 * When the last change or sign of life of a followed wave came, in ms since the epoch; null when the
 * yard does not know. It reads the tally alone, because every sign of life makes it run again.
 */
export const pulse = query({
  args: { run_id: v.string(), demo },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { run_id, demo }) => {
    const owner = demo ? undefined : await reader(ctx);
    if (owner !== undefined) {
      const named = await ctx.db
        .query("tallies")
        .withIndex("by_owner_and_run_id", (q) => q.eq("owner", owner).eq("run_id", run_id))
        .first();
      if (named) return named.arrived ?? null;
    }
    // a tally that names no account yet is found through its wave
    const wave = await waveOf(ctx, run_id, demo);
    if (!wave) return null;
    const tally = await ctx.db
      .query("tallies")
      .withIndex("by_wave", (q) => q.eq("wave", wave._id))
      .unique();
    return tally?.arrived ?? null;
  },
});

/** The stored waves, the latest first, for the page to choose from. */
export const list = query({
  args: {},
  returns: v.array(listedValidator),
  handler: async (ctx) => {
    const owner = await reader(ctx);
    const waves = await ctx.db
      .query("waves")
      .withIndex("by_owner_and_started_at", (q) => q.eq("owner", owner))
      .order("desc")
      .take(MAX_LISTED);
    return waves
      .filter(shows)
      .map(({ run_id, status, started_at, workflow }) => ({ run_id, status, started_at, workflow: workflow.name }));
  },
});

/** What one attempt read and wrote; null when the recording holds no content for it. */
export const detail = query({
  args: {
    run_id: v.string(),
    lane: v.string(),
    flow: v.string(),
    step_id: v.string(),
    started_at: v.string(),
    demo,
  },
  returns: v.union(detailValidator, v.null()),
  handler: async (ctx, { run_id, lane, flow, step_id, started_at, demo }) => {
    const wave = await waveOf(ctx, run_id, demo);
    if (!wave) return null;
    const found = await ctx.db
      .query("details")
      .withIndex("by_attempt", (q) =>
        q.eq("wave", wave._id).eq("lane", lane).eq("flow", flow).eq("step_id", step_id).eq("started_at", started_at),
      )
      .first();
    if (!found) return null;
    const { _id, _creationTime, wave: _wave, ...detail } = found;
    return detail;
  },
});
