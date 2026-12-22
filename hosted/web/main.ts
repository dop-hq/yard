import { ConvexClient } from "convex/browser";
import { api } from "../convex/_generated/api";
import type { Recording } from "../convex/recording";
import { boardOrder, graph, type Layout, laneAttempts, laneRow, layout, rowHeight, sourceLabel, summary } from "./draw";
import { report, startErrorReporting } from "./errors";
import { duration } from "./format";
import { type Clock, momentFromQuery, momentOf, span, speed, type WaveView, waveAt } from "./replay";

// The hosted yard: subscribes to a recording in Convex and plays it with a clock of its own, which
// starts anew for every visitor. It writes nothing.

declare const CONVEX_URL: string;
declare const SENTRY_DSN: string;
declare const RELEASE: string;

startErrorReporting(SENTRY_DSN, RELEASE);

const FRAME_MS = 100;
const SLOW_MS = 8000;
const PHONE = matchMedia("(max-width: 899px)");

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`the page has no #${id}`);
  return element as T;
};
const scrub = $<HTMLInputElement>("scrub");
const query = new URLSearchParams(location.search);

let recording: Recording | null = null;
let plan: Layout | null = null;
let clock: Clock = { moment: 0, since: null };
let followed: string | null = null;
let hiddenWhilePlaying = false;
const html = new WeakMap<Element, string>();

/** Set an element's markup when it changed. */
function put(element: Element, markup: string): void {
  if (html.get(element) === markup) return;
  html.set(element, markup);
  element.innerHTML = markup;
}

function notice(text: string | null): void {
  $("notice").hidden = text === null;
  $("notice").textContent = text ?? "";
}

const now = (): number => {
  if (!recording) return 0;
  return momentOf(clock, performance.now(), speed(recording), span(recording).end);
};

function play(from: number): void {
  clock = { moment: from, since: performance.now() };
  render();
}

function pause(): void {
  clock = { moment: now(), since: null };
  render();
}

/** One row per lane; a row's button stays the same element, so a press or the focus survives a frame. */
function renderBoard(view: WaveView, data: Recording): void {
  const board = $("lanes");
  const rows = new Map([...board.querySelectorAll<HTMLElement>("[data-lane]")].map((row) => [row.dataset.lane, row]));
  const wanted = boardOrder(view.lanes).map((lane) => {
    const row = rows.get(lane.key) ?? document.createElement("li");
    if (!row.dataset.lane) {
      row.dataset.lane = lane.key;
      row.innerHTML = `<button type="button"></button><ol class="attempts" hidden></ol>`;
    }
    const [button, attempts] = [row.querySelector("button"), row.querySelector("ol")];
    if (!button || !attempts) return row;
    const open = followed === lane.key;
    put(button, laneRow(lane, view, data));
    button.setAttribute("aria-expanded", String(open));
    attempts.hidden = !open;
    if (open) put(attempts, laneAttempts(lane, view));
    return row;
  });
  const held = document.activeElement;
  if (wanted.length !== board.children.length || wanted.some((row, i) => board.children[i] !== row)) {
    board.replaceChildren(...wanted);
    if (held instanceof HTMLElement && board.contains(held)) held.focus({ preventScroll: true });
  }
  $("empty").hidden = wanted.length > 0;
}

function render(): void {
  if (!recording || !plan) return;
  const moment = now();
  const view = waveAt(recording, moment);
  if (view.ended) clock = { moment: view.end, since: null };
  if (!view.lanes.some((lane) => lane.key === followed)) followed = null;
  put($("summary"), summary(view));
  const box = $("graph");
  const width = box.clientWidth;
  const row = PHONE.matches ? 19 : rowHeight(plan.rows.length, box.clientHeight);
  put(box, graph(view, recording, plan, { width, names: PHONE.matches ? 112 : 176, row }, followed));
  renderBoard(view, recording);

  const playing = clock.since !== null;
  $("play").textContent = playing ? "Pause" : view.ended ? "Replay" : "Play";
  scrub.value = String(Math.round(((moment - view.start) / (view.end - view.start || 1)) * 1000));
  const position = `${duration(moment - view.start)} of ${duration(view.end - view.start)}`;
  scrub.setAttribute("aria-valuetext", `${position} of the wave`);
  $("position").textContent = position;
  document.title = `${view.lanes.filter((lane) => lane.status === "ok").length} landed · dop yard`;
}

function show(data: Recording): void {
  const first = recording === null;
  recording = data;
  plan = layout(data);
  put($("source"), sourceLabel(data));
  $("workflow").textContent = data.workflow.name;
  document.body.classList.add("ready");
  if (!first) return render();
  const { start, end } = span(data);
  const asked = momentFromQuery(query.get("at"), start, end);
  if (asked === null) return play(start);
  clock = { moment: asked, since: null };
  render();
}

$("play").addEventListener("click", () => {
  if (!recording) return;
  if (clock.since !== null) return pause();
  const { start, end } = span(recording);
  play(clock.moment >= end ? start : clock.moment);
});
scrub.addEventListener("input", () => {
  if (!recording) return;
  const { start, end } = span(recording);
  const moment = start + (Number(scrub.value) / 1000) * (end - start);
  clock = { moment, since: clock.since === null ? null : performance.now() };
  render();
});
$("lanes").addEventListener("click", (event) => {
  const row = event.target instanceof Element ? event.target.closest("button")?.closest<HTMLElement>("[data-lane]") : null;
  if (!row) return;
  followed = followed === row.dataset.lane ? null : (row.dataset.lane ?? null);
  render();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !followed) return;
  followed = null;
  render();
});
// a phone in the pocket misses nothing: the replay stands while the page is hidden
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenWhilePlaying = clock.since !== null;
    if (hiddenWhilePlaying) pause();
  } else if (hiddenWhilePlaying) {
    hiddenWhilePlaying = false;
    play(clock.moment);
  }
});
new ResizeObserver(() => render()).observe($("graph"));

let drawn = 0;
requestAnimationFrame(function frame(at) {
  requestAnimationFrame(frame);
  if (clock.since === null || at - drawn < FRAME_MS) return;
  drawn = at;
  render();
});

const client = new ConvexClient(CONVEX_URL);
const run_id = query.get("wave");
const slow = setTimeout(() => notice("The yard has not answered yet. Still trying."), SLOW_MS);
client.onUpdate(
  api.waves.show,
  run_id === null ? {} : { run_id },
  (data) => {
    clearTimeout(slow);
    notice(data ? null : run_id === null ? "No wave is stored here yet." : `There is no wave ${run_id} here.`);
    if (data) show(data);
  },
  (error) => {
    clearTimeout(slow);
    notice("The wave could not be read. Reload the page to try again.");
    report(error);
  },
);
