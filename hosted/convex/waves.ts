import { v } from "convex/values";
import { query } from "./_generated/server";
import { reader } from "./access";
import { detailValidator, listedValidator, MAX_ATTEMPTS, MAX_LANES, MAX_LISTED, shownValidator } from "./recording";

// A signed-in account reads its own waves here, everybody else the public ones; `demo` asks for the
// public ones in either case. A wave of another account is as absent as one that never was. The page
// draws ended waves only, so one that still runs is left out until it ended (ADR-0005).

const demo = v.optional(v.boolean());

/** Whether all of a wave is here and it has an end. */
const shows = <W extends { loading?: boolean; finished_at: string | null }>(
  wave: W,
): wave is W & { finished_at: string } => !wave.loading && wave.finished_at !== null;

/**
 * The wave `run_id` names, or the latest one, as the page draws it: the wave's totals for the
 * summary, its lanes in order for the departure board, and the workflow's steps with every attempt
 * in start order for the train graph. Null when there is no such wave, or not all of it yet.
 */
export const show = query({
  args: { run_id: v.optional(v.string()), demo },
  returns: v.union(shownValidator, v.null()),
  handler: async (ctx, { run_id, demo }) => {
    const owner = demo ? undefined : await reader(ctx);
    const waves = ctx.db.query("waves");
    const found =
      run_id === undefined
        ? await waves
            .withIndex("by_owner_and_started_at", (q) => q.eq("owner", owner))
            .order("desc")
            .take(10)
        : await waves.withIndex("by_owner_and_run_id", (q) => q.eq("owner", owner).eq("run_id", run_id)).collect();
    const wave = found.find(shows);
    if (!wave) return null;
    const lanes = await ctx.db
      .query("lanes")
      .withIndex("by_wave_and_order", (q) => q.eq("wave", wave._id))
      .take(MAX_LANES);
    const attempts = await ctx.db
      .query("attempts")
      .withIndex("by_wave_and_started_at", (q) => q.eq("wave", wave._id))
      .take(MAX_ATTEMPTS);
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
    const owner = demo ? undefined : await reader(ctx);
    const versions = await ctx.db
      .query("waves")
      .withIndex("by_owner_and_run_id", (q) => q.eq("owner", owner).eq("run_id", run_id))
      .collect();
    const wave = versions.find(shows);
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
