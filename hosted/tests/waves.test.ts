import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Detail, Recording } from "../convex/recording";
import schema from "../convex/schema";
import demo from "../demo/recording.json";
import crashed from "./fixtures/crashed.json";
import names from "./fixtures/names.json";
import poolTwice from "./fixtures/pool_twice.json";
import poolTwiceFailed from "./fixtures/pool_twice_failed.json";
import resumed from "./fixtures/resumed.json";
import taskAgain from "./fixtures/task_again.json";
import twoPools from "./fixtures/two_pools.json";
import waiting from "./fixtures/waiting.json";
import { parts } from "../scripts/parts.mjs";
import { summary } from "../web/draw";
import { waveAt } from "../web/replay";

const modules = import.meta.glob("../convex/**/*.*s");
const { details, ...recording } = demo as Recording & { details: Detail[] };
const backend = () => convexTest({ schema, modules });
const other = (run_id: string, started_at: string): Recording => ({
  ...recording,
  wave: { ...recording.wave, run_id, started_at },
  lanes: [],
  attempts: [],
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
/** Let the deletions run that a function scheduled. */
const settle = (t: ReturnType<typeof backend>) => t.finishAllScheduledFunctions(vi.runAllTimers);

test("show returns nothing before a recording is stored", async () => {
  expect(await backend().query(api.waves.show, {})).toBeNull();
});

test("show returns the stored wave, its lanes in order and its attempts in start order", async () => {
  const t = backend();
  await t.mutation(internal.recordings.store, recording);
  const shown = await t.query(api.waves.show, {});
  expect(shown?.wave).toEqual(recording.wave);
  expect(shown?.source).toBe("simulated");
  expect(shown?.workflow).toEqual(recording.workflow);
  expect(shown?.lanes).toEqual(recording.lanes);
  expect(shown?.attempts).toHaveLength(recording.attempts.length);
  const starts = shown?.attempts.map((attempt) => attempt.started_at) ?? [];
  expect(starts).toEqual([...starts].sort());
});

test("show takes the latest wave, or the one it is asked for", async () => {
  const t = backend();
  await t.mutation(internal.recordings.store, recording);
  await t.mutation(internal.recordings.store, other("older", "2026-12-01T00:00:00.000000Z"));
  expect((await t.query(api.waves.show, {}))?.wave.run_id).toBe(recording.wave.run_id);
  expect((await t.query(api.waves.show, { run_id: "older" }))?.lanes).toEqual([]);
  expect(await t.query(api.waves.show, { run_id: "none" })).toBeNull();
});

test("storing a wave again replaces it, and removing it leaves no document", async () => {
  const t = backend();
  await t.mutation(internal.recordings.store, { ...recording, details });
  await t.mutation(internal.recordings.store, { ...recording, details });
  const count = async () => {
    await settle(t);
    return t.run(async (ctx) => {
      const tables = ["waves", "lanes", "attempts", "details"] as const;
      return Promise.all(tables.map(async (table) => (await ctx.db.query(table).collect()).length));
    });
  };
  expect(await count()).toEqual([1, recording.lanes.length, recording.attempts.length, details.length]);
  expect(await t.mutation(internal.recordings.remove, { run_id: recording.wave.run_id })).toBe(true);
  expect(await count()).toEqual([0, 0, 0, 0]);
  expect(await t.mutation(internal.recordings.remove, { run_id: recording.wave.run_id })).toBe(false);
});

test("a recording in parts shows once its last part arrived", async () => {
  const t = backend();
  await t.mutation(internal.recordings.store, other("older", "2026-12-01T00:00:00.000000Z"));
  const calls = parts({ ...recording, details }, 20_000);
  expect(calls.length).toBeGreaterThan(3);
  for (const { args } of calls) expect(new TextEncoder().encode(JSON.stringify(args)).length).toBeLessThanOrEqual(20_000);
  for (const part of calls) {
    expect((await t.query(api.waves.show, {}))?.wave.run_id).toBe("older");
    if (part.call === "recordings:store") await t.mutation(internal.recordings.store, part.args);
    else await t.mutation(internal.recordings.append, part.args);
  }
  const shown = await t.query(api.waves.show, {});
  expect(shown).toMatchObject({ wave: recording.wave, details: true, lanes: recording.lanes });
  expect(shown?.attempts).toHaveLength(recording.attempts.length);
  const late = { run_id: recording.wave.run_id, attempts: [], details: [], more: false };
  await expect(t.mutation(internal.recordings.append, late)).rejects.toThrow(/waits for no part/);
});

test("detail returns what one attempt read and wrote, or null", async () => {
  const t = backend();
  const [first] = details;
  if (!first) throw new Error("the demo has no content");
  const { lane, flow, step_id, started_at } = first;
  const key = { run_id: recording.wave.run_id, lane, flow, step_id, started_at };
  expect(await t.query(api.waves.detail, key)).toBeNull();
  await t.mutation(internal.recordings.store, recording);
  expect((await t.query(api.waves.show, {}))?.details).toBe(false);
  expect(await t.query(api.waves.detail, key)).toBeNull();
  await t.mutation(internal.recordings.store, { ...recording, details });
  expect(await t.query(api.waves.detail, key)).toEqual(first);
  expect(await t.query(api.waves.detail, { ...key, step_id: "none" })).toBeNull();
});

test.each(Object.entries({ names, crashed, waiting, resumed, poolTwice, poolTwiceFailed, taskAgain, twoPools }))(
  "the store accepts the export of the wave %s",
  async (_, exported) => {
    const t = backend();
    await t.mutation(internal.recordings.store, exported as Recording);
    const shown = await t.query(api.waves.show, {});
    expect(shown?.lanes).toHaveLength(exported.lanes.length);
    expect(shown?.attempts).toHaveLength(exported.attempts.length);
  },
);

test("the summary counts a task that failed before its pool ran again", () => {
  const exported = poolTwiceFailed as Recording;
  const shown = summary(waveAt(exported, Date.parse(exported.wave.finished_at)));
  expect(shown).toContain("Wave ended · 1 failed");
  expect(shown).toContain("<dd>2 / 3</dd>");
});

test("a store that fails on the way leaves the previous version visible", async () => {
  const t = backend();
  await t.mutation(internal.recordings.store, { ...recording, details });
  const later = { ...recording, wave: { ...recording.wave, tokens: recording.wave.tokens + 1 } };
  const [head, part, ...rest] = parts({ ...later, details }, 20_000);
  if (!head || !part || !rest.length) throw new Error("the demo fits into two calls");
  const send = (next: typeof head) =>
    next.call === "recordings:store"
      ? t.mutation(internal.recordings.store, next.args)
      : t.mutation(internal.recordings.append, next.args);
  await send(head);
  await send(part);
  const [attempt] = recording.attempts;
  if (!attempt) throw new Error("the demo recording is empty");
  const stray = [{ ...attempt, lane: "none" }];
  const broken = { run_id: recording.wave.run_id, attempts: stray, details: [], more: true };
  await expect(t.mutation(internal.recordings.append, broken)).rejects.toThrow(/belongs to no lane/);

  for (const run_id of [undefined, recording.wave.run_id]) {
    const shown = await t.query(api.waves.show, { run_id });
    expect(shown?.wave).toEqual(recording.wave);
    expect(shown?.attempts).toHaveLength(recording.attempts.length);
  }
  const [first] = details;
  if (!first) throw new Error("the demo has no content");
  const { lane, flow, step_id, started_at } = first;
  const key = { run_id: recording.wave.run_id, lane, flow, step_id, started_at };
  expect(await t.query(api.waves.detail, key)).toEqual(first);

  // the next store takes the version that never got its last part
  for (const next of parts({ ...later, details }, 20_000)) await send(next);
  expect((await t.query(api.waves.show, {}))?.wave).toEqual(later.wave);
  await settle(t);
  const stored = await t.run(async (ctx) => (await ctx.db.query("waves").collect()).length);
  expect(stored).toBe(1);
});

test("a field that the recording does not name is refused", async () => {
  const [first, ...rest] = recording.attempts;
  const leaking = { ...recording, attempts: [{ ...first, prompt: "secret" }, ...rest] } as unknown as Recording;
  await expect(backend().mutation(internal.recordings.store, leaking)).rejects.toThrow(/prompt/);
});

test("a recording whose parts do not fit together is refused", async () => {
  const t = backend();
  const [lane] = recording.lanes;
  const [attempt] = recording.attempts;
  if (!lane || !attempt) throw new Error("the demo recording is empty");
  const store = (part: Partial<Recording>) => t.mutation(internal.recordings.store, { ...recording, ...part });
  await expect(store({ lanes: [] })).rejects.toThrow(/belongs to no lane/);
  await expect(store({ lanes: [lane, ...recording.lanes] })).rejects.toThrow(/share a key/);
  await expect(store({ wave: { ...recording.wave, started_at: "soon" } })).rejects.toThrow(/ISO 8601/);
  await expect(store({ wave: { ...recording.wave, finished_at: "2020-01-01T00:00:00Z" } })).rejects.toThrow(/before/);
  await expect(store({ attempts: Array(3001).fill(attempt) })).rejects.toThrow(/at most/);
  expect(await t.query(api.waves.show, {})).toBeNull();
});

test("only the recordings and the posts have public functions that write", () => {
  const files = import.meta.glob("../convex/*.ts", { query: "?raw", import: "default", eager: true });
  const writing = /import \{[^}]*\b(mutation|action|httpAction)\b[^}]*\} from "\.\/_generated\/server"/;
  const names = Object.entries(files).filter(([, source]) => writing.test(source as string)).map(([path]) => path);
  expect(names).toEqual(["../convex/evaluations.ts", "../convex/posts.ts", "../convex/recordings.ts"]); // ADR-0002 H3, ADR-0004
});
