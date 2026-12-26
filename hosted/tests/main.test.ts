// The hosted page itself, on a stand-in for the browser: what its replay does when the wave on the
// page gives way to another one.

import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Recording as Ended, Shown } from "../convex/recording";
import demo from "../demo/recording.json";

const page = vi.hoisted(() => ({
  wave: (_data: unknown): void => {},
  flow: (_shown: boolean): void => {},
  answers: new Map<string, (value: unknown) => void>(),
}));

vi.mock("convex/browser", () => ({
  ConvexClient: class {
    onUpdate(query: never, _args: unknown, answer: (value: unknown) => void) {
      page.answers.set(getFunctionName(query), answer);
      return () => {};
    }
    query() {
      return Promise.resolve(null);
    }
  },
}));
vi.mock("../web/live", () => ({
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
vi.mock("../web/errors", () => ({ report: () => {}, startErrorReporting: () => {} }));
vi.mock("../web/signin", () => ({ expected: () => false }));

/** As much of an element as the page touches, for a wave without lanes. */
function element() {
  const listeners = new Map<string, () => void>();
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
    classList: { add: () => {}, toggle: () => {} },
    setAttribute: () => {},
    addEventListener: (type: string, listener: () => void) => void listeners.set(type, listener),
    fire: (type: string) => listeners.get(type)?.(),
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
  vi.stubGlobal("requestAnimationFrame", (frame: (at: number) => void) => setTimeout(() => frame(performance.now()), 16));
  vi.stubGlobal("CONVEX_URL", "");
  vi.stubGlobal("SENTRY_DSN", "");
  vi.stubGlobal("RELEASE", "");
  vi.stubGlobal("location", { search: "" });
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
});
