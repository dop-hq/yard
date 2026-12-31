import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { ACCOUNT, ACCOUNTS, MAX_WAVES, OPERATOR } from "../convex/limits";
import type { Detail, Recording } from "../convex/recording";
import schema from "../convex/schema";
import demo from "../demo/recording.json";
import { accountHint, room, waveOptions } from "../web/draw";
import { expected, keptSearch, remember } from "../web/signin";

const modules = import.meta.glob("../convex/**/*.*s");
const { details, ...recording } = demo as Recording & { details: Detail[] };
const [detail] = details as [Detail];
const { lane, flow, step_id, started_at } = detail;
const RUN = recording.wave.run_id;
const attempt = { run_id: RUN, lane, flow, step_id, started_at };

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-24T12:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const yard = () => convexTest({ schema, modules });
type Yard = ReturnType<typeof yard>;
const as = (t: Yard, subject: string, client_id = "client_1") => t.withIdentity({ subject, client_id });
const settle = (t: Yard) => t.finishAllScheduledFunctions(vi.runAllTimers);

/** A small wave; `text` makes it as large as a test needs, twice that against the quota. */
function wave(run_id: string, day = 1, text = "") {
  const started_at = `2026-12-${String(day).padStart(2, "0")}T00:00:00.000000Z`;
  return {
    ...recording,
    wave: { ...recording.wave, run_id, started_at },
    lanes: [],
    attempts: [],
    details: text ? [content(run_id, text)] : [],
  };
}
const content = (run_id: string, text: string): Detail => ({ ...detail, lane: run_id, input: text });
const KB_900 = "x".repeat(900_000);
/** Five parts of 900 KB: 9 MB against the quota. */
async function pushLarge(as: Pick<Yard, "mutation">, run_id: string, day: number, parts = 5) {
  await as.mutation(api.recordings.push, { ...wave(run_id, day, KB_900), more: parts > 1 });
  let last = { dropped: [] as string[] };
  for (let i = 1; i < parts; i++) {
    const part = { run_id, attempts: [], details: [content(run_id, KB_900)], more: i < parts - 1 };
    last = await as.mutation(api.recordings.pushMore, part);
  }
  return last;
}
const listed = async (as: Pick<Yard, "query">) => (await as.query(api.waves.list, {})).map((one) => one.run_id);

test("an account reads its own waves, everybody else the public ones", async () => {
  const t = yard();
  const [ann, bob] = ["user_ann", "user_bob"].map((user) => as(t, user)) as [Yard, Yard];
  await t.mutation(internal.recordings.store, { ...wave(RUN), wave: { ...wave(RUN).wave, status: "public" } });
  await ann.mutation(api.recordings.push, { ...recording, details });
  // the same run id in two accounts, and one that only Ann has
  await bob.mutation(api.recordings.push, { ...wave(RUN), wave: { ...wave(RUN).wave, status: "bob's" } });
  await ann.mutation(api.recordings.push, wave("only-ann"));

  const status = async (as: Pick<Yard, "query">, args = {}) => (await as.query(api.waves.show, args))?.wave.status;
  expect(await status(t)).toBe("public");
  expect(await status(t, { run_id: RUN })).toBe("public");
  expect(await status(bob, { run_id: RUN })).toBe("bob's");
  expect(await status(ann, { run_id: RUN })).toBe(recording.wave.status);
  expect(await status(ann, { run_id: RUN, demo: true })).toBe("public");
  for (const other of [t, bob]) expect(await status(other, { run_id: "only-ann" })).toBeUndefined();
  expect((await ann.query(api.waves.detail, attempt))?.step_id).toBe(step_id);
  for (const other of [t, bob]) expect(await other.query(api.waves.detail, attempt)).toBeNull();
  const own = { run_id: RUN, lane: attempt.lane };
  expect(await ann.query(api.waves.attempts, own)).not.toEqual([]);
  for (const other of [t, bob]) expect(await other.query(api.waves.attempts, own)).toEqual([]);
  expect(await ann.query(api.waves.detail, { ...attempt, demo: true })).toBeNull();
  expect(await listed(ann)).toEqual([RUN, "only-ann"]);
  expect(await listed(bob)).toEqual([RUN]);
  expect(await listed(t)).toEqual([RUN]);
});

test("nothing the page reads names an owner or a size", async () => {
  const ann = as(yard(), "user_ann");
  await ann.mutation(api.recordings.push, { ...recording, details });
  const shown = JSON.stringify([await ann.query(api.waves.show, {}), await ann.query(api.waves.list, {})]);
  expect(shown).not.toMatch(/user_ann|"owner"|"bytes"|"held"/);
});

test("nobody writes or removes a wave without a sign-in, or into another account", async () => {
  const t = yard();
  const [ann, bob] = ["user_ann", "user_bob"].map((user) => as(t, user)) as [Yard, Yard];
  await t.mutation(internal.recordings.store, wave("public"));
  await ann.mutation(api.recordings.push, wave("ann"));
  await ann.mutation(api.recordings.push, { ...wave("half"), more: true });
  const rest = { run_id: "half", attempts: [], details: [], more: false };
  await expect(t.mutation(api.recordings.push, wave("x"))).rejects.toThrow("sign in first");
  await expect(t.mutation(api.recordings.pushMore, rest)).rejects.toThrow("sign in first");
  await expect(t.mutation(api.recordings.discard, { run_id: null })).rejects.toThrow("sign in first");
  await expect(bob.mutation(api.recordings.pushMore, rest)).rejects.toThrow("waits for no part");
  for (const run_id of ["ann", "half", "public", null]) {
    expect(await bob.mutation(api.recordings.discard, { run_id })).toBe(0);
  }
  await ann.mutation(api.recordings.pushMore, rest);
  expect(await listed(ann)).toEqual(["half", "ann"].sort((a, b) => (a < b ? 1 : -1)));
  expect(await listed(t)).toEqual(["public"]);
});

test("a yard that names its accounts takes waves of those alone, and lets the others remove theirs", async () => {
  const t = yard();
  const [ann, bob] = ["user_ann", "user_an"].map((user) => as(t, user)) as [Yard, Yard];
  await bob.mutation(api.recordings.push, wave("before"));
  vi.stubEnv("YARD_ACCOUNTS", "user_x, user_ann");
  await ann.mutation(api.recordings.push, wave("a"));
  await expect(bob.mutation(api.recordings.push, wave("b"))).rejects.toThrow("your account yet; its id is user_an");
  expect(await listed(bob)).toEqual([]);
  expect(await bob.query(api.access.me, {})).toMatchObject({ user: "user_an", admitted: false });
  expect(await bob.mutation(api.recordings.discard, { run_id: null })).toBe(1);
  for (const accounts of ["", "nobody"]) {
    vi.stubEnv("YARD_ACCOUNTS", accounts);
    await expect(ann.mutation(api.recordings.push, wave("c"))).rejects.toThrow("your account yet");
  }
});

test("a token of another application in the same WorkOS environment is none", async () => {
  const t = yard();
  await as(t, "user_ann").mutation(api.recordings.push, wave("a"));
  for (const other of [as(t, "user_ann", "client_2"), t.withIdentity({ subject: "user_ann" })]) {
    expect(await other.query(api.access.me, {})).toBeNull();
    expect(await listed(other)).toEqual([]);
    await expect(other.mutation(api.recordings.push, wave("b"))).rejects.toThrow("sign in first");
    await expect(other.mutation(api.recordings.discard, { run_id: null })).rejects.toThrow("sign in first");
  }
});

test("the sign-in is known to everyone, and whether the yard is open", async () => {
  const t = yard();
  expect(await t.query(api.access.client, {})).toEqual({ id: "client_1", open: true });
  vi.stubEnv("YARD_ACCOUNTS", "user_ann");
  expect(await t.query(api.access.client, {})).toEqual({ id: "client_1", open: false });
  vi.stubEnv("WORKOS_CLIENT_ID", "none");
  expect(await t.query(api.access.client, {})).toBeNull();
  expect(await t.query(api.access.me, {})).toBeNull();
});

test("a full account drops its oldest waves, once the new one is complete", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.push, wave("old", 1, "x".repeat(300_000)));
  await ann.mutation(api.recordings.push, wave("new", 3, "x".repeat(300_000)));
  await ann.mutation(api.recordings.push, { ...wave("large", 5, KB_900), more: true });
  const part = (more: boolean) => ({ run_id: "large", attempts: [], details: [content("large", KB_900)], more });
  for (let i = 0; i < 3; i++) await ann.mutation(api.recordings.pushMore, part(true));
  expect(await listed(ann)).toEqual(["new", "old"]);
  expect(await ann.mutation(api.recordings.pushMore, part(false))).toEqual({ dropped: ["old"] });
  await settle(t);
  expect((await ann.query(api.access.me, {}))?.stored).toBeLessThanOrEqual(ACCOUNT.stored);
  expect(await listed(ann)).toEqual(["large", "new"]);
});

test("what an account keeps is what is stored, after replacing, breaking off and removing", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const usage = () =>
    t.run(async (ctx) => {
      const waves = await ctx.db.query("waves").collect();
      const rows = async (table: "lanes" | "attempts" | "details") => (await ctx.db.query(table).collect()).length;
      return {
        account: await ctx.db.query("accounts").first(),
        total: await ctx.db.query("totals").first(),
        bytes: waves.reduce((sum, one) => sum + (one.bytes ?? 0), 0),
        waves: waves.length,
        rows: (await rows("lanes")) + (await rows("attempts")) + (await rows("details")),
      };
    });
  await ann.mutation(api.recordings.push, { ...recording, details });
  await ann.mutation(api.recordings.push, { ...recording, details: [] }); // replaces it
  await ann.mutation(api.recordings.push, { ...wave("half", 2, "text"), more: true });
  await ann.mutation(api.recordings.push, { ...wave("half-2", 3, "text"), more: true }); // drops the first half
  await settle(t);
  const kept = await usage();
  expect(kept.waves).toBe(2);
  expect(kept.account).toMatchObject({ stored: kept.bytes, waves: 2 });
  expect(kept.total?.stored).toBe(kept.bytes);
  expect(await listed(ann)).toEqual([RUN]);

  expect(await ann.mutation(api.recordings.discard, { run_id: null })).toBe(1);
  await settle(t);
  const empty = await usage();
  expect(empty).toMatchObject({ bytes: 0, waves: 0, rows: 0, account: { stored: 0, waves: 0 }, total: { stored: 0 } });
  expect(empty.account?.coming).toBeUndefined();
  expect(empty.account?.sent).toBe(kept.account?.sent); // removing gives no new allowance
});

test("an account sends its share of a month and no more, also after removing everything", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await pushLarge(ann, "a", 1);
  await ann.mutation(api.recordings.discard, { run_id: null });
  await settle(t);
  await expect(pushLarge(ann, "b", 2)).rejects.toThrow("has sent its 15 MB for this month");
  vi.setSystemTime(Date.parse("2027-01-01T00:00:00Z"));
  await pushLarge(ann, "b", 2);
  expect(await listed(ann)).toEqual(["b"]);
});

test("no part carries more contents than a wave may have attempts, and removing leaves no row", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  const tiny = (run_id: string, n: number) =>
    Array.from({ length: n }, () => ({ ...content(run_id, ""), input: null, outputs: [], session: [] }));
  await expect(ann.mutation(api.recordings.push, { ...wave("a"), details: tiny("a", 3001) })).rejects.toThrow("at most");
  await ann.mutation(api.recordings.push, { ...wave("a"), details: tiny("a", 1600), more: true });
  const part = { run_id: "a", attempts: [], more: false };
  await expect(ann.mutation(api.recordings.pushMore, { ...part, details: tiny("a", 1401) })).rejects.toThrow("at most");
  await ann.mutation(api.recordings.pushMore, { ...part, details: tiny("a", 10) });
  await ann.mutation(api.recordings.discard, { run_id: "a" });
  await settle(t);
  const left = await t.run(async (ctx) => [await ctx.db.query("details").first(), await ctx.db.query("waves").first()]);
  expect(left).toEqual([null, null]);
});

test("a wave larger than the account is refused and leaves the earlier ones", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.push, wave("a", 1));
  await expect(pushLarge(ann, "a", 1, 7)).rejects.toThrow("larger than the 10 MB");
  expect(await listed(ann)).toEqual(["a"]);
});

test("the operator keeps more, and all others together have a bound", async () => {
  const t = yard();
  const operator = as(t, "user_operator");
  const ann = as(t, "user_ann");
  await pushLarge(operator, "a", 1);
  expect(await pushLarge(operator, "b", 2)).toEqual({ dropped: [] });
  expect(await operator.query(api.access.me, {})).toMatchObject({ quota: OPERATOR.stored });
  expect(await t.run((ctx) => ctx.db.query("totals").first())).toBeNull();
  await ann.mutation(api.recordings.push, wave("a", 1));
  for (const full of [{ stored: ACCOUNTS.stored }, { stored: 0, sent: ACCOUNTS.sent }]) {
    await t.run(async (ctx) => {
      const all = await ctx.db.query("totals").first();
      if (all) await ctx.db.patch("totals", all._id, full);
    });
    await expect(ann.mutation(api.recordings.push, wave("b", 2))).rejects.toThrow("this yard is full");
    await operator.mutation(api.recordings.push, wave("c", 3));
  }
  expect(await listed(ann)).toEqual(["a"]);
});

test("an account keeps a bounded number of waves", async () => {
  const t = yard();
  const ann = as(t, "user_ann");
  await ann.mutation(api.recordings.push, wave("old", 1));
  await ann.mutation(api.recordings.push, wave("new", 2));
  await t.run(async (ctx) => {
    const account = await ctx.db.query("accounts").first();
    if (account) await ctx.db.patch("accounts", account._id, { waves: MAX_WAVES });
  });
  expect(await ann.mutation(api.recordings.push, wave("newest", 3))).toEqual({ dropped: ["old"] });
});

test("a run id that is no plain name is refused", async () => {
  const ann = as(yard(), "user_ann");
  for (const run_id of ["", "a b", "../x", "<b>", "x".repeat(81)]) {
    await expect(ann.mutation(api.recordings.push, wave(run_id))).rejects.toThrow("a run id has");
  }
});

test("the budgets stay inside Convex's Free plan", () => {
  const MB = 1_000_000;
  expect(OPERATOR.stored + ACCOUNTS.stored).toBeLessThanOrEqual(450 * MB); // of 500
  expect(3 * (OPERATOR.sent + ACCOUNTS.sent)).toBeLessThanOrEqual(700 * MB); // of 1000, see limits.ts
});

test("every public function is known, so none misses the tests above", () => {
  const sources = import.meta.glob("../convex/*.ts", { query: "?raw", import: "default", eager: true });
  const named = Object.entries(sources).flatMap(([path, text]) =>
    [...(text as string).matchAll(/export const (\w+) = (?:query|mutation|action|httpAction)\(/g)].map(
      ([, name]) => `${path.replace(/^.*\/|\.ts$/g, "")}:${name}`,
    ),
  );
  expect(named.sort()).toEqual([
    "access:client",
    "access:me",
    "evaluations:keep",
    "evaluations:list",
    "posts:approve",
    "posts:draft",
    "posts:edit",
    "posts:list",
    "posts:markPosted",
    "posts:remove",
    "posts:sends",
    "recordings:alive",
    "recordings:change",
    "recordings:discard",
    "recordings:held",
    "recordings:push",
    "recordings:pushMore",
    "recordings:unfinished",
    "waves:attempts",
    "waves:detail",
    "waves:list",
    "waves:pulse",
    "waves:show",
  ]);
});

test("the list holds complete waves, the latest first, and nothing of their content", async () => {
  const t = yard();
  await t.mutation(internal.recordings.store, { ...recording, details });
  await t.mutation(internal.recordings.store, wave("older", 1));
  await t.mutation(internal.recordings.store, { ...wave("half", 2), more: true });
  const waves = await t.query(api.waves.list, {});
  expect(waves.map((one) => one.run_id)).toEqual([RUN, "older"]);
  expect(Object.keys(waves[0] ?? {}).sort()).toEqual(["run_id", "started_at", "status", "workflow"]);
});

test("the choice of a wave escapes its texts and marks the shown one", () => {
  const one = { run_id: `"><b>`, status: "<i>", started_at: "2026-12-01T00:00:00Z", workflow: "<script>" };
  const markup = waveOptions([one, { ...one, run_id: "b" }], "b");
  expect(markup).not.toMatch(/<(?!\/?option)/);
  expect(markup.match(/ selected/g)).toHaveLength(1);
  expect(markup).toContain('value="b" selected');
});

test("an account without a wave reads what to do, or that it has to wait", () => {
  expect(accountHint({ user: "user_1", admitted: true })).toContain("dop-yard push");
  expect(accountHint({ user: "<b>", admitted: false })).toContain("&lt;b&gt;");
  expect(room(1_240_000, ACCOUNT.stored)).toBe("1.2 of 10 MB");
});

test("a sign-in brings back the wave and the moment, and nothing else", () => {
  expect(keptSearch({ search: "?wave=a b&at=0.5&code=x&next=//evil.example" })).toBe("?wave=a+b&at=0.5");
  for (const state of [null, undefined, "x", {}, { search: 5 }]) expect(keptSearch(state)).toBe("");
});

test("a browser that refuses its storage still gets the demo", () => {
  const refuse = () => {
    throw new DOMException("denied", "SecurityError");
  };
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
  expect(expected()).toBe(false);
  for (const signedIn of [true, false]) expect(() => remember(signedIn)).not.toThrow();
  vi.stubGlobal("location", { search: "?code=x" });
  expect(expected()).toBe(true);
  vi.unstubAllGlobals();
});

test("a sign-in brings back the view, and no other one", () => {
  expect(keptSearch({ search: "?view=posts" })).toBe("?view=posts");
  expect(keptSearch({ search: "?view=//evil.example" })).toBe("");
});
