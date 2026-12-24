import { ConvexError, getDocumentSize, type Infer, type Value, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, mutation } from "./_generated/server";
import { signedIn, writer } from "./access";
import { accountOf, arrive, charge, complete, excess, limitsOf, release } from "./accounts";
import { COPIES, megabytes, WAVE_BYTES, WAVE_COPIES } from "./limits";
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

// How a recording gets in, in parts. `store`, `append` and `remove` take the public waves; only somebody
// signed in to the Convex project can call them, as `npm run store` does. `push`, `pushMore` and
// `discard` take the waves of the account that calls them, within its limits (ADR-0003).

type Owner = string | undefined;
const RUN_ID = /^[\w.-]{1,80}$/;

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

/** What documents count against an account. */
const counted = (documents: Record<string, Value>[], copies = COPIES): number =>
  copies * documents.reduce((sum, document) => sum + getDocumentSize(document), 0);

const lanesOf = (ctx: MutationCtx, wave: Id<"waves">) =>
  ctx.db
    .query("lanes")
    .withIndex("by_wave_and_order", (q) => q.eq("wave", wave))
    .take(MAX_LANES);

/** Rows one pass deletes. The wave itself goes last, so a row never outlives it. */
const PASS = 500;

/** Delete up to `PASS` rows of each kind; false while some may be left. */
async function erase(ctx: MutationCtx, wave: Id<"waves">): Promise<boolean> {
  const lanes = await lanesOf(ctx, wave);
  const attempts = await ctx.db
    .query("attempts")
    .withIndex("by_wave_and_started_at", (q) => q.eq("wave", wave))
    .take(PASS);
  const details = await ctx.db
    .query("details")
    .withIndex("by_attempt", (q) => q.eq("wave", wave))
    .take(PASS);
  for (const lane of lanes) await ctx.db.delete("lanes", lane._id);
  for (const attempt of attempts) await ctx.db.delete("attempts", attempt._id);
  for (const detail of details) await ctx.db.delete("details", detail._id);
  if (attempts.length === PASS || details.length === PASS) return false;
  await ctx.db.delete("waves", wave);
  return true;
}

function checkCount(attempts: number, details: number): void {
  if (attempts > MAX_ATTEMPTS || details > MAX_ATTEMPTS) {
    throw new ConvexError(`a recording holds at most ${MAX_ATTEMPTS} attempts, each with one content`);
  }
}

/** The versions of a wave: the one the page shows, and one whose parts are still on their way. */
async function versionsOf(ctx: MutationCtx, owner: Owner, run_id: string): Promise<Doc<"waves">[]> {
  const versions = await ctx.db
    .query("waves")
    .withIndex("by_owner_and_run_id", (q) => q.eq("owner", owner).eq("run_id", run_id))
    .collect();
  return versions.filter((wave) => !wave.retired);
}

/** The waves of an account, the oldest first; read one by one, as far as the caller goes. */
async function* wavesOf(ctx: MutationCtx, user: string): AsyncGenerator<Doc<"waves">> {
  const waves = ctx.db.query("waves").withIndex("by_owner_and_started_at", (q) => q.eq("owner", user));
  for await (const wave of waves) if (!wave.retired) yield wave;
}

/** Take a wave away: hidden and no longer counted at once, and deleted in transactions of their own,
 * because it may be too large for this one. */
async function drop(ctx: MutationCtx, wave: Doc<"waves">): Promise<void> {
  if (wave.owner !== undefined) await release(ctx, wave.owner, wave._id, wave.bytes ?? 0);
  await ctx.db.patch("waves", wave._id, { loading: true, retired: true });
  await ctx.scheduler.runAfter(0, internal.recordings.sweep, { wave: wave._id });
}

export const sweep = internalMutation({
  args: { wave: v.id("waves") },
  returns: v.null(),
  handler: async (ctx, { wave }) => {
    if (!(await ctx.db.get("waves", wave)) || (await erase(ctx, wave))) return null;
    await ctx.scheduler.runAfter(0, internal.recordings.sweep, { wave });
    return null;
  },
});

/** Make room once a wave is complete: drop the account's oldest others until it keeps its quota. */
async function makeRoom(ctx: MutationCtx, user: string, kept: Id<"waves">): Promise<string[]> {
  const over = await excess(ctx, user);
  const dropped: string[] = [];
  if (over.bytes <= 0 && over.waves <= 0) return dropped;
  for await (const wave of wavesOf(ctx, user)) {
    if (wave._id === kept) continue;
    await drop(ctx, wave);
    dropped.push(wave.run_id);
    over.bytes -= wave.bytes ?? 0;
    over.waves -= 1;
    if (over.bytes <= 0 && over.waves <= 0) break;
  }
  return dropped;
}

const firstPart = v.object({
  ...recordingValidator.fields,
  details: v.optional(v.array(detailValidator)),
  more: v.optional(v.boolean()),
});
const laterPart = v.object({
  run_id: v.string(),
  attempts: v.array(v.object(attemptFields)),
  details: v.array(detailValidator),
  more: v.boolean(),
});
/** The run ids of the waves that a complete one took the place of. */
const pushed = v.object({ dropped: v.array(v.string()) });

/** Count a part of a wave against its account, and refuse a wave that outgrows it. */
async function count(ctx: MutationCtx, user: string, held: number, bytes: number): Promise<number> {
  const most = Math.min(WAVE_BYTES, limitsOf(user).stored);
  if (held + bytes > most) throw new ConvexError(`this wave is larger than the ${megabytes(most)} one may take here`);
  await charge(ctx, user, bytes);
  return held + bytes;
}

/**
 * Store a recording; one of the same wave is replaced. With `more`, parts of it follow: the page shows
 * the earlier version until the last one arrived, so a store that fails on the way leaves it visible.
 * A version that never got its last part goes with the next store, and an account has one at a time.
 */
async function first(ctx: MutationCtx, owner: Owner, part: Infer<typeof firstPart>): Promise<string[]> {
  const { wave, source, workflow, lanes, attempts, details = [], more = false } = part;
  if (lanes.length > MAX_LANES) throw new ConvexError(`a recording holds at most ${MAX_LANES} lanes`);
  checkCount(attempts.length, details.length);
  if (new Set([wave.run_id, ...lanes.map((lane) => lane.key)]).size !== lanes.length + 1) {
    throw new ConvexError("two lanes share a key");
  }
  checkTimes([wave, ...lanes]);
  const coming = owner === undefined ? undefined : (await accountOf(ctx, owner)).coming;
  const unfinished = coming && (await ctx.db.get("waves", coming));
  if (unfinished) await drop(ctx, unfinished);
  for (const old of await versionsOf(ctx, owner, wave.run_id)) {
    if (old.loading || !more) await drop(ctx, old);
  }
  const held = more ? { attempts: attempts.length, details: details.length } : undefined;
  const document = { ...wave, source, workflow, details: details.length > 0, loading: more };
  const size = counted([document], WAVE_COPIES) + counted([...lanes, ...attempts, ...details]);
  const bytes = owner === undefined ? undefined : await count(ctx, owner, 0, size);
  const id = await ctx.db.insert("waves", { ...document, owner, bytes, held });
  if (owner !== undefined) await arrive(ctx, owner, id, more);
  for (const lane of lanes) await ctx.db.insert("lanes", { wave: id, ...lane });
  await add(ctx, { id, run_id: wave.run_id, lanes }, attempts, details);
  return owner !== undefined && !more ? makeRoom(ctx, owner, id) : [];
}

/** Add a part to a recording that `first` announced; the part without `more` is the last. */
async function later(ctx: MutationCtx, owner: Owner, part: Infer<typeof laterPart>): Promise<string[]> {
  const { run_id, attempts, details, more } = part;
  const versions = await versionsOf(ctx, owner, run_id);
  const wave = versions.find((one) => one.loading);
  if (!wave) throw new ConvexError(`the wave ${run_id} waits for no part`);
  const before = wave.held ?? { attempts: 0, details: 0 };
  const held = { attempts: before.attempts + attempts.length, details: before.details + details.length };
  checkCount(held.attempts, held.details);
  const size = counted([...attempts, ...details]);
  const bytes = owner === undefined ? undefined : await count(ctx, owner, wave.bytes ?? 0, size);
  await add(ctx, { id: wave._id, run_id, lanes: await lanesOf(ctx, wave._id) }, attempts, details);
  const known = { details: wave.details || details.length > 0, loading: more, bytes };
  await ctx.db.patch("waves", wave._id, { ...known, held: more ? held : undefined });
  if (more) return [];
  if (owner !== undefined) await complete(ctx, owner);
  for (const old of versions) if (old._id !== wave._id) await drop(ctx, old);
  return owner === undefined ? [] : makeRoom(ctx, owner, wave._id);
}

export const store = internalMutation({
  args: firstPart,
  returns: v.null(),
  handler: async (ctx, part) => {
    await first(ctx, undefined, part);
    return null;
  },
});

export const append = internalMutation({
  args: laterPart,
  returns: v.null(),
  handler: async (ctx, part) => {
    await later(ctx, undefined, part);
    return null;
  },
});

/** Remove a public wave with all that belongs to it. */
export const remove = internalMutation({
  args: { run_id: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { run_id }) => {
    const versions = await versionsOf(ctx, undefined, run_id);
    for (const wave of versions) await drop(ctx, wave);
    return versions.length > 0;
  },
});

export const push = mutation({
  args: firstPart,
  returns: pushed,
  handler: async (ctx, part) => {
    const user = await writer(ctx);
    if (!RUN_ID.test(part.wave.run_id)) throw new ConvexError("a run id has at most 80 letters, digits and `_.-`");
    return { dropped: await first(ctx, user, part) };
  },
});

export const pushMore = mutation({
  args: laterPart,
  returns: pushed,
  handler: async (ctx, part) => ({ dropped: await later(ctx, await writer(ctx), part) }),
});

/** Delete waves of the account that calls: the one `run_id` names, or all of them. Whoever once kept
 * waves here may do so, also when the yard no longer admits them. */
export const discard = mutation({
  args: { run_id: v.union(v.string(), v.null()) },
  returns: v.number(),
  handler: async (ctx, { run_id }) => {
    const user = await signedIn(ctx);
    if (user === null) throw new ConvexError("sign in first");
    let removed = 0;
    for await (const wave of run_id === null ? wavesOf(ctx, user) : await versionsOf(ctx, user, run_id)) {
      await drop(ctx, wave);
      if (!wave.loading) removed += 1;
    }
    return removed;
  },
});
