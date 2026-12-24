import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import {
  type Attempt,
  attemptFields,
  type Detail,
  detailValidator,
  type Lane,
  MAX_ATTEMPTS,
  MAX_LANES,
  recordingValidator,
} from "./recording";

// How a recording gets in. Only an operator signed in to the project can call these functions;
// `npm run store` does, in parts, because a command line takes about 128 KB at once.

function checkTimes(parts: { started_at: string | null; finished_at: string | null }[]): void {
  for (const { started_at, finished_at } of parts) {
    const [start, end] = [started_at, finished_at].map((time) => (time === null ? null : Date.parse(time)));
    if (Number.isNaN(start) || Number.isNaN(end)) throw new ConvexError("a time is no ISO 8601 time");
    if (start != null && end != null && end < start) throw new ConvexError("something ends before it starts");
  }
}

/** Store attempts and contents of a wave, and refuse one that belongs to none of its lanes. */
async function add(
  ctx: MutationCtx,
  wave: { id: Id<"waves">; run_id: string; lanes: Pick<Lane, "key">[] },
  attempts: Attempt[],
  details: Detail[],
): Promise<void> {
  const keys = new Set([wave.run_id, ...wave.lanes.map((lane) => lane.key)]);
  const stray = [...attempts, ...details].find((part) => !keys.has(part.lane));
  if (stray) throw new ConvexError(`the attempt ${stray.step_id} of ${stray.started_at} belongs to no lane`);
  checkTimes(attempts.map((a) => ({ started_at: a.started_at, finished_at: a.ended_at })));
  for (const attempt of attempts) await ctx.db.insert("attempts", { wave: wave.id, ...attempt });
  for (const detail of details) await ctx.db.insert("details", { wave: wave.id, ...detail });
}

const lanesOf = (ctx: MutationCtx, wave: Id<"waves">) =>
  ctx.db
    .query("lanes")
    .withIndex("by_wave_and_order", (q) => q.eq("wave", wave))
    .take(MAX_LANES);

const attemptsOf = (ctx: MutationCtx, wave: Id<"waves">) =>
  ctx.db
    .query("attempts")
    .withIndex("by_wave_and_started_at", (q) => q.eq("wave", wave))
    .take(MAX_ATTEMPTS + 1);

async function drop(ctx: MutationCtx, wave: Id<"waves">): Promise<void> {
  for (const lane of await lanesOf(ctx, wave)) await ctx.db.delete("lanes", lane._id);
  for (const attempt of await attemptsOf(ctx, wave)) await ctx.db.delete("attempts", attempt._id);
  const details = ctx.db.query("details").withIndex("by_attempt", (q) => q.eq("wave", wave));
  for (const detail of await details.take(MAX_ATTEMPTS)) await ctx.db.delete("details", detail._id);
  await ctx.db.delete("waves", wave);
}

/** The versions of a wave: the one the page shows, and one whose parts are still on their way. */
const byRunId = (ctx: MutationCtx, run_id: string) =>
  ctx.db
    .query("waves")
    .withIndex("by_run_id", (q) => q.eq("run_id", run_id))
    .collect();

/**
 * Store a recording; one of the same wave is replaced. With `more`, parts of it follow through
 * `append`: the page shows the earlier version until the last one arrived, so a store that fails
 * on the way leaves it visible. A version that never got its last part goes with the next store.
 */
export const store = internalMutation({
  args: {
    ...recordingValidator.fields,
    details: v.optional(v.array(detailValidator)),
    more: v.optional(v.boolean()),
  },
  returns: v.id("waves"),
  handler: async (ctx, { wave, source, workflow, lanes, attempts, details = [], more = false }) => {
    if (lanes.length > MAX_LANES || attempts.length > MAX_ATTEMPTS) {
      throw new ConvexError(`a recording holds at most ${MAX_LANES} lanes and ${MAX_ATTEMPTS} attempts`);
    }
    if (new Set([wave.run_id, ...lanes.map((lane) => lane.key)]).size !== lanes.length + 1) {
      throw new ConvexError("two lanes share a key");
    }
    checkTimes([wave, ...lanes]);
    for (const old of await byRunId(ctx, wave.run_id)) {
      if (old.loading || !more) await drop(ctx, old._id);
    }
    const id = await ctx.db.insert("waves", { ...wave, source, workflow, details: details.length > 0, loading: more });
    for (const lane of lanes) await ctx.db.insert("lanes", { wave: id, ...lane });
    await add(ctx, { id, run_id: wave.run_id, lanes }, attempts, details);
    return id;
  },
});

/** Add a part to a recording that `store` announced; the part without `more` is the last. */
export const append = internalMutation({
  args: {
    run_id: v.string(),
    attempts: v.array(v.object(attemptFields)),
    details: v.array(detailValidator),
    more: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, { run_id, attempts, details, more }) => {
    const versions = await byRunId(ctx, run_id);
    const wave = versions.find((one) => one.loading);
    if (!wave) throw new ConvexError(`the wave ${run_id} waits for no part`);
    await add(ctx, { id: wave._id, run_id, lanes: await lanesOf(ctx, wave._id) }, attempts, details);
    if (attempts.length && (await attemptsOf(ctx, wave._id)).length > MAX_ATTEMPTS) {
      throw new ConvexError(`a recording holds at most ${MAX_ATTEMPTS} attempts`);
    }
    await ctx.db.patch("waves", wave._id, { details: wave.details || details.length > 0, loading: more });
    if (!more) {
      for (const old of versions) if (old._id !== wave._id) await drop(ctx, old._id);
    }
    return null;
  },
});

/** Remove a wave with all that belongs to it. */
export const remove = internalMutation({
  args: { run_id: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { run_id }) => {
    const versions = await byRunId(ctx, run_id);
    for (const wave of versions) await drop(ctx, wave._id);
    return versions.length > 0;
  },
});
