// The sign of life of a followed wave: what `recordings:alive` reads, writes and counts, whose wave it
// reaches, and what the page says of a running wave with and without it (ADR-0007).

import { convexTest } from "convex-test";
import { getDocumentSize, type Value } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { ACCOUNTS, WAVE_COPIES } from "../convex/limits";
import type { Attempt, Lane, Recording as Ended, Shown } from "../convex/recording";
import schema from "../convex/schema";
import demo from "../demo/recording.json";
import { sourceLabel, summary } from "../web/draw";
import { presentOf, QUIET_MS, waveAt } from "../web/replay";

const modules = import.meta.glob("../convex/**/*.*s");
const RUN = "20261224-1000-aaaa";
const ANN = "user_01JAAAAAAAAAAAAAAAAAAAAAAA"; // as long as a WorkOS user id
const at = (minute: number) => new Date(Date.parse("2026-12-24T10:00:00Z") + minute * 60_000).toISOString();
const ms = (minute: number) => Date.parse(at(minute));
const clockTime = (minute: number) => new Date(ms(minute)).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const totals = { tokens: 0, cost_usd: null, cost_usd_estimated: null };
const head = { source: "recorded" as const, workflow: (demo as Ended).workflow };
const running = { run_id: RUN, status: "running", started_at: at(0), finished_at: null, ...totals };
const lane: Lane = {
  key: "a",
  label: "T-1",
  tasks: ["T-1"],
  order: 1,
  pool: "wave/units",
  earlier: false,
  status: "running",
  park: null,
  started_at: at(0),
  finished_at: null,
  ...totals,
};
const attempt: Attempt = {
  lane: "a",
  flow: "unit",
  step_id: "implement",
  node_type: "agent",
  attempt: 1,
  status: "running",
  started_at: at(0),
  ended_at: null,
  runner: null,
  findings: null,
  edge: null,
  ...totals,
};
const part = { run_id: RUN, lanes: [] as Lane[], gone: [] as string[], attempts: [] as Attempt[], details: [] };
const begin = { ...part, head, wave: running, lanes: [lane], attempts: [attempt] };

beforeEach(() => vi.useFakeTimers({ now: ms(0) }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const yard = () => convexTest({ schema, modules });
type Yard = ReturnType<typeof yard>;
const as = (t: Yard, subject: string, client_id = "client_1") => t.withIdentity({ subject, client_id });

async function followed() {
  const t = yard();
  const ann = as(t, ANN);
  await ann.mutation(api.recordings.change, begin);
  return { t, ann };
}

/** Everything the database holds. */
const database = (t: Yard) =>
  t.run(async (ctx) => {
    const tables = ["waves", "lanes", "attempts", "details", "tallies", "accounts", "totals"] as const;
    return Object.fromEntries(await Promise.all(tables.map(async (name) => [name, await ctx.db.query(name).collect()] as const)));
  }) as Promise<Record<string, Record<string, Value>[]>>;

const sent = async (t: Yard) => ((await database(t)).accounts?.[0]?.sent ?? 0) as number;

/** The running wave as the page reads it, with what it says of it when its clock reads `clock`. */
async function page(who: Pick<Yard, "query">, clock: number) {
  const shown = (await who.query(api.waves.show, { run_id: RUN })) as Shown;
  const recording = { ...shown, attempts: await who.query(api.waves.attempts, { run_id: RUN, lane: "a" }) };
  const { present, quiet } = presentOf(recording, await who.query(api.waves.pulse, { run_id: RUN }), clock);
  const view = waveAt(recording, Number.POSITIVE_INFINITY, present);
  const markup = summary(view, quiet);
  return {
    quiet,
    state: sourceLabel(recording, { quiet, back: false }).match(/<b>(\w+)<\/b>/)?.[1],
    headline: markup.match(/<h1[^>]*>([^<]*)/)?.[1],
    elapsed: markup.match(/Elapsed<\/dt><dd>([^<]*)/)?.[1],
    now: view.now,
  };
}

describe("the page", () => {
  test("says Running and moves on through a step of 30 minutes that changes nothing", async () => {
    const { ann } = await followed();
    for (let minute = 1; minute <= 30; minute++) {
      vi.setSystemTime(ms(minute));
      await ann.mutation(api.recordings.alive, { run_id: RUN });
      // just before the next sign the page still runs on its own clock
      expect(await page(ann, ms(minute) + 59_000)).toMatchObject({
        quiet: null,
        state: "Running",
        headline: "1 lane running",
        now: ms(minute) + 59_000,
      });
    }
    expect((await page(ann, ms(30))).elapsed).toBe("30m");
  });

  test("says since when nothing arrived, a few minutes after the signs stop", async () => {
    const { ann } = await followed();
    for (let minute = 1; minute <= 10; minute++) {
      vi.setSystemTime(ms(minute));
      await ann.mutation(api.recordings.alive, { run_id: RUN });
    }
    expect(await page(ann, ms(10) + QUIET_MS - 1)).toMatchObject({ quiet: null, state: "Running" });
    expect(await page(ann, ms(10) + QUIET_MS)).toMatchObject({
      quiet: ms(10),
      state: "Quiet",
      headline: `Nothing arrived since ${clockTime(10)}`,
      elapsed: "10m",
      now: ms(10),
    });
  });

  test("says Quiet of a wave whose follow sends no sign of life, as before", async () => {
    const { ann } = await followed();
    expect(await page(ann, ms(4))).toMatchObject({ quiet: null, state: "Running" });
    expect(await page(ann, ms(30))).toMatchObject({ quiet: ms(0), state: "Quiet" });
  });
});

describe("the sign of life", () => {
  test("takes its owner from the token", async () => {
    const { t, ann } = await followed();
    for (const nobody of [t, as(t, ANN, "client_2")]) {
      await expect(nobody.mutation(api.recordings.alive, { run_id: RUN })).rejects.toThrow("sign in first");
    }
    await expect(ann.mutation(api.recordings.alive, { run_id: RUN, owner: "user_bob" } as never)).rejects.toThrow("owner");
    const before = await database(t);
    vi.setSystemTime(ms(1));
    const bob = as(t, "user_bob");
    await bob.mutation(api.recordings.alive, { run_id: RUN }); // Bob holds no such wave
    expect(await database(t)).toEqual(before);
    await bob.mutation(api.recordings.change, begin); // the same run id in Bob's account
    vi.setSystemTime(ms(2));
    await bob.mutation(api.recordings.alive, { run_id: RUN });
    expect(await ann.query(api.waves.pulse, { run_id: RUN })).toBe(ms(0));
    expect(await bob.query(api.waves.pulse, { run_id: RUN })).toBe(ms(2));
    expect(await t.query(api.waves.pulse, { run_id: RUN })).toBeNull();
    expect(await ann.query(api.waves.pulse, { run_id: RUN, demo: true })).toBeNull();
    vi.stubEnv("YARD_ACCOUNTS", "user_bob");
    await expect(ann.mutation(api.recordings.alive, { run_id: RUN })).rejects.toThrow("your account yet");
  });

  test("writes the tally's arrival and counts, and needs nothing else of the wave", async () => {
    const { t, ann } = await followed();
    await t.run(async (ctx) => {
      // without them the sign arrives all the same, so it does not read them
      for (const name of ["waves", "lanes", "attempts"] as const) {
        for (const row of await ctx.db.query(name).collect()) await ctx.db.delete(row._id);
      }
    });
    const before = await database(t);
    vi.setSystemTime(ms(7));
    await ann.mutation(api.recordings.alive, { run_id: RUN });
    const after = await database(t);
    expect(after.tallies).toEqual([{ ...before.tallies?.[0], arrived: ms(7) }]);
    const count = (after.accounts?.[0]?.sent as number) - (before.accounts?.[0]?.sent as number);
    expect(count).toBeGreaterThan(0);
    expect(after.accounts).toEqual([{ ...before.accounts?.[0], sent: (before.accounts?.[0]?.sent as number) + count }]);
    expect(after.totals).toEqual([{ ...before.totals?.[0], sent: (before.totals?.[0]?.sent as number) + count }]);
    // nor does the page, which asks again with every sign
    expect(await ann.query(api.waves.pulse, { run_id: RUN })).toBe(ms(7));
  });

  test("counts the tally it writes anew, about 0.7 kB, and 0.34 MB for a wave of 8 hours at most", async () => {
    const { t, ann } = await followed();
    const before = await sent(t);
    await ann.mutation(api.recordings.alive, { run_id: RUN });
    const one = (await sent(t)) - before;
    const { _id, _creationTime, ...tally } = (await database(t)).tallies?.[0] ?? {};
    expect(one).toBe(WAVE_COPIES * getDocumentSize(tally));
    const eightHours = 8 * 60 * one; // one a minute, when not one step ends
    console.log(`a sign of life counts ${one} bytes, 8 hours of them ${eightHours}`);
    // the figures convex/limits.ts states
    expect(one).toBeLessThanOrEqual(720);
    expect(eightHours).toBeLessThanOrEqual(345_000);
  });

  test("makes an open page read the tally and the account's row anew, about 0.19 MB for a wave of 8 hours", async () => {
    const { t, ann } = await followed();
    const read = async () => {
      const { tallies, accounts } = await database(t);
      return [tallies?.[0], accounts?.[0]] as [Record<string, Value>, Record<string, Value>];
    };
    const [tally, account] = await read();
    const me = await ann.query(api.access.me, {});
    vi.setSystemTime(ms(1));
    await ann.mutation(api.recordings.alive, { run_id: RUN });
    const after = await read();
    // both rows differ, so the queries that read them run again: `waves:pulse` and `access:me`
    expect(after[0]).not.toEqual(tally);
    expect(after[1]).not.toEqual(account);
    expect(await ann.query(api.access.me, {})).toEqual(me);
    const eightHours = 8 * 60 * (getDocumentSize(after[0]) + getDocumentSize(after[1]));
    // the figure convex/limits.ts states
    expect(eightHours).toBeGreaterThan(180_000);
    expect(eightHours).toBeLessThanOrEqual(195_000);
  });

  test("is refused once the month's allowance or the yard is used up, and arrives no more", async () => {
    const { t, ann } = await followed();
    const fill = (table: "accounts" | "totals", bytes: number) =>
      t.run(async (ctx) => {
        const row = await ctx.db.query(table).first();
        if (row) await ctx.db.patch(row._id, { sent: bytes });
      });
    await fill("totals", ACCOUNTS.sent);
    vi.setSystemTime(ms(1));
    await expect(ann.mutation(api.recordings.alive, { run_id: RUN })).rejects.toThrow("this yard is full");
    await fill("accounts", 15_000_000);
    await expect(ann.mutation(api.recordings.alive, { run_id: RUN })).rejects.toThrow("has sent its 15 MB for this month");
    expect(await ann.query(api.waves.pulse, { run_id: RUN })).toBe(ms(0));
  });

  test("reaches no wave that left the account, and the one that took its place once it changes", async () => {
    const { t, ann } = await followed();
    const pushed = { version: 1 as const, ...head, wave: { ...running, finished_at: at(1) }, lanes: [lane], attempts: [] };
    for (const leave of [
      () => ann.mutation(api.recordings.discard, { run_id: RUN }),
      () => ann.mutation(api.recordings.push, pushed),
    ]) {
      await ann.mutation(api.recordings.change, { ...begin, wave: running });
      await leave();
      // not even before the rows of the wave that left are deleted
      const before = await database(t);
      await ann.mutation(api.recordings.alive, { run_id: RUN });
      expect(await database(t)).toEqual(before);
    }
    await ann.mutation(api.recordings.change, { ...part, wave: running }); // a resume of the pushed wave
    vi.setSystemTime(ms(5));
    await ann.mutation(api.recordings.alive, { run_id: RUN });
    expect(await ann.query(api.waves.pulse, { run_id: RUN })).toBe(ms(5));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await database(t)).tallies).toHaveLength(1);
  });

  test("leaves a tally that names no account yet, until a change names it", async () => {
    const { t, ann } = await followed();
    await t.run(async (ctx) => {
      // as the yard kept it before the sign of life
      const tally = await ctx.db.query("tallies").first();
      if (tally) await ctx.db.patch("tallies", tally._id, { owner: undefined, run_id: undefined });
    });
    expect(await ann.query(api.waves.pulse, { run_id: RUN })).toBe(ms(0));
    const before = await database(t);
    vi.setSystemTime(ms(1));
    await ann.mutation(api.recordings.alive, { run_id: RUN });
    expect(await database(t)).toEqual(before);
    await ann.mutation(api.recordings.change, { ...part, attempts: [attempt] });
    vi.setSystemTime(ms(9));
    await ann.mutation(api.recordings.alive, { run_id: RUN });
    expect(await ann.query(api.waves.pulse, { run_id: RUN })).toBe(ms(9));
  });
});
