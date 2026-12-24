import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Detail, Recording } from "../convex/recording";
import schema from "../convex/schema";
import demo from "../demo/recording.json";
import { named, openness, privateEnvironment } from "../scripts/target.mjs";
import { waveOptions } from "../web/draw";
import { keptSearch } from "../web/signin";

const modules = import.meta.glob("../convex/**/*.*s");
const { details, ...recording } = demo as Recording & { details: Detail[] };
const [detail] = details as [Detail];
const { lane, flow, step_id, started_at } = detail;
const attempt = { run_id: recording.wave.run_id, lane, flow, step_id, started_at };

async function yard(readers: string | undefined) {
  vi.stubEnv("YARD_READERS", readers);
  const t = convexTest({ schema, modules });
  await t.mutation(internal.recordings.store, { ...recording, details });
  return t;
}
type Yard = Awaited<ReturnType<typeof yard>>;
const reads = (t: Pick<Yard, "query">) => [
  () => t.query(api.waves.show, {}),
  () => t.query(api.waves.show, { run_id: recording.wave.run_id }),
  () => t.query(api.waves.show, { run_id: "none" }),
  () => t.query(api.waves.list, {}),
  () => t.query(api.waves.detail, attempt),
];

afterEach(() => vi.unstubAllEnvs());

test("a public yard admits everyone to every query", async () => {
  const t = await yard("everyone");
  for (const read of reads(t)) await read();
  expect(await t.query(api.access.me, {})).toEqual({ admitted: true, user: null });
});

test.each([
  ["a visitor without a sign-in", "user_1", null],
  ["another account", "user_1", "user_2"],
  ["an account whose id is part of a reader's", "user_12", "user_1"],
  ["an account named like the public mode", "user_1", "everyone"],
  ["anyone while no reader is named", "", "user_1"],
  ["an empty id while no reader is named", "", ""],
  ["anyone while the variable is missing", undefined, "user_1"],
  ["everyone beside a reader", "user_1,everyone", "user_2"],
])("a private yard refuses %s in every query", async (_, readers, subject) => {
  const t = await yard(readers);
  const visitor = subject === null ? t : t.withIdentity({ subject });
  for (const read of reads(visitor)) await expect(read()).rejects.toThrow("this yard is private");
  expect((await visitor.query(api.access.me, {})).admitted).toBe(false);
});

test("a private yard admits each of its readers", async () => {
  const t = await yard("user_1, user_2");
  for (const subject of ["user_1", "user_2"]) {
    const reader = t.withIdentity({ subject });
    for (const read of reads(reader)) await read();
    expect((await reader.query(api.waves.detail, attempt))?.step_id).toBe(step_id);
    expect(await reader.query(api.access.me, {})).toEqual({ admitted: true, user: subject });
  }
});

test("every public function but `me` asks who reads", () => {
  // a new query has to be added to `reads` above, which is what proves that it asks
  const sources = import.meta.glob("../convex/*.ts", { query: "?raw", import: "default", eager: true });
  const named = Object.entries(sources).flatMap(([path, text]) =>
    [...(text as string).matchAll(/export const (\w+) = (?:query|mutation|action|httpAction)\(/g)].map(
      ([, name]) => `${path.replace(/^.*\/|\.ts$/g, "")}:${name}`,
    ),
  );
  expect(named.sort()).toEqual(["access:me", "waves:detail", "waves:list", "waves:show"]);
});

test("the list holds complete waves, the latest first, and nothing of their content", async () => {
  const t = await yard("everyone");
  const other = (run_id: string, started_at: string) => ({
    ...recording,
    wave: { ...recording.wave, run_id, started_at },
    lanes: [],
    attempts: [],
  });
  await t.mutation(internal.recordings.store, other("older", "2026-12-01T00:00:00.000000Z"));
  await t.mutation(internal.recordings.store, { ...other("half", "2026-12-02T00:00:00.000000Z"), more: true });
  const listed = await t.query(api.waves.list, {});
  expect(listed.map((wave) => wave.run_id)).toEqual([recording.wave.run_id, "older"]);
  expect(Object.keys(listed[0] ?? {}).sort()).toEqual(["run_id", "started_at", "status", "workflow"]);
});

test("the choice of a wave escapes its texts and marks the shown one", () => {
  const wave = { run_id: `"><b>`, status: "<i>", started_at: "2026-12-01T00:00:00Z", workflow: "<script>" };
  const markup = waveOptions([wave, { ...wave, run_id: "b" }], "b");
  expect(markup).not.toMatch(/<(?!\/?option)/);
  expect(markup.match(/ selected/g)).toHaveLength(1);
  expect(markup).toContain('value="b" selected');
});

test("a sign-in brings back the wave and the moment, and nothing else", () => {
  expect(keptSearch({ search: "?wave=a b&at=0.5&code=x&next=//evil.example" })).toBe("?wave=a+b&at=0.5");
  for (const state of [null, undefined, "x", {}, { search: 5 }]) expect(keptSearch(state)).toBe("");
});

const file = `CONVEX_DEPLOYMENT=dev:mine # team: a, project: b\nCONVEX_URL="https://mine.convex.cloud"\nWORKOS_CLIENT_ID=client_1\n`;

test("a command for the private yard keeps no other deployment's address", () => {
  const env = privateEnvironment(
    { PATH: "/bin", CONVEX_DEPLOYMENT: "prod:public", CONVEX_DEPLOY_KEY: "x", VITE_CONVEX_URL: "https://public", WORKOS_API_KEY: "y" },
    file,
  );
  expect(env).toEqual({
    PATH: "/bin",
    CONVEX_DEPLOYMENT: "dev:mine",
    CONVEX_URL: "https://mine.convex.cloud",
    WORKOS_CLIENT_ID: "client_1",
  });
  expect(() => privateEnvironment({}, "CONVEX_URL=x")).toThrow("CONVEX_DEPLOYMENT, WORKOS_CLIENT_ID");
  expect(() => privateEnvironment({}, file.replace("client_1", "none"))).toThrow("needs a WorkOS client");
});

test("a deployment that is open, unset or another client's is no private yard", () => {
  expect(openness("user_1", "client_1", "client_1")).toBeNull();
  expect(openness("", "client_1", "client_1")).toContain("not set");
  expect(openness("everyone", "client_1", "client_1")).toContain("public");
  expect(openness("user_1", "none", "client_1")).toContain("differs");
});

test("readers are named by ids, never by the word that opens a yard", () => {
  for (const readers of ["user_1", "user_1, user_2", "nobody"]) expect(named(readers)).toBe(true);
  for (const readers of ["", "everyone", "user_1,everyone", " everyone ", "user_1,", "a@b.c"]) expect(named(readers)).toBe(false);
});
