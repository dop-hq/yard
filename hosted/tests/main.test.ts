// The hosted page itself, on a stand-in for the browser: what its replay does when the wave on the
// page gives way to another one, and what an open attempt asks the yard for.

import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Recording as Ended, Shown } from "../convex/recording";
import demo from "../demo/recording.json";

const page = vi.hoisted(() => ({
  wave: (_data: unknown): void => {},
  flow: (_shown: boolean): void => {},
  answers: new Map<string, (value: unknown) => void>(),
  asked: [] as { name: string; args: unknown }[],
}));

vi.mock("convex/browser", () => ({
  ConvexClient: class {
    onUpdate(query: never, _args: unknown, answer: (value: unknown) => void) {
      page.answers.set(getFunctionName(query), answer);
      return () => {};
    }
    query(query: never, args: unknown) {
      page.asked.push({ name: getFunctionName(query), args });
      return Promise.resolve(null);
    }
  },
}));
vi.mock("../web/live", async (original) => ({
  ...(await original<object>()),
  watchWave: (_client: unknown, _args: unknown, on: (data: unknown, arrived: number | null) => void) => {
    page.wave = (data) => on(data, null);
    return () => {};
  },
}));
vi.mock("../web/desk", () => ({
  openDesk: (_client: unknown, onFlow: (shown: boolean) => void) => {
    page.flow = onFlow;
  },
}));
// the wave's own steps get no row on the board, which this stand-in cannot hold
vi.mock("../web/draw", async (original) => ({ ...(await original<object>()), waveLane: () => null }));
vi.mock("../web/errors", () => ({ report: () => {}, startErrorReporting: () => {} }));
vi.mock("../web/signin", () => ({ expected: () => false }));

/** As much of an element as the page touches, for a wave without lanes. */
function element() {
  const listeners = new Map<string, (event?: unknown) => void>();
  return {
    hidden: false,
    disabled: false,
    textContent: "",
    innerHTML: "",
    value: "",
    open: false,
    clientWidth: 800,
    clientHeight: 600,
    children: [],
    scrollTop: 0,
    classList: { add: () => {}, toggle: () => {} },
    setAttribute: () => {},
    addEventListener: (type: string, listener: (event?: unknown) => void) => void listeners.set(type, listener),
    fire: (type: string, event?: unknown) => listeners.get(type)?.(event),
    show: () => {},
    close: () => {},
  };
}

let elements: Map<string, ReturnType<typeof element>>;
let visibility: () => void;
let hidden: boolean;

const $ = (id: string) => {
  const found = elements.get(id) ?? element();
  elements.set(id, found);
  return found;
};
const position = () => $("position").textContent;
const button = () => $("play").textContent;
const press = () => $("play").fire("click");
/** A stand-in for what was pressed in the list of lanes. */
class Pressed {
  constructor(
    private key: string,
    private attempt: boolean,
  ) {}
  closest(selector: string) {
    if (selector === ".attempts") return this.attempt ? this : null;
    return selector === "[data-key]" ? { dataset: { key: this.key } } : this;
  }
}
const pick = (key: string, attempt = false) => $("lanes").fire("click", { target: new Pressed(key, attempt) });
const pass = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);
const hide = (value: boolean) => {
  hidden = value;
  visibility();
};

const DAY = 24 * 60 * 60_000;
/** An ended wave of one minute, which the replay plays as it ran. */
const wave = (day: number): Shown => {
  const start = Date.parse("2026-12-20T10:00:00Z") + day * DAY;
  return {
    version: 1,
    source: "recorded",
    workflow: (demo as Ended).workflow,
    wave: {
      run_id: `wave-${day}`,
      status: "completed",
      started_at: new Date(start).toISOString(),
      finished_at: new Date(start + 60_000).toISOString(),
      tokens: 0,
      cost_usd: null,
      cost_usd_estimated: null,
    },
    lanes: [],
    attempts: [],
    details: false,
  };
};

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
  vi.resetModules();
  elements = new Map();
  hidden = false;
  page.asked = [];
  vi.stubGlobal("requestAnimationFrame", (frame: (at: number) => void) => setTimeout(() => frame(performance.now()), 16));
  vi.stubGlobal("CONVEX_URL", "");
  vi.stubGlobal("SENTRY_DSN", "");
  vi.stubGlobal("RELEASE", "");
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("Element", Pressed);
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.stubGlobal("document", {
    title: "",
    body: element(),
    getElementById: $,
    get hidden() {
      return hidden;
    },
    addEventListener: (type: string, listener: () => void) => {
      if (type === "visibilitychange") visibility = listener;
    },
  });
  await import("../web/main");
  page.answers.get("access:me")?.(null);
  page.answers.get("waves:list")?.([]);
  page.wave(wave(0));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ADR-0007: a running wave sends what an attempt read and wrote once it ended
test("an open attempt that still runs is not asked for", () => {
  const data = wave(1);
  const attempt = (step_id: string, ended_at: string | null) => ({
    lane: data.wave.run_id,
    flow: "wave",
    step_id,
    node_type: "agent",
    attempt: 1,
    status: ended_at === null ? "running" : "completed",
    started_at: data.wave.started_at,
    ended_at,
    runner: null,
    findings: null,
    edge: null,
    tokens: 0,
    cost_usd: null,
    cost_usd_estimated: null,
  });
  const [over, open] = [attempt("plan", data.wave.started_at), attempt("implement", null)];
  page.wave({
    ...data,
    wave: { ...data.wave, status: "running", finished_at: null },
    attempts: [over, open],
    details: true,
  });
  pick(data.wave.run_id);
  const askedFor = (one: typeof over) => {
    page.asked = [];
    pick([one.lane, one.flow, one.step_id, one.started_at].join(" "), true);
    return page.asked.filter((query) => query.name === "waves:detail").map((query) => query.args);
  };
  expect(askedFor(open)).toEqual([]);
  page.asked = [];
  page.wave({ ...data, wave: { ...data.wave, status: "running", finished_at: null }, attempts: [over, open], details: true });
  expect(page.asked.filter((query) => query.name === "waves:detail")).toEqual([]); // nor at the next change
  expect(askedFor(over)).toMatchObject([{ step_id: "plan" }]); // an ended one is
});

describe("another wave on the open page", () => {
  test("starts its replay when it arrives during one", () => {
    pass(20);
    page.wave(wave(1));
    expect([button(), position()]).toEqual(["Pause", "0s of 1m"]);
    pass(30.5);
    expect(position()).toBe("30s of 1m");
  });

  test.each([1, -1])("starts its replay when it arrives after one, %i day away", (day) => {
    pass(90);
    expect(button()).toBe("Replay");
    page.wave(wave(day));
    expect([button(), position()]).toEqual(["Pause", "0s of 1m"]);
    pass(30.5);
    expect(position()).toBe("30s of 1m");
  });

  test("starts its replay when the one before was paused", () => {
    pass(20);
    press();
    page.wave(wave(1));
    expect([button(), position()]).toEqual(["Pause", "0s of 1m"]);
  });

  test("plays again after each wave has ended", () => {
    for (const day of [0, 1]) {
      page.wave(wave(day));
      pass(90);
      expect([button(), position()]).toEqual(["Replay", "1m of 1m"]);
      press();
      pass(30.5);
      expect([button(), position()]).toEqual(["Pause", "30s of 1m"]);
      press();
      expect(button()).toBe("Play");
      press();
      pass(10.2);
      expect(position()).toBe("40s of 1m");
    }
  });

  test.each(["during", "after"])("waits for the hidden page when it arrives %s a replay", (when) => {
    pass(when === "during" ? 20 : 90);
    hide(true);
    page.wave(wave(1));
    pass(600);
    hide(false);
    expect([button(), position()]).toEqual(["Pause", "0s of 1m"]);
    pass(30.5);
    expect(position()).toBe("30s of 1m");
  });

  test.each(["during", "after"])("waits for the flow view when it arrives %s a replay", (when) => {
    pass(when === "during" ? 20 : 90);
    $("flow").hidden = true;
    page.flow(false);
    page.wave(wave(1));
    pass(600);
    $("flow").hidden = false;
    page.flow(true);
    expect([button(), position()]).toEqual(["Pause", "0s of 1m"]);
    pass(30.5);
    expect(position()).toBe("30s of 1m");
  });

  test("waits for the flow view when it arrives on a hidden page that shows another view", () => {
    pass(20);
    $("flow").hidden = true;
    page.flow(false);
    hide(true);
    page.wave(wave(1));
    hide(false);
    pass(600);
    $("flow").hidden = false;
    page.flow(true);
    expect([button(), position()]).toEqual(["Pause", "0s of 1m"]);
    pass(30.5);
    expect(position()).toBe("30s of 1m");
  });

  // a wave the address opens at a moment stands there, whatever the one before was waiting for
  test("stands at its moment when the one before waited for the hidden page", () => {
    pass(20);
    hide(true);
    location.search = "?at=0.5";
    page.wave(wave(1));
    hide(false);
    pass(10);
    expect([button(), position()]).toEqual(["Play", "30s of 1m"]);
  });

  test("stands at its moment when the one before waited for the flow view", () => {
    pass(20);
    $("flow").hidden = true;
    page.flow(false);
    location.search = "?at=0.5";
    page.wave(wave(1));
    $("flow").hidden = false;
    page.flow(true);
    pass(10);
    expect([button(), position()]).toEqual(["Play", "30s of 1m"]);
  });
});
