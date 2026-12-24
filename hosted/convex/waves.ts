import { v } from "convex/values";
import { query } from "./_generated/server";
import { admit } from "./access";
import { detailValidator, listedValidator, MAX_ATTEMPTS, MAX_LANES, MAX_LISTED, shownValidator } from "./recording";

/**
 * The wave `run_id` names, or the latest one, as the page draws it: the wave's totals for the
 * summary, its lanes in order for the departure board, and the workflow's steps with every attempt
 * in start order for the train graph. Null when there is no such wave, or not all of it yet.
 */
export const show = query({
  args: { run_id: v.optional(v.string()) },
  returns: v.union(shownValidator, v.null()),
  handler: async (ctx, { run_id }) => {
    await admit(ctx);
    const waves = ctx.db.query("waves");
    const found =
      run_id === undefined
        ? await waves.withIndex("by_started_at").order("desc").take(10)
        : await waves.withIndex("by_run_id", (q) => q.eq("run_id", run_id)).collect();
    const wave = found.find((one) => one && !one.loading);
    if (!wave) return null;
    const lanes = await ctx.db
      .query("lanes")
      .withIndex("by_wave_and_order", (q) => q.eq("wave", wave._id))
      .take(MAX_LANES);
    const attempts = await ctx.db
      .query("attempts")
      .withIndex("by_wave_and_started_at", (q) => q.eq("wave", wave._id))
      .take(MAX_ATTEMPTS);
    const { _id, _creationTime, source, workflow, details = false, loading, ...totals } = wave;
    return {
      version: 1 as const,
      source,
      wave: totals,
      workflow,
      lanes: lanes.map(({ _id, _creationTime, wave, ...lane }) => lane),
      attempts: attempts.map(({ _id, _creationTime, wave, ...attempt }) => attempt),
      details,
    };
  },
});

/** The stored waves, the latest first, for the page to choose from. */
export const list = query({
  args: {},
  returns: v.array(listedValidator),
  handler: async (ctx) => {
    await admit(ctx);
    const waves = await ctx.db.query("waves").withIndex("by_started_at").order("desc").take(MAX_LISTED);
    return waves
      .filter((wave) => !wave.loading)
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
  },
  returns: v.union(detailValidator, v.null()),
  handler: async (ctx, { run_id, lane, flow, step_id, started_at }) => {
    await admit(ctx);
    const versions = await ctx.db
      .query("waves")
      .withIndex("by_run_id", (q) => q.eq("run_id", run_id))
      .collect();
    const wave = versions.find((one) => !one.loading);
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
