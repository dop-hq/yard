// The pane of an open attempt on the hosted page while its running wave, sent with content, shows signs
// of life, on a stand-in for the browser and the yard.

import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Attempt, Detail, Recording as Ended, Shown } from "../convex/recording";
import demo from "../demo/recording.json";
import { attemptId } from "../web/draw";

const page = vi.hoisted(() => ({
  wave: (_data: unknown, _arrived: number): void => {},
  detail: null as unknown,
  asked: 0,
}));

vi.mock("convex/browser", () => ({
  ConvexClient: class {
    onUpdate(query: never, _args: unknown, answer: (value: unknown) => void) {
      if (getFunctionName(query) === "access:me") answer(null);
      if (getFunctionName(query) === "waves:list") answer([]);
      return () => {};
    }
    query(query: never) {
      if (getFunctionName(query) !== "waves:detail") return Promise.resolve(null);
      page.asked++;
      return Promise.resolve(page.detail);
    }
  },
}));
vi.mock("../web/live", async (original) => ({
  ...(await original<typeof import("../web/live")>()),
  watchWave: (_client: unknown, _args: unknown, on: (data: unknown, arrived: number) => void) => {
    page.wave = on;
    return () => {};
  },
}));
vi.mock("../web/desk", () => ({ openDesk: () => {} }));
vi.mock("../web/errors", () => ({ report: () => {}, startErrorReporting: () => {} }));
vi.mock("../web/signin", () => ({ expected: () => false }));

/** As much of an element as the page touches to open an attempt. */
function element() {
  const listeners = new Map<string, (event: unknown) => void>();
  const written: string[] = [];
  let markup = "";
  return {
    hidden: false,
    open: false,
    dataset: {} as Record<string, string>,
    children: [] as unknown[],
    clientWidth: 800,
    clientHeight: 600,
    written,
    get innerHTML() {
      return markup;
    },
    set innerHTML(value: string) {
      markup = value;
      written.push(value);
    },
    classList: { add: () => {}, toggle: () => {} },
    setAttribute: () => {},
    addEventListener: (type: string, listener: (event: unknown) => void) => void listeners.set(type, listener),
    fire: (type: string, event?: unknown) => listeners.get(type)?.(event),
    replaceChildren: () => {},
    contains: () => false,
    show: () => {},
    close: () => {},
  };
}

/** A press on the row `key` of the lanes, or of the attempts of a lane. */
class Pressed {
  readonly dataset: { key: string };
  constructor(
    key: string,
    private readonly attempt = false,
  ) {
    this.dataset = { key };
  }
  closest(selector: string) {
    return selector === ".attempts" && !this.attempt ? null : this;
  }
}

let elements: Map<string, ReturnType<typeof element>>;
const $ = (id: string) => {
  const found = elements.get(id) ?? element();
  elements.set(id, found);
  return found;
};

const attempt: Attempt = {
  ...(demo as Ended).attempts[0]!,
  lane: "wave-0",
  started_at: "2026-12-27T10:00:00Z",
  ended_at: "2026-12-27T10:01:00Z",
};
const running: Shown = {
  version: 1,
  source: "recorded",
  workflow: (demo as Ended).workflow,
  wave: {
    run_id: "wave-0",
    status: "running",
    started_at: "2026-12-27T10:00:00Z",
    finished_at: null,
    tokens: 0,
    cost_usd: null,
    cost_usd_estimated: null,
  },
  lanes: [],
  attempts: [attempt],
  details: true,
};

const signOfLife = async (minute: number) => {
  page.wave(structuredClone(running), Date.now() + minute * 60_000);
  await vi.runOnlyPendingTimersAsync();
};
const METADATA_ONLY = "This recording holds metadata only";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime("2026-12-27T10:02:00Z");
  vi.resetModules();
  elements = new Map();
  page.detail = null;
  page.asked = 0;
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("CONVEX_URL", "");
  vi.stubGlobal("SENTRY_DSN", "");
  vi.stubGlobal("RELEASE", "");
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.stubGlobal("Element", Pressed);
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("document", {
    title: "",
    hidden: false,
    body: element(),
    getElementById: $,
    createElement: element,
    addEventListener: () => {},
  });
  await import("../web/main");
  await signOfLife(0);
  $("lanes").fire("click", { target: new Pressed("wave-0") });
  $("lanes").fire("click", { target: new Pressed(attemptId(attempt), true) });
  await vi.runOnlyPendingTimersAsync();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("an ended attempt without content keeps its text through signs of life", async () => {
  const pane = $("pane");
  expect(pane.innerHTML).toContain(METADATA_ONLY);
  pane.written.length = 0;
  for (let minute = 1; minute <= 5; minute++) await signOfLife(minute);
  expect(pane.written).toEqual([]);
  expect(page.asked).toBe(6);
});

test("content that arrives later shows without a reload", async () => {
  const { lane, flow, step_id, started_at } = attempt;
  const detail: Detail = {
    lane,
    flow,
    step_id,
    started_at,
    input: null,
    input_kind: "prompt",
    error: null,
    exit_code: null,
    outputs: [{ key: "summary", text: "it arrived" }],
    session: [],
    left_out: 0,
  };
  page.detail = detail;
  $("pane").written.length = 0;
  await signOfLife(1);
  expect($("pane").innerHTML).toContain("it arrived");
  expect($("pane").written.join("")).not.toContain("Loading.");
});
