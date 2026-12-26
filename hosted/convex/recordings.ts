import { ConvexError, getDocumentSize, type Infer, type Value, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, mutation, type QueryCtx, query } from "./_generated/server";
import { signedIn, writer } from "./access";
import { accountOf, added, arrive, charge, complete, excess, limitsOf, release } from "./accounts";
import { COPIES, METADATA_BYTES, megabytes, WAVE_BYTES, WAVE_COPIES } from "./limits";
import {
  type Attempt,
  type AttemptKey,
  attemptFields,
  type Detail,
  detailValidator,
  heldValidator,
  type Lane,
  laneFields,
  MAX_ATTEMPTS,
  MAX_LANES,
  MAX_LISTED,
  recordingValidator,
  source,
  storedWaveFields,
  workflowFields,
} from "./recording";

// How a recording gets in, in parts. `store`, `append` and `remove` take the public waves; only somebody
// signed in to the Convex project can call them, as `npm run store` does. `push`, `pushMore` and
// `discard` take the waves of the account that calls them, within its limits (ADR-0003), and so does
// `change`, which takes a wave piece by piece while it runs (ADR-0005). `alive` says that such a wave
// is followed still while nothing of it changes (ADR-0007).

type Owner = string | undefined;
const RUN_ID = /^[\w.-]{1,80}$/;

function checkTimes(parts: { started_at: string | null; finished_at: string | null }[]): void {
  for (const { started_at, finished_at } of parts) {
    const [start, end] = [started_at, finished_at].map((time) => (time === null ? null : Date.parse(time)));
    if (Number.isNaN(start) || Number.isNaN(end)) throw new ConvexError("a time is no ISO 8601 time");
    if (start != null && end != null && end < start) throw new ConvexError("something ends before it starts");
  }
}

/** An attempt and its content, told apart by one text. */
const named = ({ lane, flow, step_id, started_at }: AttemptKey): string => JSON.stringify([lane, flow, step_id, started_at]);

const attemptAt = async (ctx: QueryCtx, wave: Id<"waves">, key: AttemptKey) =>
  (
    await ctx.db
      .query("attempts")
      .withIndex("by_wave_and_lane_and_started_at", (q) =>
        q.eq("wave", wave).eq("lane", key.lane).eq("started_at", key.started_at),
      )
      .collect()
  ).find((one) => one.flow === key.flow && one.step_id === key.step_id);

/** Store attempts and contents of a wave, and refuse one that belongs to none of its lanes. An attempt
 * says whether its content came, in this part or a later one, so `follow` does not send it again. */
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
  const here = new Set(attempts.map(named));
  const came = new Set(details.map(named));
  for (const attempt of attempts) {
    await ctx.db.insert("attempts", { wave: wave.id, ...attempt, content: came.has(named(attempt)) || undefined });
  }
  for (const detail of details) {
    await ctx.db.insert("details", { wave: wave.id, ...detail });
    if (here.has(named(detail))) continue;
    const earlier = await attemptAt(ctx, wave.id, detail);
    if (earlier && !earlier.content) await ctx.db.patch("attempts", earlier._id, { content: true });
  }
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
    .withIndex("by_wave_and_lane_and_started_at", (q) => q.eq("wave", wave))
    .take(PASS);
  const details = await ctx.db
    .query("details")
    .withIndex("by_attempt", (q) => q.eq("wave", wave))
    .take(PASS);
  for (const lane of lanes) await ctx.db.delete("lanes", lane._id);
  for (const attempt of attempts) await ctx.db.delete("attempts", attempt._id);
  for (const detail of details) await ctx.db.delete("details", detail._id);
  if (attempts.length === PASS || details.length === PASS) return false;
  const tally = await tallyOf(ctx, wave);
  if (tally) await ctx.db.delete("tallies", tally._id);
  await ctx.db.delete("waves", wave);
  return true;
}

function checkCount(attempts: number, details: number): void {
  if (attempts > MAX_ATTEMPTS || details > MAX_ATTEMPTS) {
    throw new ConvexError(`a recording holds at most ${MAX_ATTEMPTS} attempts, each with one content`);
  }
}

const tallyOf = (ctx: QueryCtx, wave: Id<"waves">) =>
  ctx.db
    .query("tallies")
    .withIndex("by_wave", (q) => q.eq("wave", wave))
    .unique();

/** What a wave counts against its account. */
const bytesOf = async (ctx: MutationCtx, wave: Doc<"waves">): Promise<number> =>
  (await tallyOf(ctx, wave._id))?.bytes ?? wave.bytes ?? 0;

/** The versions of a wave: the one the page shows, and one whose parts are still on their way. */
async function versionsOf(ctx: QueryCtx, owner: Owner, run_id: string): Promise<Doc<"waves">[]> {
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
  if (wave.owner !== undefined) await release(ctx, wave.owner, wave._id, await bytesOf(ctx, wave));
  const tally = await tallyOf(ctx, wave._id);
  if (tally) await ctx.db.delete("tallies", tally._id); // so no sign of life reaches it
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
    const bytes = await bytesOf(ctx, wave);
    await drop(ctx, wave);
    dropped.push(wave.run_id);
    over.bytes -= bytes;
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

// ---------------------------------------------------------------- a wave as it changes

/** The next part of a wave's changes: the rows that are new or differ, and the keys of the lanes that
 * went. `head` and `wave` come with the first part, and later when they differ. */
const changes = v.object({
  run_id: v.string(),
  head: v.optional(v.object({ source, workflow: v.object(workflowFields) })),
  wave: v.optional(v.object(storedWaveFields)),
  lanes: v.array(v.object(laneFields)),
  gone: v.array(v.string()),
  attempts: v.array(v.object(attemptFields)),
  details: v.array(detailValidator),
});

/** The bytes a change brings in, and those it adds to what is kept. */
interface Cost {
  sent: number;
  stored: number;
}

/** Count a row that is written, in the place of `old` when there was one. */
function writes(cost: Cost, row: Record<string, Value>, old: Record<string, Value> | null, copies = COPIES): void {
  const size = counted([row], copies);
  cost.sent += size;
  cost.stored += size - (old ? counted([old], copies) : 0);
}

/** A stored row as it was sent. */
function sentRow<D extends Doc<"lanes" | "attempts" | "details">>(doc: D) {
  const { _id, _creationTime, wave, content, ...row } = doc as D & { content?: boolean };
  return row;
}

const detailAt = (ctx: QueryCtx, wave: Id<"waves">, { lane, flow, step_id, started_at }: AttemptKey) =>
  ctx.db
    .query("details")
    .withIndex("by_attempt", (q) =>
      q.eq("wave", wave).eq("lane", lane).eq("flow", flow).eq("step_id", step_id).eq("started_at", started_at),
    )
    .first();

/** What a wave holds and counts, read from its rows the first time it changes. */
async function tally(ctx: MutationCtx, wave: Doc<"waves">) {
  const found = await tallyOf(ctx, wave._id);
  if (found) return found;
  const attempts = await ctx.db
    .query("attempts")
    .withIndex("by_wave_and_lane_and_started_at", (q) => q.eq("wave", wave._id))
    .take(MAX_ATTEMPTS);
  const counts = { attempts: attempts.length, details: wave.details ? attempts.length : 0 };
  await ctx.db.insert("tallies", { wave: wave._id, bytes: wave.bytes ?? 0, ...counts });
  return (await tallyOf(ctx, wave._id)) as Doc<"tallies">;
}

/** The fields of a stored wave that count against its account. */
function counting(wave: Doc<"waves">) {
  const { _id, _creationTime, owner, bytes, held, retired, ...fields } = wave;
  return fields;
}

/** Delete stored contents of a wave until the rows of a change leave it within `most` bytes. */
async function yieldContent(
  ctx: MutationCtx,
  wave: Id<"waves">,
  held: number,
  most: number,
  cost: Cost,
  count: { details: number },
): Promise<void> {
  const stored = () => ctx.db.query("details").withIndex("by_attempt", (q) => q.eq("wave", wave)).first();
  while (held + cost.stored > most) {
    const detail = await stored();
    if (!detail) return;
    cost.stored -= counted([sentRow(detail)]);
    count.details -= 1;
    await ctx.db.delete("details", detail._id);
    const attempt = await attemptAt(ctx, wave, detail);
    if (attempt) await ctx.db.patch("attempts", attempt._id, { content: undefined });
  }
}

/**
 * Take the changes of one wave of the account that calls (ADR-0005). Its first call brings the
 * workflow and makes the wave; without it, a wave the account does not hold is refused. A row
 * replaces the one of the same key, and every row counts as sent each time it comes; so does the whole
 * wave with its workflow when it is written. An attempt that runs again loses its content, so it gets
 * it once more when it ended. Content yields to metadata: a change that adds content stops
 * `METADATA_BYTES` short of the wave's size, and one without it goes up to the whole size. Where rows
 * find no room beside the content that is stored, as after a `push` that filled the wave, content goes.
 */
async function apply(ctx: MutationCtx, user: string, part: Infer<typeof changes>): Promise<string[]> {
  const { run_id, head, wave: row, lanes, gone, attempts, details } = part;
  // it would read the wave and count nothing
  if (!head && !row && [lanes, gone, attempts, details].every((rows) => rows.length === 0)) {
    throw new ConvexError("a change brings nothing");
  }
  if (row && row.run_id !== run_id) throw new ConvexError("the wave of a change has another run id");
  checkCount(attempts.length, details.length);
  if (lanes.length > MAX_LANES || gone.length > MAX_LANES) {
    throw new ConvexError(`a recording holds at most ${MAX_LANES} lanes`);
  }
  checkTimes([...(row ? [row] : []), ...lanes]);
  checkTimes(attempts.map((a) => ({ started_at: a.started_at, finished_at: a.ended_at })));

  const cost: Cost = { sent: 0, stored: 0 };
  const content = details.length > 0;
  let wave = (await versionsOf(ctx, user, run_id)).find((one) => !one.loading);
  if (!wave) {
    if (!head || !row) throw new ConvexError(`your account holds no wave ${run_id}`);
    const document = { ...row, ...head, details: content, loading: false };
    writes(cost, document, null, WAVE_COPIES);
    const id = await ctx.db.insert("waves", { ...document, owner: user, bytes: 0 });
    await ctx.db.insert("tallies", { wave: id, bytes: 0, attempts: 0, details: 0 });
    await added(ctx, user);
    wave = (await ctx.db.get("waves", id)) as Doc<"waves">;
  } else if (row || head || (content && !wave.details)) {
    // a patch writes the wave anew, its workflow included, whatever of it differs: all of it counts
    const update = { ...row, ...head, details: wave.details || content };
    writes(cost, counting({ ...wave, ...update }), counting(wave), WAVE_COPIES);
    await ctx.db.patch("waves", wave._id, update);
  }
  const id = wave._id;
  const held = await tally(ctx, wave);

  const kept = new Map((await lanesOf(ctx, id)).map((lane) => [lane.key, lane]));
  for (const key of gone) {
    cost.sent += counted([{ key }]);
    const lane = kept.get(key);
    if (!lane) continue;
    cost.stored -= counted([sentRow(lane)]);
    await ctx.db.delete("lanes", lane._id);
    kept.delete(key);
  }
  if (new Set(lanes.map((lane) => lane.key)).size !== lanes.length || lanes.some((lane) => lane.key === run_id)) {
    throw new ConvexError("two lanes share a key");
  }
  for (const lane of lanes) {
    const old = kept.get(lane.key);
    writes(cost, lane, old ? sentRow(old) : null);
    if (old) await ctx.db.replace("lanes", old._id, { wave: id, ...lane });
    else await ctx.db.insert("lanes", { wave: id, ...lane });
  }
  const keys = new Set([run_id, ...kept.keys(), ...lanes.map((lane) => lane.key)]);
  if (keys.size > MAX_LANES + 1) throw new ConvexError(`a recording holds at most ${MAX_LANES} lanes`);

  const count = { attempts: held.attempts, details: held.details };
  const stray = [...attempts, ...details].find((one) => !keys.has(one.lane));
  if (stray) throw new ConvexError(`the attempt ${stray.step_id} of ${stray.started_at} belongs to no lane`);
  const withContent = new Set(details.map(named));
  for (const attempt of attempts) {
    const old = await attemptAt(ctx, id, attempt);
    writes(cost, attempt, old ? sentRow(old) : null);
    let came = old?.content || withContent.has(named(attempt));
    if (old && old.ended_at !== null && attempt.ended_at === null) {
      const stale = await detailAt(ctx, id, attempt);
      if (stale) {
        cost.stored -= counted([sentRow(stale)]);
        count.details -= 1;
        await ctx.db.delete("details", stale._id);
      }
      came = false;
    }
    const next = { wave: id, ...attempt, content: came || undefined };
    if (old) await ctx.db.replace("attempts", old._id, next);
    else {
      count.attempts += 1;
      await ctx.db.insert("attempts", next);
    }
  }
  const rows = cost.stored;
  for (const detail of details) {
    const attempt = await attemptAt(ctx, id, detail);
    if (!attempt) throw new ConvexError(`the content of ${detail.step_id} of ${detail.started_at} has no attempt`);
    if (!attempt.content) await ctx.db.patch("attempts", attempt._id, { content: true });
    const old = await detailAt(ctx, id, detail);
    writes(cost, detail, old ? sentRow(old) : null);
    if (old) await ctx.db.replace("details", old._id, { wave: id, ...detail });
    else {
      count.details += 1;
      await ctx.db.insert("details", { wave: id, ...detail });
    }
  }
  checkCount(count.attempts, count.details);

  const most = Math.min(WAVE_BYTES, limitsOf(user).stored);
  // `follow` looks for "larger than" in a refusal, and sends the same rows again without content
  if (cost.stored > rows && held.bytes + cost.stored > most - METADATA_BYTES) {
    const room = megabytes(most - METADATA_BYTES);
    throw new ConvexError(`this wave is larger than the ${room} one may take here with its content`);
  }
  await yieldContent(ctx, id, held.bytes, most, cost, count);
  const bytes = held.bytes + cost.stored;
  if (bytes > most) throw new ConvexError(`this wave is larger than the ${megabytes(most)} one may take here`);
  await charge(ctx, user, cost.sent, cost.stored);
  await ctx.db.patch("tallies", held._id, { bytes, ...count, arrived: Date.now(), owner: user, run_id });
  return cost.stored > 0 ? makeRoom(ctx, user, id) : [];
}

export const change = mutation({
  args: changes,
  returns: pushed,
  handler: async (ctx, part) => {
    const user = await writer(ctx);
    if (!RUN_ID.test(part.run_id)) throw new ConvexError("a run id has at most 80 letters, digits and `_.-`");
    return { dropped: await apply(ctx, user, part) };
  },
});

/**
 * `follow` runs and sees the wave's scheduler alive, and sent nothing of the wave for a while
 * (ADR-0007). It reads and writes the wave's tally alone, whatever the wave holds, and counts the tally
 * it writes anew. A wave the account does not hold has none, so nothing happens.
 */
export const alive = mutation({
  args: { run_id: v.string() },
  returns: v.null(),
  handler: async (ctx, { run_id }) => {
    const user = await writer(ctx);
    const found = await ctx.db
      .query("tallies")
      .withIndex("by_owner_and_run_id", (q) => q.eq("owner", user).eq("run_id", run_id))
      .first();
    if (!found) return null;
    const { _id, _creationTime, ...tally } = found;
    const next = { ...tally, arrived: Date.now() };
    await charge(ctx, user, counted([next], WAVE_COPIES), 0);
    await ctx.db.patch("tallies", _id, { arrived: next.arrived });
    return null;
  },
});

/** What the account that calls holds of a wave, without its content; null when it holds none. */
export const held = query({
  args: { run_id: v.string() },
  returns: v.union(heldValidator, v.null()),
  handler: async (ctx, { run_id }) => {
    const user = await writer(ctx);
    const wave = (await versionsOf(ctx, user, run_id)).find((one) => !one.loading);
    if (!wave) return null;
    const lanes = await ctx.db
      .query("lanes")
      .withIndex("by_wave_and_order", (q) => q.eq("wave", wave._id))
      .take(MAX_LANES);
    const attempts = await ctx.db
      .query("attempts")
      .withIndex("by_wave_and_lane_and_started_at", (q) => q.eq("wave", wave._id))
      .take(MAX_ATTEMPTS);
    const { source, workflow, details, loading, ...row } = counting(wave);
    return {
      wave: row,
      source,
      workflow,
      lanes: lanes.map(sentRow),
      attempts: attempts.map(sentRow),
      content: attempts
        .filter((one) => one.content)
        .map(({ lane, flow, step_id, started_at }) => ({ lane, flow, step_id, started_at })),
    };
  },
});

/** The run ids of the account's waves that have no end yet, among its latest ones. */
export const unfinished = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const user = await writer(ctx);
    const waves = await ctx.db
      .query("waves")
      .withIndex("by_owner_and_started_at", (q) => q.eq("owner", user))
      .order("desc")
      .take(MAX_LISTED);
    return waves.filter((wave) => !wave.loading && wave.finished_at === null).map((wave) => wave.run_id);
  },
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
