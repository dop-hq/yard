import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Detail, Recording } from "../convex/recording";
import schema from "../convex/schema";
import demo from "../demo/recording.json";
import { parts } from "../scripts/parts.mjs";

const modules = import.meta.glob("../convex/**/*.*s");
const { details, ...recording } = demo as Recording & { details: Detail[] };
const backend = () => convexTest({ schema, modules });
const other = (run_id: string, started_at: string): Recording => ({
  ...recording,
  wave: { ...recording.wave, run_id, started_at },
  lanes: [],
  attempts: [],
});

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
  const count = () =>
    t.run(async (ctx) => {
      const tables = ["waves", "lanes", "attempts", "details"] as const;
      return Promise.all(tables.map(async (table) => (await ctx.db.query(table).collect()).length));
    });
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

test("every public function is a query", async () => {
  const files = import.meta.glob("../convex/*.ts", { query: "?raw", import: "default", eager: true });
  const source = Object.values(files).join("\n");
  expect(source).not.toMatch(/import \{[^}]*\b(mutation|action|httpAction)\b[^}]*\} from "\.\/_generated\/server"/);
});
