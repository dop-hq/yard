// A running wave on the page: what the queries return of it, what one change makes them read again,
// the present moment and its silence, and the subscriptions that keep the page up to date (ADR-0006).

import { convexTest } from "convex-test";
import { getFunctionName } from "convex/server";
import { getDocumentSize, type Value } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import type { Attempt, Lane, Recording as Ended, Shown } from "../convex/recording";
import schema from "../convex/schema";
import demo from "../demo/recording.json";
import { attemptPane, graph, laneRow, layout, sourceLabel, summary } from "../web/draw";
import { mayHaveContent, watchWave } from "../web/live";
import { presentOf, QUIET_MS, type Recording, span, waveAt } from "../web/replay";

const modules = import.meta.glob("../convex/**/*.*s");
const RUN = "followed";
const at = (minute: number) => new Date(Date.parse("2026-12-24T10:00:00Z") + minute * 60_000).toISOString();
const ms = (minute: number) => Date.parse(at(minute));
const totals = { tokens: 0, cost_usd: null, cost_usd_estimated: null };
const workflow = (demo as Ended).workflow;
const head = { source: "recorded" as const, workflow };
const running = { run_id: RUN, status: "running", started_at: at(0), finished_at: null, ...totals };
const lane = (key: string, over: Partial<Lane> = {}): Lane => ({
  key,
  label: key.toUpperCase(),
  tasks: [key],
  order: 1,
  pool: "wave/units",
  earlier: false,
  status: "running",
  park: null,
  started_at: at(1),
  finished_at: null,
  ...totals,
  ...over,
});
const attempt = (of: string, step: string, from: number, to: number | null, over: Partial<Attempt> = {}): Attempt => ({
  lane: of,
  flow: "unit",
  step_id: step,
  node_type: "agent",
  attempt: 1,
  status: to === null ? "running" : "completed",
  started_at: at(from),
  ended_at: to === null ? null : at(to),
  runner: null,
  findings: null,
  edge: null,
  ...totals,
  ...over,
});
const part = { run_id: RUN, lanes: [] as Lane[], gone: [] as string[], attempts: [] as Attempt[], details: [] };

beforeEach(() => vi.useFakeTimers({ now: ms(30) }));
afterEach(() => vi.useRealTimers());

async function followed() {
  const t = convexTest({ schema, modules });
  const ann = t.withIdentity({ subject: "user_ann", client_id: "client_1" });
  await ann.mutation(api.recordings.change, { ...part, head, wave: running });
  await ann.mutation(api.recordings.change, {
    ...part,
    lanes: [lane("a"), lane("b", { order: 2 })],
    attempts: [attempt("a", "plan", 1, 5), attempt("a", "implement", 5, null), attempt("b", "plan", 2, null)],
  });
  return { t, ann };
}

describe("the queries", () => {
  test("show and list hold a running wave, whose attempts come by lane", async () => {
    const { ann } = await followed();
    expect(await ann.query(api.waves.list, {})).toMatchObject([{ run_id: RUN, status: "running" }]);
    const shown = await ann.query(api.waves.show, {});
    expect(shown).toMatchObject({ wave: { finished_at: null }, attempts: [] });
    expect(shown?.lanes.map((one) => one.key)).toEqual(["a", "b"]);
    const of = async (key: string) => (await ann.query(api.waves.attempts, { run_id: RUN, lane: key })).map((a) => a.step_id);
    expect([await of("a"), await of("b"), await of("none")]).toEqual([["plan", "implement"], ["plan"], []]);
  });

  test("an ended wave comes whole, its attempts in start order", async () => {
    const { ann } = await followed();
    await ann.mutation(api.recordings.change, {
      ...part,
      wave: { ...running, status: "completed", finished_at: at(20) },
    });
    const shown = await ann.query(api.waves.show, { run_id: RUN });
    expect(shown?.attempts.map((a) => `${a.lane} ${a.step_id}`)).toEqual(["a plan", "b plan", "a implement"]);
  });

  test("the pulse says when the last change arrived", async () => {
    const { ann } = await followed();
    expect(await ann.query(api.waves.pulse, { run_id: RUN })).toBe(ms(30));
    vi.setSystemTime(ms(33));
    await ann.mutation(api.recordings.change, { ...part, attempts: [attempt("b", "plan", 2, 32)] });
    expect(await ann.query(api.waves.pulse, { run_id: RUN })).toBe(ms(33));
    expect(await ann.query(api.waves.pulse, { run_id: "none" })).toBeNull();
  });

  test("another account, a visitor and the demo get nothing of a running wave", async () => {
    const { t } = await followed();
    const bob = t.withIdentity({ subject: "user_bob", client_id: "client_1" });
    const ann = t.withIdentity({ subject: "user_ann", client_id: "client_1" });
    for (const [who, args] of [[bob, {}], [t, {}], [ann, { demo: true }]] as const) {
      expect(await who.query(api.waves.show, { run_id: RUN, ...args })).toBeNull();
      expect(await who.query(api.waves.attempts, { run_id: RUN, lane: "a", ...args })).toEqual([]);
      expect(await who.query(api.waves.pulse, { run_id: RUN, ...args })).toBeNull();
    }
  });
});

describe("the present", () => {
  const recording: Recording = {
    version: 1,
    ...head,
    wave: running,
    lanes: [
      lane("a"),
      lane("b", { order: 2, status: "parked", park: { kind: "question", step: "plan", reason: "Which one?" }, finished_at: at(8) }),
    ],
    attempts: [attempt("a", "plan", 1, 5, { cost_usd: 2, tokens: 10 }), attempt("a", "implement", 5, null), attempt("b", "plan", 2, 8)],
  };

  test("moves on with the page's clock until nothing arrived for a while", () => {
    expect(presentOf(recording, ms(9), ms(10))).toEqual({ present: ms(10), quiet: null });
    expect(presentOf(recording, ms(9), ms(9) + QUIET_MS)).toEqual({ present: ms(9), quiet: ms(9) });
    expect(presentOf(recording, ms(9), ms(90))).toEqual({ present: ms(9), quiet: ms(9) });
    // without a known arrival the latest time of the wave stands for it
    expect(presentOf(recording, null, ms(90))).toEqual({ present: ms(8), quiet: ms(8) });
    // a phone whose clock is behind shows nothing before it happened
    expect(presentOf(recording, ms(9), ms(3))).toEqual({ present: ms(8), quiet: null });
  });

  test("shows everything as it stands, running, with the cost of what ended", () => {
    const view = waveAt(recording, Number.POSITIVE_INFINITY, ms(12));
    expect([view.now, view.end, view.ended, view.status]).toEqual([ms(12), ms(12), false, "running"]);
    expect(view.lanes.map((one) => one.status)).toEqual(["running", "parked"]);
    expect(view.lanes[1]?.park?.reason).toBe("Which one?");
    expect([view.lanes[0]?.cost_usd, view.cost_usd]).toEqual([2, 2]);
  });

  test("a moment back shows nothing that happened later", () => {
    const view = waveAt(recording, ms(4), ms(12));
    expect(view.lanes.map((one) => [one.status, one.park, one.attempts.length])).toEqual([
      ["running", null, 1],
      ["running", null, 1],
    ]);
    expect(span(recording, ms(12))).toEqual({ start: ms(0), end: ms(12) });
  });

  test("elapsed times move on between two changes, and stand once it is quiet", () => {
    const elapsed = (clock: number) => {
      const { present } = presentOf(recording, ms(9), clock);
      const view = waveAt(recording, Number.POSITIVE_INFINITY, present);
      const first = view.lanes[0];
      if (!first) throw new Error("no lane");
      return [summary(view).match(/Elapsed<\/dt><dd>([^<]*)/)?.[1], laneRow(first, view, recording).match(/lane-time">([^<]*)/)?.[1]];
    };
    expect([elapsed(ms(10)), elapsed(ms(12)), elapsed(ms(60))]).toEqual([["10m", "9m"], ["12m", "11m"], ["9m", "8m"]]);
  });

  test("says in words that it runs, and since when nothing arrived", () => {
    const view = waveAt(recording, Number.POSITIVE_INFINITY, ms(12));
    const time = new Date(ms(9)).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    expect(summary(view)).toContain("1 lane running · 1 parked");
    expect(sourceLabel(recording, { quiet: null, back: false })).toMatch(/^<b>Running<\/b> .*shown as it stands now/);
    expect(sourceLabel(recording, { quiet: null, back: true })).toContain("an earlier moment");
    expect(summary(view, ms(9))).toContain(`Nothing arrived since ${time} · 1 parked`);
    expect(summary(view, ms(9))).not.toContain("live");
    expect(sourceLabel(recording, { quiet: ms(9), back: false })).toContain(`<b>Quiet</b> nothing arrived since ${time}`);
    expect(sourceLabel({ ...recording, source: "simulated" }, { quiet: null, back: false })).toContain("Demo data");
  });

  test("draws the graph of a running wave with a now line and no NaN", () => {
    for (const present of [ms(0), ms(12)]) {
      const view = waveAt(recording, Number.POSITIVE_INFINITY, present);
      const markup = graph(view, recording, layout(recording), { width: 390, names: 112, row: 19 }, null);
      expect(markup).toContain('class="now"');
      expect(markup).not.toMatch(/NaN|Infinity|undefined/);
    }
  });

  test("a running attempt says that its content comes at its end", () => {
    const open = recording.attempts[1] as Attempt;
    expect(attemptPane(open, null, "output", true)).toContain("once the attempt ends");
    expect(attemptPane(recording.attempts[0] as Attempt, null, "output", true)).toContain("metadata only");
  });
});

// a sign of life makes the page draw anew once a minute, and an open attempt must not be asked for each time
test("the page asks for no content that a running wave cannot hold yet", () => {
  const [open, over] = [attempt("a", "plan", 1, null), attempt("a", "plan", 1, 4)];
  const wave = (finished_at: string | null, details: boolean): Shown => ({
    version: 1,
    ...head,
    wave: { ...running, finished_at },
    lanes: [],
    attempts: [],
    details,
  });
  expect([mayHaveContent(wave(null, true), open), mayHaveContent(wave(null, true), over)]).toEqual([false, true]);
  expect(mayHaveContent(wave(at(20), true), open)).toBe(true);
  expect(mayHaveContent(wave(at(20), false), over)).toBe(false);
});

// ---------------------------------------------------------------- the subscriptions

interface Subscription {
  name: string;
  args: Record<string, unknown>;
  answer: (value: unknown) => void;
}

function fake() {
  const open = new Set<Subscription>();
  const client = {
    onUpdate(query: never, args: Record<string, unknown>, answer: (value: unknown) => void) {
      const one = { name: getFunctionName(query).replace("waves:", ""), args, answer };
      open.add(one);
      return () => void open.delete(one);
    },
  } as never;
  const names = () => [...open].map((one) => `${one.name} ${one.args.lane ?? one.args.run_id ?? "latest"}`).sort();
  const answer = async (name: string, value: unknown) => {
    const [kind, key] = name.split(" ");
    const one = [...open].find((s) => s.name === kind && (s.args.lane ?? s.args.run_id ?? "latest") === key);
    if (!one) throw new Error(`no subscription ${name}; there are ${names()}`);
    one.answer(value);
    await Promise.resolve();
  };
  return { client, names, answer };
}

const shown = (over: Partial<Shown> = {}): Shown => ({
  version: 1,
  ...head,
  wave: running,
  lanes: [lane("a")],
  attempts: [],
  details: false,
  ...over,
});

describe("watching a wave", () => {
  test("stays on the running wave it opened, and reads each lane apart", async () => {
    const yard = fake();
    const got: [Shown | null, number | null][] = [];
    const stop = watchWave(yard.client, { demo: false }, (data, arrived) => got.push([data, arrived]), () => {});
    await yard.answer("show latest", shown());
    expect(yard.names()).toEqual([`show ${RUN}`]);
    await yard.answer(`show ${RUN}`, shown());
    expect(yard.names()).toEqual(["attempts a", `attempts ${RUN}`, `pulse ${RUN}`, `show ${RUN}`]);
    await yard.answer("attempts a", [attempt("a", "plan", 1, null)]);
    await yard.answer(`attempts ${RUN}`, [attempt(RUN, "wave-review", 0, 1)]);
    expect(got).toEqual([]); // not before all of it is here
    await yard.answer(`pulse ${RUN}`, ms(3));
    expect(got.at(-1)?.[0]?.attempts.map((a) => a.step_id)).toEqual(["wave-review", "plan"]);
    expect(got.at(-1)?.[1]).toBe(ms(3));

    await yard.answer("attempts a", [attempt("a", "plan", 1, 4)]); // one lane changed
    expect(got.at(-1)?.[0]?.attempts.map((a) => a.ended_at)).toEqual([at(1), at(4)]);

    await yard.answer(`show ${RUN}`, shown({ lanes: [lane("a"), lane("b", { order: 2 })] })); // a new lane
    const before = got.length;
    expect(yard.names()).toContain("attempts b");
    await yard.answer("attempts b", []);
    expect(got.length).toBeGreaterThan(before);
    expect(got.at(-1)?.[0]?.lanes).toHaveLength(2);

    await yard.answer(`show ${RUN}`, shown({ lanes: [lane("b")] })); // and a lane that went
    expect(yard.names()).not.toContain("attempts a");

    const ended = shown({ wave: { ...running, status: "completed", finished_at: at(20) }, attempts: [attempt("a", "plan", 1, 4)] });
    await yard.answer(`show ${RUN}`, ended);
    expect(yard.names()).toEqual([`show ${RUN}`]);
    expect(got.at(-1)).toEqual([ended, null]);
    stop();
    expect(yard.names()).toEqual([]);
  });

  test.each(["lane", "run id"])("a %s named `pulse` does not take the place of the pulse", async (what) => {
    const yard = fake();
    const got: [Shown | null, number | null][] = [];
    const run = what === "run id" ? "pulse" : RUN;
    const key = what === "lane" ? "pulse" : "a";
    const data = shown({ wave: { ...running, run_id: run }, lanes: [lane(key)] });
    const stop = watchWave(yard.client, { run_id: run, demo: false }, (one, arrived) => got.push([one, arrived]), () => {});
    await yard.answer(`show ${run}`, data);
    await yard.answer(`attempts ${key}`, []);
    await yard.answer(`attempts ${run}`, []);
    await yard.answer(`pulse ${run}`, ms(3));
    expect(got).toEqual([[data, ms(3)]]);
    await yard.answer(`show ${run}`, { ...data, lanes: [] }); // the lane goes, the pulse stays
    expect(yard.names()).toEqual([`attempts ${run}`, `pulse ${run}`, `show ${run}`]);
    stop();
    expect(yard.names()).toEqual([]);
  });

  test("an ended latest wave keeps the page on the latest one", async () => {
    const yard = fake();
    const got: (Shown | null)[] = [];
    watchWave(yard.client, { demo: true }, (data) => got.push(data), () => {});
    await yard.answer("show latest", shown({ wave: { ...running, finished_at: at(20) } }));
    expect(yard.names()).toEqual(["show latest"]);
    await yard.answer("show latest", null);
    expect(got.at(-1)).toBeNull();
  });
});

// ---------------------------------------------------------------- what a change reads

test("a change of one attempt reads the wave document and one lane, not the whole wave", async () => {
  // and the tally, which `pulse` reaches by the account and the run id (ADR-0007)
  const { t, ann } = await followed();
  const lanes = Array.from({ length: 8 }, (_, i) => lane(`l${i}`, { order: 3 + i }));
  const attempts = Array.from({ length: 214 }, (_, i) => attempt(`l${i % 8}`, `step-${i}`, 6, 7));
  await ann.mutation(api.recordings.change, { ...part, lanes, attempts });
  const size = (documents: object[]) =>
    documents.reduce((sum: number, one) => sum + getDocumentSize(one as Record<string, Value>), 0);
  const stored = await t.run(async (ctx) => ({
    waves: await ctx.db.query("waves").collect(),
    tallies: await ctx.db.query("tallies").collect(),
    lanes: await ctx.db.query("lanes").collect(),
    attempts: await ctx.db.query("attempts").collect(),
  }));
  const one = stored.attempts.filter((a) => a.lane === "l0");
  // the two queries that a change of an attempt runs again: its lane's attempts and the pulse
  const read = size(stored.waves) + size(stored.tallies) + size(one);
  const whole = size(stored.waves) + size(stored.lanes) + size(stored.attempts);
  expect(one).toHaveLength(27);
  console.log(`one change reads ${read} bytes, the whole wave is ${whole}`);
  expect(read * 4).toBeLessThan(whole);
});
