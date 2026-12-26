// A running wave as `dop-yard follow` sends it: the changes `recordings:change` takes, what they count
// against the account, and whose wave they may change (ADR-0005).

import { convexTest } from "convex-test";
import { getDocumentSize } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { ACCOUNTS, COPIES, WAVE_COPIES } from "../convex/limits";
import type { Attempt, Detail, Lane, Recording } from "../convex/recording";
import schema from "../convex/schema";
import demo from "../demo/recording.json";
import followed from "./fixtures/follow.json";

const modules = import.meta.glob("../convex/**/*.*s");
const { details, ...recording } = demo as Recording & { details: Detail[] };
const RUN = "followed";
const START = "2026-12-24T10:00:00.000000Z";
const END = "2026-12-24T11:00:00.000000Z";

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-24T12:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const yard = () => convexTest({ schema, modules });
type Yard = ReturnType<typeof yard>;
type As = Pick<Yard, "mutation" | "query">;
const as = (t: Yard, subject: string, client_id = "client_1") => t.withIdentity({ subject, client_id });
const settle = (t: Yard) => t.finishAllScheduledFunctions(vi.runAllTimers);

const totals = { tokens: 0, cost_usd: null, cost_usd_estimated: null };
const head = { source: "recorded" as const, workflow: recording.workflow };
const running = (run_id = RUN) => ({ run_id, status: "running", started_at: START, finished_at: null, ...totals });
const ended = (run_id = RUN) => ({ ...running(run_id), status: "completed", finished_at: END });
const part = (run_id = RUN) => ({ run_id, lanes: [] as Lane[], gone: [] as string[], attempts: [] as Attempt[], details: [] as Detail[] });
const begin = (run_id = RUN) => ({ ...part(run_id), head, wave: running(run_id) });

const lane: Lane = {
  key: "lane-1",
  label: "T-1",
  tasks: ["T-1"],
  order: 1,
  pool: "wave/lanes",
  earlier: false,
  status: "running",
  park: null,
  started_at: START,
  finished_at: null,
  ...totals,
};
const attempt: Attempt = {
  lane: "lane-1",
  flow: "unit",
  step_id: "implement",
  node_type: "agent",
  attempt: 1,
  status: "running",
  started_at: START,
  ended_at: null,
  runner: "claude:sonnet",
  ...totals,
  findings: null,
  edge: null,
};
const done: Attempt = { ...attempt, status: "completed", ended_at: END, tokens: 5 };
const content = (text = "what it read"): Detail => ({
  lane: "lane-1",
  flow: "unit",
  step_id: "implement",
  started_at: START,
  input_kind: "prompt",
  input: text,
  error: null,
  exit_code: 0,
  outputs: [],
  session: [],
  left_out: 0,
});
const KB_900 = "x".repeat(900_000);

/** What the database holds, and what is counted for it. */
const usage = (t: Yard, user = "user_ann") =>
  t.run(async (ctx) => {
    const [accounts, waves, tallies, lanes, attempts, contents] = await Promise.all(
      (["accounts", "waves", "tallies", "lanes", "attempts", "details"] as const).map((table) => ctx.db.query(table).collect()),
    );
    const account = (accounts as { user: string; stored: number; sent: number; waves: number }[]).find((a) => a.user === user);
    return { account, waves, tallies, lanes, attempts, details: contents, total: await ctx.db.query("totals").first() };
  });

/** What a row counts, as it was sent. */
const size = (row: object, copies = COPIES) => copies * getDocumentSize(row as Record<string, string>);

async function kept(t: Yard) {
  const now = await usage(t);
  const rows = [...(now.lanes ?? []), ...(now.attempts ?? []), ...(now.details ?? [])] as Record<string, unknown>[];
  const waves = (now.waves ?? []) as Record<string, unknown>[];
  const strip = ({ _id, _creationTime, wave, content, owner, bytes, held, retired, ...row }: Record<string, unknown>) => row;
  return waves.reduce((sum, one) => sum + size(strip(one), WAVE_COPIES), 0) + rows.reduce((sum, one) => sum + size(strip(one)), 0);
}

test("a running wave takes its changes, and the page shows it while it runs and ended", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.change, begin());
  await ann.mutation(api.recordings.change, { ...part(), lanes: [lane], attempts: [attempt] });
  const key = { run_id: RUN, lane: "lane-1", flow: "unit", step_id: "implement", started_at: START };
  expect(await ann.query(api.waves.show, { run_id: RUN })).toMatchObject({ wave: running(), lanes: [lane], attempts: [] });
  expect(await ann.query(api.waves.attempts, { run_id: RUN, lane: "lane-1" })).toEqual([attempt]);
  expect(await ann.query(api.waves.list, {})).toMatchObject([{ run_id: RUN, status: "running" }]);
  expect(await ann.query(api.recordings.unfinished, {})).toEqual([RUN]);
  expect(await ann.query(api.recordings.held, { run_id: RUN })).toEqual({
    ...head,
    wave: running(),
    lanes: [lane],
    attempts: [attempt],
    content: [],
  });

  const finished = { ...lane, status: "ok", finished_at: END, tokens: 5 };
  await ann.mutation(api.recordings.change, { ...part(), attempts: [done], details: [content()] });
  expect((await ann.query(api.waves.detail, key))?.input).toBe("what it read");
  expect((await ann.query(api.recordings.held, { run_id: RUN }))?.content).toEqual([
    { lane: "lane-1", flow: "unit", step_id: "implement", started_at: START },
  ]);
  await ann.mutation(api.recordings.change, { ...part(), lanes: [finished], wave: ended() });
  const shown = await ann.query(api.waves.show, {});
  expect(shown).toMatchObject({ wave: ended(), lanes: [finished], attempts: [done], details: true });
  expect((await ann.query(api.waves.detail, key))?.input).toBe("what it read");
  expect(await ann.query(api.recordings.unfinished, {})).toEqual([]);
  expect((await usage(t)).attempts).toHaveLength(1);
  expect((await usage(t)).lanes).toHaveLength(1);
});

// what `follow` relies on for a resume that no look saw run: `waves:list` names the ended wave that
// `recordings:unfinished` leaves out, and a change takes it from one end to the next
test("a wave that was sent as interrupted is listed as that, and takes the end a resume gave it", async () => {
  const ann = as(yard(), "user_ann");
  await ann.mutation(api.recordings.change, begin());
  const stopped = { ...ended(), status: "interrupted" };
  const attempts = [{ ...done, status: "interrupted" as const }];
  await ann.mutation(api.recordings.change, { ...part(), lanes: [lane], attempts, details: [content()], wave: stopped });
  expect(await ann.query(api.recordings.unfinished, {})).toEqual([]);
  expect(await ann.query(api.waves.list, {})).toMatchObject([{ run_id: RUN, status: "interrupted" }]);

  const resumed = { ...part(), attempts: [done], details: [content("what the resume read")], wave: ended() };
  await ann.mutation(api.recordings.change, resumed);
  expect(await ann.query(api.recordings.held, { run_id: RUN })).toMatchObject({ wave: ended(), attempts: [done] });
  const { lane: key, flow, step_id, started_at } = done;
  const opened = await ann.query(api.waves.detail, { run_id: RUN, lane: key, flow, step_id, started_at });
  expect(opened?.input).toBe("what the resume read");
});

test("a lane that went leaves, and an attempt that runs again loses its content", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const queued = { ...lane, key: "unit:wave/lanes:T-1", status: "queued", started_at: null };
  await ann.mutation(api.recordings.change, { ...begin(), lanes: [queued] });
  await ann.mutation(api.recordings.change, { ...part(), lanes: [lane], gone: [queued.key, "never"], attempts: [done], details: [content()] });
  expect((await ann.query(api.recordings.held, { run_id: RUN }))?.lanes).toEqual([lane]);

  await ann.mutation(api.recordings.change, { ...part(), attempts: [attempt] });
  expect((await ann.query(api.recordings.held, { run_id: RUN }))?.content).toEqual([]);
  expect((await usage(t)).details).toEqual([]);
  expect((await usage(t)).account?.stored).toBe(await kept(t));

  await ann.mutation(api.recordings.change, { ...part(), attempts: [done] });
  await ann.mutation(api.recordings.change, { ...part(), details: [content("late")] }); // content after its attempt
  expect((await ann.query(api.recordings.held, { run_id: RUN }))?.content).toHaveLength(1);
  expect((await usage(t)).account?.stored).toBe(await kept(t));
});

test("a change counts what it sends, and keeps what it adds", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.change, begin());
  const start = await usage(t);
  expect(start.account).toMatchObject({ waves: 1, sent: start.account?.stored });
  await ann.mutation(api.recordings.change, { ...part(), lanes: [lane], attempts: [attempt] });
  const one = await usage(t);
  expect((one.account?.sent ?? 0) - (start.account?.sent ?? 0)).toBe(size(lane) + size(attempt));
  await ann.mutation(api.recordings.change, { ...part(), attempts: [done] });
  const two = await usage(t);
  expect((two.account?.sent ?? 0) - (one.account?.sent ?? 0)).toBe(size(done));
  expect((two.account?.stored ?? 0) - (one.account?.stored ?? 0)).toBe(size(done) - size(attempt));
  await ann.mutation(api.recordings.change, { ...part(), attempts: [done] }); // sent again, kept once
  expect((await usage(t)).account?.stored).toBe(two.account?.stored);
  expect((await usage(t)).account?.sent).toBe((two.account?.sent ?? 0) + size(done));
  await ann.mutation(api.recordings.change, { ...part(), wave: ended() });
  const last = await usage(t);
  expect(last.account?.stored).toBe(await kept(t));
  expect(last.total?.stored).toBe(last.account?.stored);
  expect(last.total).toMatchObject({ sent: last.account?.sent });
  // the wave itself is rewritten only when it differs: the running tally stands apart
  expect(last.tallies).toMatchObject([{ bytes: last.account?.stored, attempts: 1, details: 0 }]);

  expect(await ann.mutation(api.recordings.discard, { run_id: RUN })).toBe(1);
  await settle(t);
  const empty = await usage(t);
  expect(empty).toMatchObject({ account: { stored: 0, waves: 0, sent: last.account?.sent }, total: { stored: 0 } });
  expect([empty.waves, empty.tallies, empty.lanes, empty.attempts, empty.details]).toEqual([[], [], [], [], []]);
});

test("a change that rewrites the wave counts the workflow that is written with it", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const name = "w".repeat(100_000);
  await ann.mutation(api.recordings.change, { ...begin(), head: { ...head, workflow: { ...head.workflow, name } } });
  const sent = async () => (await usage(t)).account?.sent ?? 0;
  for (const change of [
    { ...part(), wave: running() }, // even a wave that says nothing new
    { ...part(), lanes: [lane], attempts: [done], details: [content()] }, // the first content is noted on it
  ]) {
    const before = await sent();
    await ann.mutation(api.recordings.change, change);
    expect((await sent()) - before).toBeGreaterThan(size({ name }, WAVE_COPIES));
  }
  expect((await usage(t)).account?.stored).toBe(await kept(t));
});

test("a change that brings nothing is refused", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.change, begin());
  const before = await usage(t);
  await expect(ann.mutation(api.recordings.change, part())).rejects.toThrow("brings nothing");
  expect(await usage(t)).toEqual(before);
});

test("an account that the yard no longer admits reads nothing of its waves, and can still remove them", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.change, begin());
  vi.stubEnv("YARD_ACCOUNTS", "user_bob");
  await expect(ann.query(api.recordings.held, { run_id: RUN })).rejects.toThrow("your account yet");
  await expect(ann.query(api.recordings.unfinished, {})).rejects.toThrow("your account yet");
  expect(await ann.mutation(api.recordings.discard, { run_id: RUN })).toBe(1);
});

test("the owner of a change comes from the token", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  for (const nobody of [t, as(t, "user_ann", "client_2")]) {
    await expect(nobody.mutation(api.recordings.change, begin())).rejects.toThrow("sign in first");
    await expect(nobody.query(api.recordings.held, { run_id: RUN })).rejects.toThrow("sign in first");
    await expect(nobody.query(api.recordings.unfinished, {})).rejects.toThrow("sign in first");
  }
  await expect(ann.mutation(api.recordings.change, { ...begin(), owner: "user_bob" } as never)).rejects.toThrow("owner");
  vi.stubEnv("YARD_ACCOUNTS", "user_bob");
  await expect(ann.mutation(api.recordings.change, begin())).rejects.toThrow("your account yet");
});

test("a change to a wave of another account is refused and touches nothing", async () => {
  const t = yard();
  const [ann, bob] = ["user_ann", "user_bob"].map((user) => as(t, user)) as [Yard, Yard];
  await ann.mutation(api.recordings.change, { ...begin(), lanes: [lane], attempts: [attempt] });
  const before = await usage(t);
  for (const change of [
    { ...part(), attempts: [done] },
    { ...part(), gone: [lane.key] },
    { ...part(), wave: ended() },
    { ...part(), head },
  ]) {
    await expect(bob.mutation(api.recordings.change, change)).rejects.toThrow(`holds no wave ${RUN}`);
  }
  expect(await bob.query(api.recordings.held, { run_id: RUN })).toBeNull();
  expect(await bob.query(api.recordings.unfinished, {})).toEqual([]);
  expect(await usage(t)).toEqual(before);

  // the same run id in Bob's account is a wave of Bob's
  await bob.mutation(api.recordings.change, { ...begin(), wave: ended() });
  expect((await ann.query(api.recordings.held, { run_id: RUN }))?.wave).toEqual(running());
  expect((await ann.query(api.recordings.held, { run_id: RUN }))?.attempts).toEqual([attempt]);
});

test("the public waves take no changes", async () => {
  const t = yard();
  await t.mutation(internal.recordings.store, recording);
  const change = { ...part(recording.wave.run_id), wave: recording.wave };
  await expect(as(t, "user_ann").mutation(api.recordings.change, change)).rejects.toThrow("holds no wave");
});

test("a change that does not fit the wave is refused whole", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const change = (over: object) => ann.mutation(api.recordings.change, { ...part(), ...over });
  await expect(change({ gone: [lane.key] })).rejects.toThrow("holds no wave");
  await expect(change({ head })).rejects.toThrow("holds no wave");
  await ann.mutation(api.recordings.change, begin());
  const before = await usage(t);
  await expect(change({ attempts: [attempt] })).rejects.toThrow("belongs to no lane");
  await expect(change({ details: [content()], lanes: [lane] })).rejects.toThrow("has no attempt");
  await expect(change({ lanes: [lane, lane] })).rejects.toThrow("share a key");
  await expect(change({ lanes: [{ ...lane, key: RUN }] })).rejects.toThrow("share a key");
  await expect(change({ wave: ended("other") })).rejects.toThrow("another run id");
  await expect(change({ wave: { ...ended(), finished_at: "soon" } })).rejects.toThrow("ISO 8601");
  await expect(change({ lanes: [lane], attempts: [{ ...done, ended_at: "2020-01-01T00:00:00Z" }] })).rejects.toThrow("before");
  await expect(change({ run_id: "../x" })).rejects.toThrow("a run id has");
  await expect(change({ lanes: Array.from({ length: 201 }, (_, i) => ({ ...lane, key: `l${i}` })) })).rejects.toThrow("at most");
  await expect(change({ lanes: [{ ...lane, prompt: "secret" }] })).rejects.toThrow("prompt");
  expect(await usage(t)).toEqual(before);
});

test("a followed wave keeps to the size of a wave and to the account's month", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const big = (i: number) => {
    const at = `2026-12-24T10:00:${String(i).padStart(2, "0")}.000000Z`;
    return { ...part(), attempts: [{ ...done, started_at: at }], details: [{ ...content(KB_900), started_at: at }] };
  };
  await ann.mutation(api.recordings.change, { ...begin(), lanes: [lane] });
  for (let i = 0; i < 4; i++) await ann.mutation(api.recordings.change, big(i));
  const before = await usage(t);
  await expect(ann.mutation(api.recordings.change, big(4))).rejects.toThrow("larger than the 8 MB");
  // rows that would not fit even without the content that is stored, which then stays
  const rows = { ...part(), lanes: [1, 2, 3, 4, 5, 6].map((i) => ({ ...lane, key: `lane-${i}`, label: KB_900 })) };
  await expect(ann.mutation(api.recordings.change, rows)).rejects.toThrow("larger than the 10 MB");
  expect(await usage(t)).toEqual(before);
  // the same rows again count again, until the month's allowance is used up
  for (let i = 0; i < 4; i++) await ann.mutation(api.recordings.change, big(i));
  await expect(ann.mutation(api.recordings.change, big(0))).rejects.toThrow("has sent its 15 MB for this month");
  vi.setSystemTime(Date.parse("2027-01-01T00:00:00Z"));
  await ann.mutation(api.recordings.change, big(0));
});

test("content yields to metadata: a wave full of content still gets all its rows and its end", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const lanes = Array.from({ length: 90 }, (_, i) => ({ ...lane, key: `lane-${i}`, order: i }));
  const at = (i: number) => new Date(Date.parse(START) + i * 1000).toISOString();
  const attempts = Array.from({ length: 700 }, (_, i) => ({ ...done, lane: `lane-${i % 90}`, started_at: at(i) }));
  await ann.mutation(api.recordings.change, { ...begin(), lanes });
  // as a follow that bounds no content: a refusal of the yard ends the content, and the rest goes again
  let withContent = true;
  for (let i = 0; i < attempts.length; i += 10) {
    const rows = attempts.slice(i, i + 10);
    const details = rows.map(({ lane, started_at }) => ({ ...content("x".repeat(12_000)), lane, started_at }));
    const change = { ...part(), attempts: rows };
    if (withContent) {
      try {
        await ann.mutation(api.recordings.change, { ...change, details });
        continue;
      } catch (error) {
        expect(String(error)).toContain("larger than");
        withContent = false;
      }
    }
    await ann.mutation(api.recordings.change, change);
  }
  expect(withContent).toBe(false);
  const finished = lanes.map((one) => ({ ...one, status: "ok", finished_at: END, tokens: 5 }));
  await ann.mutation(api.recordings.change, { ...part(), lanes: finished, wave: ended() });

  const held = await ann.query(api.recordings.held, { run_id: RUN });
  expect(held?.wave).toEqual(ended());
  expect(held?.lanes).toEqual(finished);
  expect(held?.attempts).toHaveLength(700);
  expect(held?.content.length).toBeGreaterThan(250); // content took what metadata left
  const { account } = await usage(t);
  expect(account?.stored).toBeLessThanOrEqual(10_000_000);
  expect(account?.stored).toBe(await kept(t));
}, 60_000);

test("a wave that a push filled gives up content when it runs again, and still ends", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const at = (i: number) => new Date(Date.parse(START) + i * 1000).toISOString();
  const attempts = [0, 1, 2, 3, 4].map((i) => ({ ...done, started_at: at(i) }));
  const filled = attempts.map(({ started_at }) => ({ ...content(KB_900), started_at }));
  const wave = { version: 1 as const, ...head, wave: ended(), lanes: [lane] };
  await ann.mutation(api.recordings.push, { ...wave, attempts, details: filled }); // 9 MB of the 10 MB

  // resumed and followed: rows without content that no longer fit beside what is stored
  const later = [5, 6, 7].map((i) => ({ ...done, started_at: at(i), runner: "r".repeat(200_000) }));
  await ann.mutation(api.recordings.change, { ...part(), wave: running() });
  for (const attempt of later) await ann.mutation(api.recordings.change, { ...part(), attempts: [attempt] });
  await ann.mutation(api.recordings.change, { ...part(), wave: ended() });
  await settle(t);

  const held = await ann.query(api.recordings.held, { run_id: RUN });
  expect(held?.wave).toEqual(ended());
  expect(held?.attempts).toEqual([...attempts, ...later]);
  expect(held?.content).toHaveLength(4); // one content went, no more than the rows needed
  const now = await usage(t);
  expect(now.details).toHaveLength(4);
  expect(now.tallies).toMatchObject([{ bytes: now.account?.stored, details: 4 }]);
  expect(now.account?.stored).toBeLessThanOrEqual(10_000_000);
  expect(now.account?.stored).toBe(await kept(t));
});

test("the changes of all accounts together stay within the yard's bound", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.change, begin());
  await t.run(async (ctx) => {
    const all = await ctx.db.query("totals").first();
    if (all) await ctx.db.patch("totals", all._id, { sent: ACCOUNTS.sent });
  });
  await expect(ann.mutation(api.recordings.change, { ...part(), lanes: [lane] })).rejects.toThrow("this yard is full");
});

test("a full account drops its oldest wave for the one that grows", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const at = "2026-12-20T00:00:00.000000Z";
  const old = { ...part("old"), head, wave: { ...ended("old"), started_at: at, finished_at: at } };
  const heavy = { ...lane, label: KB_900, started_at: null };
  await ann.mutation(api.recordings.change, { ...old, lanes: [heavy, { ...heavy, key: "lane-2" }] });
  await ann.mutation(api.recordings.change, { ...begin(), lanes: [lane] });
  let dropped: string[] = [];
  for (let i = 0; i < 4; i++) {
    const started_at = `2026-12-24T10:00:0${i}.000000Z`;
    const change = { ...part(), attempts: [{ ...done, started_at }], details: [{ ...content(KB_900), started_at }] };
    dropped = (await ann.mutation(api.recordings.change, change)).dropped;
  }
  expect(dropped).toEqual(["old"]);
  await settle(t);
  expect((await usage(t)).account?.stored).toBe(await kept(t));
});

test("a push of the ended wave takes the place of the followed one, and a change can follow a push", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.change, { ...begin(), lanes: [lane], attempts: [attempt] });
  const pushed = { version: 1 as const, ...head, wave: ended(), lanes: [lane], attempts: [done] };
  await ann.mutation(api.recordings.push, { ...pushed, details: [content()] });
  await settle(t);
  expect((await usage(t)).waves).toHaveLength(1);
  expect((await usage(t)).tallies).toEqual([]);
  // a resume of that wave
  await ann.mutation(api.recordings.change, { ...part(), wave: running(), attempts: [attempt] });
  expect(await ann.query(api.waves.show, {})).toMatchObject({ wave: running() });
  await ann.mutation(api.recordings.change, { ...part(), wave: ended(), attempts: [done], details: [content("again")] });
  const now = await usage(t);
  expect(now.details).toHaveLength(1);
  expect(now.tallies).toMatchObject([{ attempts: 1, details: 1 }]);
  expect(now.account?.stored).toBe(await kept(t));
});

/** The calls of `follow` over the 214 attempts of `fixtures/follow.json`, and one push of the ended wave. */
async function counted(read: (of: Attempt) => Detail[]) {
  const { calls, pushed } = followed as unknown as { calls: ReturnType<typeof part>[]; pushed: Recording };
  const t = yard();
  const ann = as(t, "user_ann");
  for (const call of calls) {
    const contents = call.attempts.filter((a) => a.ended_at !== null).flatMap(read);
    await ann.mutation(api.recordings.change, { ...call, details: contents });
  }
  const other = yard();
  await as(other, "user_ann").mutation(api.recordings.push, { ...pushed, details: pushed.attempts.flatMap(read) });
  const [follow, push] = [(await usage(t)).account, (await usage(other)).account];
  console.log(`follow sent ${follow?.sent}, push ${push?.sent}: ${((follow?.sent ?? 0) / (push?.sent ?? 1)).toFixed(3)}`);
  return { t, ann, pushed, follow: follow?.sent ?? 0, push: push?.sent ?? 0, stored: follow?.stored ?? 0 };
}

test("following 214 attempts from start to end counts at most twice what one push counts", async () => {
  const { t, ann, pushed, follow, push, stored } = await counted(() => []);
  expect(push).toBeGreaterThan(150_000);
  expect(push).toBeLessThan(250_000);
  expect(follow).toBeLessThanOrEqual(2 * push);
  // and the yard holds the ended wave as a push would
  const held = await ann.query(api.recordings.held, { run_id: pushed.wave.run_id });
  const sorted = <T extends object>(rows: T[]) => rows.map((row) => JSON.stringify(row, Object.keys(row).sort())).sort();
  expect(held?.wave).toEqual(pushed.wave);
  expect(sorted(held?.lanes ?? [])).toEqual(sorted(pushed.lanes));
  expect(sorted(held?.attempts ?? [])).toEqual(sorted(pushed.attempts));
  await settle(t);
  expect(stored).toBe(await kept(t));
}, 60_000);

test("with content, following counts at most twice what one push counts as well", async () => {
  const text = "x".repeat(9_000);
  const { follow, push } = await counted(({ lane, flow, step_id, started_at }) => [
    { ...content(text), lane, flow, step_id, started_at },
  ]);
  expect(push).toBeGreaterThan(3_500_000);
  expect(follow).toBeLessThanOrEqual(2 * push);
}, 60_000);

test("a pushed content counts as arrived, in the same part as its attempt or a later one", async () => {
  const at = (i: number) => `2026-12-24T10:00:0${i}.000000Z`;
  const attempts = [0, 1, 2].map((i) => ({ ...done, started_at: at(i) }));
  const [one, two] = [0, 1].map((i) => ({ ...content(), started_at: at(i) })) as [Detail, Detail];
  const arrived = [one, two].map(({ lane, flow, step_id, started_at }) => ({ lane, flow, step_id, started_at }));
  const wave = { version: 1 as const, ...head, wave: ended(), lanes: [lane] };
  const whole = async (ann: As) => ann.mutation(api.recordings.push, { ...wave, attempts, details: [one, two] });
  const parted = async (ann: As) => {
    await ann.mutation(api.recordings.push, { ...wave, attempts: [], more: true });
    const rest = { run_id: RUN, attempts: [] as Attempt[], details: [] as Detail[], more: true };
    await ann.mutation(api.recordings.pushMore, { ...rest, attempts, details: [one] });
    await ann.mutation(api.recordings.pushMore, { ...rest, details: [two], more: false });
  };
  for (const push of [whole, parted]) {
    const t = yard();
    const ann = as(t, "user_ann");
    await push(ann);
    const held = await ann.query(api.recordings.held, { run_id: RUN });
    expect(held?.content).toEqual(arrived);
    expect((await ann.query(api.waves.show, {}))?.attempts).toEqual(attempts);
    expect((await usage(t)).account?.stored).toBe(await kept(t));
  }
});
