import { v } from "convex/values";
import { query } from "./_generated/server";
import { MAX_ATTEMPTS, MAX_LANES, recordingValidator } from "./recording";

/**
 * The wave `run_id` names, or the latest one, as the page draws it: the wave's totals for the
 * summary, its lanes in order for the departure board, and the workflow's steps with every attempt
 * in start order for the train graph. Null when there is no such wave.
 */
export const show = query({
  args: { run_id: v.optional(v.string()) },
  returns: v.union(recordingValidator, v.null()),
  handler: async (ctx, { run_id }) => {
    const waves = ctx.db.query("waves");
    const wave =
      run_id === undefined
        ? await waves.withIndex("by_started_at").order("desc").first()
        : await waves.withIndex("by_run_id", (q) => q.eq("run_id", run_id)).unique();
    if (!wave) return null;
    const lanes = await ctx.db
      .query("lanes")
      .withIndex("by_wave_and_order", (q) => q.eq("wave", wave._id))
      .take(MAX_LANES);
    const attempts = await ctx.db
      .query("attempts")
      .withIndex("by_wave_and_started_at", (q) => q.eq("wave", wave._id))
      .take(MAX_ATTEMPTS);
    const { _id, _creationTime, source, workflow, ...totals } = wave;
    return {
      version: 1 as const,
      source,
      wave: totals,
      workflow,
      lanes: lanes.map(({ _id, _creationTime, wave, ...lane }) => lane),
      attempts: attempts.map(({ _id, _creationTime, wave, ...attempt }) => attempt),
    };
  },
});
