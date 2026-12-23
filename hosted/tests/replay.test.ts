import { describe, expect, test } from "vitest";
import type { Recording } from "../convex/recording";
import demo from "../demo/recording.json";
import { momentFromQuery, momentOf, REPLAY_MS, span, speed, waveAt } from "../web/replay";

const recording = demo as Recording;
const { start, end } = span(recording);
const minute = (n: number) => start + n * 60_000;
const lane = (moment: number, label: string) => waveAt(recording, moment).lanes.find((l) => l.label === label);

describe("waveAt", () => {
  test("shows no lane before the first one starts", () => {
    const view = waveAt(recording, start);
    expect([view.lanes, view.steps, view.cost_usd, view.ended]).toEqual([[], [], null, false]);
  });

  test("shows a pool's later lanes as queued, and a later pool not at all", () => {
    const lanes = waveAt(recording, minute(5)).lanes;
    expect(lanes.map((l) => `${l.label} ${l.status}`)).toEqual([
      "ATLAS-11 running",
      "ATLAS-12 running",
      "ATLAS-13 running",
      "ATLAS-14 running",
      "ATLAS-15 queued",
      "ATLAS-16 queued",
    ]);
    expect(lanes.at(-1)).toMatchObject({ started_at: null, cost_usd: null, attempts: [] });
  });

  test("gives a running attempt neither its end nor its result", () => {
    const attempt = lane(minute(2), "ATLAS-11")?.attempts.at(-1);
    expect(attempt).toMatchObject({ step_id: "plan", status: "running", ended_at: null, cost_usd: null, tokens: 0 });
  });

  test("shows a loop only once its attempt ended", () => {
    const failed = recording.attempts.find((a) => a.step_id === "gate" && a.edge !== null);
    if (!failed?.ended_at) throw new Error("the demo has no failed gate");
    const at = (moment: number) =>
      waveAt(recording, moment)
        .lanes.flatMap((l) => l.attempts)
        .find((a) => a.lane === failed.lane && a.started_at === failed.started_at);
    expect(at(Date.parse(failed.ended_at) - 1)).toMatchObject({ status: "running", edge: null });
    expect(at(Date.parse(failed.ended_at))).toEqual(failed);
  });

  test("keeps the reason of a park until the lane parked", () => {
    const parked = recording.lanes.find((l) => l.status === "parked");
    if (!parked?.finished_at) throw new Error("the demo has no parked lane");
    const at = Date.parse(parked.finished_at);
    expect(lane(at - 1, parked.label)).toMatchObject({ status: "running", park: null, finished_at: null });
    expect(lane(at, parked.label)?.park?.reason).toMatch(/tile links/);
  });

  test("nothing it shows carries a time after the moment", () => {
    for (let share = 0; share < 1; share += 0.01) {
      const moment = start + share * (end - start);
      const { lanes, steps } = waveAt(recording, moment);
      const shown = [...lanes, ...lanes.flatMap((l) => l.attempts), ...steps];
      const times = JSON.stringify(shown).match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g) ?? [];
      expect(times.filter((time) => Date.parse(time) > moment)).toEqual([]);
    }
  });

  test("cost never falls, and ends at the recorded total of the wave and its lanes", () => {
    let last = 0;
    for (let share = 0; share <= 1; share += 0.02) {
      const cost = waveAt(recording, start + share * (end - start)).cost_usd ?? 0;
      expect(cost).toBeGreaterThanOrEqual(last - 1e-9);
      last = cost;
    }
    const total = [recording.wave, ...recording.lanes].reduce((all, part) => all + (part.cost_usd ?? 0), 0);
    expect(waveAt(recording, end).cost_usd).toBeCloseTo(total);
  });

  test("from the end on, everything is as recorded", () => {
    const view = waveAt(recording, end + 60_000);
    expect([view.ended, view.now]).toEqual([true, end]);
    expect(view.lanes.map(({ attempts, ...l }) => l)).toEqual(recording.lanes);
    expect(view.lanes.flatMap((l) => l.attempts).length + view.steps.length).toBe(recording.attempts.length);
  });

  test("an attempt that never ended shows as running until the wave ends", () => {
    const [first, ...rest] = recording.attempts;
    if (!first) throw new Error("no attempt");
    const open: Recording = { ...recording, attempts: [{ ...first, status: "waiting", ended_at: null }, ...rest] };
    const find = (moment: number) => {
      const view = waveAt(open, moment);
      return [...view.steps, ...view.lanes.flatMap((l) => l.attempts)].find((a) => a.started_at === first.started_at);
    };
    expect(find(end - 1)?.status).toBe("running");
    expect(find(end)?.status).toBe("waiting");
  });
});

describe("the clock", () => {
  test("a replay takes about two minutes", () => {
    const rate = speed(recording);
    expect(rate).toBeGreaterThan(40);
    expect((end - start) / rate).toBeCloseTo(REPLAY_MS);
  });

  test("a wave shorter than the replay is not stretched", () => {
    const short = { ...recording, wave: { ...recording.wave, finished_at: new Date(start + 60_000).toISOString() } };
    expect(speed(short)).toBe(1);
  });

  test("runs at its rate, stands while paused and stops at the end", () => {
    expect(momentOf({ moment: 1000, since: 50 }, 60, 40, 5000)).toBe(1400);
    expect(momentOf({ moment: 1000, since: null }, 9999, 40, 5000)).toBe(1000);
    expect(momentOf({ moment: 1000, since: 0 }, 1000, 40, 5000)).toBe(5000);
  });

  test("the address names a moment as a share of the wave, or the end", () => {
    expect(momentFromQuery("end", 0, 100)).toBe(100);
    expect(momentFromQuery("0.25", 0, 100)).toBe(25);
    for (const bad of [null, "", " ", "1.5", "-1", "soon"]) expect(momentFromQuery(bad, 0, 100)).toBeNull();
  });
});
