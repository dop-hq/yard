import { describe, expect, test } from "vitest";
import type { Detail, Recording } from "../convex/recording";
import demo from "../demo/recording.json";
import {
  attemptHead,
  attemptId,
  attemptPane,
  attemptRow,
  boardOrder,
  graph,
  laneRow,
  layout,
  sourceLabel,
  summary,
  TABS,
  waveLane,
} from "../web/draw";
import { cost, duration, esc } from "../web/format";
import { span, waveAt } from "../web/replay";

type Full = Recording & { details: Detail[] };
const recording = demo as Full;
const { start, end } = span(recording);
const size = { width: 390, names: 112, row: 19 };
const text = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const everything = (data: Full, moment: number) => {
  const view = waveAt(data, moment);
  const own = waveLane(view, data);
  const lanes = [...boardOrder(view.lanes), ...(own ? [own] : [])];
  const contents = new Map(data.details.map((detail) => [attemptId(detail), detail]));
  return [
    sourceLabel(data),
    summary(view),
    graph(view, data, layout(data), size, lanes[0]?.key ?? null),
    ...lanes.flatMap((lane) => [
      laneRow(lane, view, data),
      ...lane.attempts.flatMap((a) => [
        attemptRow(a, view),
        attemptHead(a, view, lane.label),
        ...TABS.map((tab) => attemptPane(a, contents.get(attemptId(a)) ?? null, tab)),
      ]),
    ]),
  ].join("\n");
};

describe("format", () => {
  test("durations", () => {
    expect([0, 45_000, 720_000, 3_900_000, -1, Number.NaN].map(duration)).toEqual(["0s", "45s", "12m", "1h 05m", "–", "–"]);
  });
  test("measured and estimated cost stay apart", () => {
    expect([cost(1.5, null), cost(null, 2), cost(1, 0.255), cost(null, null)]).toEqual(["$1.50", "≈$2.00", "$1.00 ≈$0.26", "–"]);
  });
  test("escapes what markup reads", () => {
    expect(esc(`<img src=x onerror="a('b')">&`)).toBe("&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
  });
});

describe("the page", () => {
  test("a finished wave shows its result, duration and cost", () => {
    expect(text(summary(waveAt(recording, end)))).toBe("Wave ended · 1 parked Landed 6 / 7 Duration 1h 34m Cost $15.30");
  });

  test("a completed wave says everything landed only when there are lanes and every current one is ok", () => {
    const allOk: Recording = {
      ...recording,
      wave: { ...recording.wave, status: "completed" },
      lanes: recording.lanes.map((lane) => ({ ...lane, status: "ok" as const, park: null })),
    };
    expect(text(summary(waveAt(allOk, end)))).toMatch(/^Wave ended · everything landed Landed 7 \/ 7/);

    const noLanes: Recording = {
      ...recording,
      wave: { ...recording.wave, status: "completed" },
      lanes: [],
      attempts: recording.attempts.filter((a) => a.lane === recording.wave.run_id),
    };
    expect(text(summary(waveAt(noLanes, end)))).toMatch(/^Wave ended Landed 0 \/ 0/);
    expect(text(summary(waveAt(noLanes, end)))).not.toContain("everything landed");
  });

  test("a closed lane is counted and listed among the stopped ones", () => {
    const lanes = recording.lanes.map((lane, i) =>
      i === recording.lanes.length - 1
        ? { ...lane, status: "closed" as const, park: null }
        : { ...lane, status: "ok" as const, park: null },
    );
    const closedWave: Recording = {
      ...recording,
      wave: { ...recording.wave, status: "completed" },
      lanes,
    };
    const view = waveAt(closedWave, end);
    const closedLane = lanes.at(-1);
    expect(text(summary(view))).toMatch(/^Wave ended · 1 closed Landed 6 \/ 7/);
    expect(text(summary(view))).not.toContain("everything landed");
    expect(boardOrder(view.lanes)[0]?.key).toBe(closedLane?.key);
  });

  test("a wave that failed after its lanes landed says so", () => {
    const attempts = recording.attempts.map((a) => (a.step_id === "final-verify" ? { ...a, status: "failed" as const } : a));
    const lanes = recording.lanes.map((lane) => ({ ...lane, status: "ok" as const, park: null }));
    const failed: Recording = { ...recording, wave: { ...recording.wave, status: "failed" }, lanes, attempts };
    expect(text(summary(waveAt(failed, end)))).toMatch(/^Wave failed at final-verify Landed 7 \/ 7/);
  });

  test("a running wave names what runs now, and never a step that ended", () => {
    const headline = (moment: number) => text(summary(waveAt(recording, moment)).split("</h1>")[0] ?? "");
    const review = recording.attempts.find((a) => a.step_id === "wave-review");
    const lanesEnd = Math.max(...recording.lanes.filter((l) => l.label !== "ATLAS-17").map((l) => Date.parse(l.finished_at ?? "")));
    if (!review?.ended_at) throw new Error("the demo has no wave-review");
    expect(headline(start)).toBe("Wave starting");
    expect(headline(Date.parse(review.started_at))).toBe("wave-review running · 1 parked");
    expect(headline(lanesEnd)).toBe("Wave running · 1 parked");
    expect(headline(Date.parse(review.ended_at))).not.toContain("wave-review");
  });

  test("a parked lane comes first and shows its reason", () => {
    const view = waveAt(recording, end);
    const [first] = boardOrder(view.lanes);
    if (!first) throw new Error("no lane");
    expect(text(laneRow(first, view, recording))).toMatch(/^ATLAS-14 parked at implement .* Old tile links would break\./);
  });

  test("a park whose reason stayed behind says so", () => {
    const view = waveAt(recording, end);
    const parked = view.lanes.find((lane) => lane.park);
    if (!parked?.park) throw new Error("no parked lane");
    const lane = { ...parked, park: { ...parked.park, reason: null } };
    expect(text(laneRow(lane, view, recording))).toContain("decision at implement; the reason stays on the machine");
  });

  test("names its source and its pace", () => {
    expect(text(sourceLabel(recording))).toBe(`Demo data Recording of a simulated wave, 47× faster · workflow ${recording.workflow.name}`);
    expect(text(sourceLabel({ ...recording, source: "recorded" }))).toBe(`Recording A wave of 21 Dec 2026, 47× faster · workflow ${recording.workflow.name}`);
  });

  test("the graph keeps its rows while the wave plays", () => {
    const rows = layout(recording).rows.map((row) => row.step ?? `[${row.flow}]`);
    expect(rows.filter((row) => row.startsWith("["))).toEqual(["[unit]", "[land]", "[repair]", "[wave]"]);
    const heights = [0, 0.5, 1].map(
      (share) => graph(waveAt(recording, start + share * (end - start)), recording, layout(recording), size, null).match(/viewBox="[^"]*"/)?.[0],
    );
    expect(new Set(heights).size).toBe(1);
  });

  test("escapes every text of a recording, at every moment", () => {
    const evil = `<b onclick="x">&'`;
    const free = new Set(["run_id", "name", "label", "reason", "kind", "runner", "step", "step_id", "flow", "entry", "land", "target", "node_type", "input", "error", "title", "text", "output", "key"]);
    const poison = (value: unknown, key = ""): unknown => {
      if (Array.isArray(value)) return value.map((item) => poison(item, key));
      if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, name === "kind" && "output" in value ? item : poison(item, name)]));
      }
      return typeof value === "string" && free.has(key) ? evil + value : value;
    };
    const poisoned = poison(recording) as Full;
    for (const share of [0.1, 0.4, 1]) {
      const markup = everything(poisoned, start + share * (end - start));
      expect(markup).toContain("&lt;b onclick=&quot;x&quot;&gt;&amp;&#39;");
      expect(markup).not.toContain("<b onclick");
    }
  });

  test("the wave's own steps have a row of their own", () => {
    const row = (moment: number) => {
      const view = waveAt(recording, moment);
      const own = waveLane(view, recording);
      return own ? text(laneRow(own, view, recording)) : null;
    };
    expect(row(start)).toBeNull();
    expect(row(end)).toMatch(/^Wave steps completed .* \$1\.17/);
    const review = recording.attempts.find((a) => a.step_id === "wave-review");
    expect(row(Date.parse(review?.started_at ?? "") + 1)).toMatch(/running .* wave-review · claude:opus/);
  });

  describe("an open attempt", () => {
    const view = waveAt(recording, end);
    const find = (step: string, status = "completed") => {
      const a = recording.attempts.find((one) => one.step_id === step && one.status === status);
      const detail = recording.details.find((one) => a && attemptId(one) === attemptId(a));
      if (!a || !detail) throw new Error(`the demo has no ${status} ${step}`);
      return { a, detail };
    };

    test("shows what went in, what came out and the session", () => {
      const { a, detail } = find("implement");
      expect(text(attemptHead(a, view, "ATLAS-11"))).toMatch(/^implement #1 ATLAS-11 · claude:sonnet completed Started 6m into the wave Took 11m/);
      expect(text(attemptPane(a, detail, "input"))).toContain("ATLAS-11: Cache map tiles on disk");
      expect(text(attemptPane(a, detail, "output"))).toBe("exit code 0");
      expect(text(attemptPane(a, detail, "session"))).toContain("Bash pytest -q tests/test_tile_cache.py 6 passed");
    });

    test("a failed gate shows its error and its log", () => {
      const { a, detail } = find("gate", "failed");
      expect(text(attemptPane(a, detail, "output"))).toBe("error simulated: 1 test failed exit code 1");
      expect(text(attemptPane(a, detail, "session"))).toContain("1 failed, 41 passed");
      expect(text(attemptPane(a, detail, "input"))).toBe("This step sent no prompt.");
    });

    test("while it runs in the replay, it shows its input and nothing of its end", () => {
      const { a, detail } = find("implement");
      const running = waveAt(recording, Date.parse(a.started_at) + 1000)
        .lanes.flatMap((lane) => lane.attempts)
        .find((one) => attemptId(one) === attemptId(a));
      if (!running) throw new Error("the attempt does not show");
      expect(attemptPane(running, detail, "input")).toContain("Cache map tiles");
      for (const tab of ["output", "session"] as const) {
        expect(text(attemptPane(running, detail, tab))).toBe(`The ${tab} shows once the attempt ends in the replay.`);
      }
    });

    test("says when a recording holds no content, and when a session was cut", () => {
      const { a, detail } = find("implement");
      expect(text(attemptPane(a, null, "session"))).toContain("metadata only");
      expect(text(attemptPane(a, { ...detail, left_out: 3 }, "session"))).toMatch(/3 later steps left out/);
    });
  });

  test("draws no NaN and no undefined", () => {
    for (let share = 0; share <= 1; share += 0.05) {
      expect(everything(recording, start + share * (end - start))).not.toMatch(/NaN|undefined|Infinity/);
    }
  });
});
