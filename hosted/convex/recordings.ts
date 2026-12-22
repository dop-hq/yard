import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { MAX_ATTEMPTS, MAX_LANES, type Recording, recordingValidator } from "./recording";

/** Reject a recording whose parts do not belong together or whose times do not read. */
function check(recording: Recording): void {
  const { wave, lanes, attempts } = recording;
  if (lanes.length > MAX_LANES || attempts.length > MAX_ATTEMPTS) {
    throw new ConvexError(`a recording holds at most ${MAX_LANES} lanes and ${MAX_ATTEMPTS} attempts`);
  }
  const keys = new Set([wave.run_id, ...lanes.map((lane) => lane.key)]);
  if (keys.size !== lanes.length + 1) throw new ConvexError("two lanes share a key");
  const stray = attempts.find((attempt) => !keys.has(attempt.lane));
  if (stray) throw new ConvexError(`the attempt ${stray.step_id}#${stray.attempt} belongs to no lane`);
  const times = [wave, ...lanes, ...attempts.map((a) => ({ started_at: a.started_at, finished_at: a.ended_at }))];
  for (const { started_at, finished_at } of times) {
    const [start, end] = [started_at, finished_at].map((time) => (time === null ? null : Date.parse(time)));
    if (Number.isNaN(start) || Number.isNaN(end)) throw new ConvexError("a time is no ISO 8601 time");
    if (start != null && end != null && end < start) throw new ConvexError("something ends before it starts");
  }
}

async function drop(ctx: MutationCtx, wave: Id<"waves">): Promise<void> {
  const lanes = ctx.db.query("lanes").withIndex("by_wave_and_order", (q) => q.eq("wave", wave));
  for (const lane of await lanes.take(MAX_LANES)) await ctx.db.delete("lanes", lane._id);
  const attempts = ctx.db.query("attempts").withIndex("by_wave_and_started_at", (q) => q.eq("wave", wave));
  for (const attempt of await attempts.take(MAX_ATTEMPTS)) await ctx.db.delete("attempts", attempt._id);
  await ctx.db.delete("waves", wave);
}

const byRunId = (ctx: MutationCtx, run_id: string) =>
  ctx.db
    .query("waves")
    .withIndex("by_run_id", (q) => q.eq("run_id", run_id))
    .unique();

/** Store a recording; one of the same wave is replaced. Only an operator can call it: `npx convex run`. */
export const store = internalMutation({
  args: recordingValidator.fields,
  returns: v.id("waves"),
  handler: async (ctx, recording) => {
    check(recording);
    const old = await byRunId(ctx, recording.wave.run_id);
    if (old) await drop(ctx, old._id);
    const { source, workflow } = recording;
    const wave = await ctx.db.insert("waves", { ...recording.wave, source, workflow });
    for (const lane of recording.lanes) await ctx.db.insert("lanes", { wave, ...lane });
    for (const attempt of recording.attempts) await ctx.db.insert("attempts", { wave, ...attempt });
    return wave;
  },
});

/** Remove a wave with its lanes and attempts. */
export const remove = internalMutation({
  args: { run_id: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { run_id }) => {
    const wave = await byRunId(ctx, run_id);
    if (wave) await drop(ctx, wave._id);
    return wave !== null;
  },
});
