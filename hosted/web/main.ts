import { ConvexClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import type { Attempt, Detail, Listed, Shown } from "../convex/recording";
import {
  accountHint,
  attemptHead,
  attemptId,
  attemptPane,
  attemptRow,
  boardOrder,
  graph,
  type Layout,
  laneRow,
  layout,
  room,
  SIGN_IN_FAILED,
  rowHeight,
  sourceLabel,
  summary,
  TABS,
  type Tab,
  waveLane,
  waveOptions,
} from "./draw";
import { report, startErrorReporting } from "./errors";
import { duration } from "./format";
import { openDesk } from "./desk";
import { authenticate, expected, remember, returning, session, signIn } from "./signin";
import { mayHaveContent, watchWave } from "./live";
import { type Clock, momentFromQuery, momentOf, presentOf, type Recording, span, speed, type WaveView, waveAt } from "./replay";

// The hosted yard: subscribes to a recording in Convex and plays it with a clock of its own, which
// starts anew for every visitor. It writes nothing. Visitors see the public demo; somebody who signs in
// sees the waves of their account, an ended one at its end first (ADR-0003) and a running one at the
// present moment, which moves on as changes arrive (ADR-0006).

declare const CONVEX_URL: string;
declare const SENTRY_DSN: string;
declare const RELEASE: string;

startErrorReporting(SENTRY_DSN, RELEASE);

const FRAME_MS = 100;
const TICK_MS = 1000; // how often a running wave moves on
const SLOW_MS = 8000;
const PHONE = matchMedia("(max-width: 899px)");

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`the page has no #${id}`);
  return element as T;
};
const scrub = $<HTMLInputElement>("scrub");

let recording: Shown | null = null;
let stored: Listed[] = [];
let demo = true; // the wave on the page is a public one
let plan: Layout | null = null;
/** A running wave's present moment is `Number.POSITIVE_INFINITY`: the views clamp it to their end. */
let clock: Clock = { moment: 0, since: null };
let arrived: number | null = null; // when the last change or sign of life of a running wave came
let toLatest = false; // the wave ran while on the page, so one press leads back to its latest moment
let followed: string | null = null;
let leftWhilePlaying = false; // the replay stands while another view is on the page
let opened: string | null = null; // the id of the open attempt
let tab: Tab = "output";
/** Contents by run and attempt; undefined while one loads. */
const contents = new Map<string, Detail | null | undefined>();
/** Keys of `contents` whose content was not there and is asked for again; the pane keeps its text meanwhile. */
const again = new Set<string>();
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

const running = (): boolean => recording?.wave.finished_at === null;

/** A running wave's present and since when it is quiet; undefined for an ended one. */
const present = (data: Recording) =>
  data.wave.finished_at === null ? presentOf(data, arrived, Date.now()) : undefined;

const now = (): number => {
  if (!recording) return 0;
  if (running()) return clock.moment;
  return momentOf(clock, performance.now(), speed(recording), span(recording).end);
};

function play(from: number): void {
  clock = { moment: from, since: performance.now() };
  render();
}

/** Play from `from`, or let the replay wait there while the page is hidden or shows another view. */
function begin(from: number): void {
  hiddenWhilePlaying = document.hidden;
  leftWhilePlaying = !document.hidden && $("flow").hidden;
  if (!hiddenWhilePlaying && !leftWhilePlaying) return play(from);
  clock = { moment: from, since: null };
  render();
}

function pause(): void {
  clock = { moment: now(), since: null };
  render();
}

/**
 * Fill a list with one `<li>` per item. An item keeps its elements from frame to frame, so a press
 * or the focus survives; `fill` gets the row's button and the element after it.
 */
function rows<T>(list: Element, items: [string, T][], after: string, fill: (row: HTMLElement[], item: T) => void): void {
  const had = new Map([...list.children].map((row) => [(row as HTMLElement).dataset.key, row as HTMLElement]));
  const wanted = items.map(([key, item]) => {
    const row = had.get(key) ?? document.createElement("li");
    if (!row.dataset.key) {
      row.dataset.key = key;
      row.innerHTML = `<button type="button"></button>${after}`;
    }
    fill([...row.children] as HTMLElement[], item);
    return row;
  });
  if (wanted.length === list.children.length && wanted.every((row, i) => list.children[i] === row)) return;
  const held = document.activeElement;
  list.replaceChildren(...wanted);
  if (held instanceof HTMLElement && list.contains(held)) held.focus({ preventScroll: true });
}

function renderBoard(view: WaveView, data: Shown): void {
  const own = waveLane(view, data);
  const lanes = [...boardOrder(view.lanes), ...(own ? [own] : [])];
  const items = lanes.map((lane): [string, typeof lane] => [lane.key, lane]);
  rows($("lanes"), items, `<ol class="attempts" hidden></ol>`, ([button, attempts], lane) => {
    if (!button || !attempts) return;
    const open = followed === lane.key;
    put(button, laneRow(lane, view, data));
    button.setAttribute("aria-expanded", String(open));
    attempts.hidden = !open;
    if (!open) return;
    const own = lane.attempts.map((attempt): [string, Attempt] => [attemptId(attempt), attempt]);
    rows(attempts, own, "", ([row], attempt) => {
      if (!row) return;
      put(row, attemptRow(attempt, view));
      row.setAttribute("aria-pressed", String(opened === attemptId(attempt)));
    });
  });
  $("empty").hidden = lanes.length > 0;
}

/** Fetch what the open attempt read and wrote, once; `attempt` is the one as recorded. */
function load(data: Shown, attempt: Attempt, key: string): void {
  const retry = again.delete(key);
  if (contents.has(key) && !retry) return;
  const there = mayHaveContent(data, attempt);
  contents.set(key, there ? contents.get(key) : null);
  if (!there) return;
  const { lane, flow, step_id, started_at } = attempt;
  client.query(api.waves.detail, { run_id: data.wave.run_id, lane, flow, step_id, started_at, demo }).then(
    (detail) => {
      contents.set(key, detail);
      render();
    },
    (error) => {
      contents.delete(key);
      close();
      notice("The attempt could not be read. Open it again to try once more.");
      report(error);
    },
  );
}

function renderDetail(view: WaveView, data: Shown): void {
  const panel = $<HTMLDialogElement>("detail");
  const lane = view.lanes.find((one) => one.key === followed);
  const attempts = lane?.attempts ?? (followed === data.wave.run_id ? view.steps : []);
  const attempt = attempts.find((one) => attemptId(one) === opened);
  if (!attempt) opened = null;
  document.body.classList.toggle("detail-open", attempt !== undefined);
  if (!attempt) {
    if (panel.open) panel.close();
    return;
  }
  // as recorded, not as the moment shows it
  const recorded = data.attempts.find((one) => attemptId(one) === opened) ?? attempt;
  const key = `${data.wave.run_id} ${attemptId(attempt)} ${recorded.ended_at} ${data.details}`;
  load(data, recorded, key);
  put($("detail-head"), attemptHead(attempt, view, lane?.label ?? "wave"));
  for (const name of TABS) {
    const button = $(`tab-${name}`);
    button.setAttribute("aria-selected", String(name === tab));
    button.tabIndex = name === tab ? 0 : -1;
  }
  $("pane").setAttribute("aria-labelledby", `tab-${tab}`);
  const pane = attemptPane(attempt, contents.get(key), tab, running() && recorded.ended_at === null);
  if (html.get($("pane")) !== pane) $("pane").scrollTop = 0;
  put($("pane"), pane);
  if (!panel.open) PHONE.matches ? panel.showModal() : panel.show();
}

function close(): void {
  opened = null;
  render();
}

function render(): void {
  if (!recording || !plan || $("flow").hidden) return;
  const live = present(recording);
  const view = waveAt(recording, now(), live?.present);
  const atPresent = live !== undefined && view.now >= view.end;
  if (view.ended) {
    clock = { moment: view.end, since: null };
    if (view.now >= view.end) toLatest = false;
  }
  const own = view.steps.length ? recording.wave.run_id : null;
  if (followed !== own && !view.lanes.some((lane) => lane.key === followed)) followed = null;
  put($("source"), sourceLabel(recording, live && { quiet: live.quiet, back: !atPresent }));
  put($("summary"), summary(view, atPresent ? live.quiet : null));
  renderBoard(view, recording);
  renderDetail(view, recording);
  const box = $("graph");
  const width = box.clientWidth;
  const row = PHONE.matches ? 19 : rowHeight(plan.rows.length, box.clientHeight);
  put(box, graph(view, recording, plan, { width, names: PHONE.matches ? 112 : 176, row }, followed));

  const playing = clock.since !== null;
  const button = $<HTMLButtonElement>("play");
  button.textContent = live || (toLatest && !view.ended) ? "Now" : playing ? "Pause" : view.ended ? "Replay" : "Play";
  button.disabled = atPresent;
  scrub.value = String(atPresent ? 1000 : Math.round(((view.now - view.start) / (view.end - view.start || 1)) * 1000));
  const total = duration(view.end - view.start);
  const position = atPresent ? total : `${duration(view.now - view.start)} of ${total}`;
  scrub.setAttribute("aria-valuetext", `${position} of the wave${atPresent ? ", the present" : ""}`);
  $("position").textContent = position;
  document.title = `${view.lanes.filter((lane) => lane.status === "ok").length} landed · dop yard`;
}

function renderChoice(): void {
  $("choose").hidden = stored.length < (demo ? 2 : 1);
  put($("waves"), waveOptions(stored, recording?.wave.run_id ?? null));
}

function show(data: Shown): void {
  const first = recording?.wave.run_id !== data.wave.run_id;
  const ran = !first && running();
  recording = data;
  plan = layout(data);
  document.body.classList.add("ready");
  renderChoice();
  const live = present(data);
  // nothing of the replay before goes on: not its way back to the present, not its waiting to resume
  if (first) toLatest = hiddenWhilePlaying = leftWhilePlaying = false;
  if (live) toLatest = true;
  // a running wave that is new on the page, or runs again, opens at the present
  if (live ? ran : !first) return render();
  const { start, end } = span(data, live?.present);
  const at = new URLSearchParams(location.search).get("at") ?? (demo ? null : "end");
  const asked = momentFromQuery(at, start, end);
  if (live) clock = { moment: asked === null || asked >= end ? Number.POSITIVE_INFINITY : asked, since: null };
  else if (asked === null) return begin(start);
  else clock = { moment: asked, since: null };
  render();
}

$("play").addEventListener("click", () => {
  if (!recording) return;
  const { start, end } = span(recording);
  if (running() || (toLatest && clock.moment < end)) {
    clock = { moment: running() ? Number.POSITIVE_INFINITY : end, since: null };
    return render();
  }
  if (clock.since !== null) return pause();
  play(clock.moment >= end ? start : clock.moment);
});
scrub.addEventListener("input", () => {
  if (!recording) return;
  const { start, end } = span(recording, present(recording)?.present);
  const share = Number(scrub.value) / 1000;
  const moment = running() && share >= 1 ? Number.POSITIVE_INFINITY : start + share * (end - start);
  clock = { moment, since: clock.since === null || running() ? null : performance.now() };
  render();
});
$("lanes").addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("button") : null;
  const key = button?.closest<HTMLElement>("[data-key]")?.dataset.key;
  if (!button || !key) return;
  if (button.closest(".attempts")) {
    opened = opened === key ? null : key;
  } else {
    followed = followed === key ? null : key;
    opened = null;
  }
  render();
});
$("tabs").addEventListener("click", (event) => {
  const name = event.target instanceof Element ? event.target.closest("button")?.id.replace("tab-", "") : null;
  tab = TABS.find((one) => one === name) ?? tab;
  render();
});
$("tabs").addEventListener("keydown", (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  tab = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length] ?? tab;
  render();
  $(`tab-${tab}`).focus();
});
$("detail-close").addEventListener("click", close);
$("detail").addEventListener("cancel", (event) => {
  event.preventDefault();
  close();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || $<HTMLDialogElement>("detail").matches(":modal")) return;
  if (opened) return close();
  followed = null;
  render();
});
// the panel is a sheet of its own on a phone and stands beside the lanes on a desktop
PHONE.addEventListener("change", () => {
  $<HTMLDialogElement>("detail").close();
  render();
});
// a phone in the pocket misses nothing: the replay stands while the page is hidden
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenWhilePlaying = clock.since !== null;
    if (hiddenWhilePlaying) pause();
  } else if (hiddenWhilePlaying) {
    begin(clock.moment);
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

// a running wave moves on between two changes
setInterval(() => {
  if (running() && !document.hidden) render();
}, TICK_MS);

const client = new ConvexClient(CONVEX_URL);
let unwatch = (): void => {};

/** Follow the wave the address names, else the latest one. */
function watch(): void {
  unwatch();
  const run_id = new URLSearchParams(location.search).get("wave");
  watched = run_id;
  const slow = setTimeout(() => notice("The yard has not answered yet. Still trying."), SLOW_MS);
  let answered = false;
  const stop = watchWave(
    client,
    run_id === null ? { demo } : { run_id, demo },
    (data, at) => {
      clearTimeout(slow);
      if (!data && answered) return; // the wave is being replaced; what is on the page stays
      notice(data ? null : run_id === null ? "No wave is stored here yet." : `There is no wave ${run_id} here.`);
      if (data) {
        answered = true;
        // a running wave changes often: what was read stays, and what was not there yet is asked again
        if (data.wave.finished_at !== null || data.wave.run_id !== recording?.wave.run_id) contents.clear();
        else for (const [key, detail] of contents) if (detail === null) again.add(key);
        arrived = at;
        show(data);
      }
    },
    (error) => {
      clearTimeout(slow);
      notice("The wave could not be read. Reload the page to try again.");
      report(error);
    },
  );
  unwatch = () => {
    clearTimeout(slow);
    stop();
  };
}

$("waves").addEventListener("change", (event) => {
  history.pushState(null, "", `?${new URLSearchParams({ wave: (event.target as HTMLSelectElement).value })}`);
  watch();
});
// going back from another view leaves the replay where it was
let watched = new URLSearchParams(location.search).get("wave");
window.addEventListener("popstate", () => {
  if (new URLSearchParams(location.search).get("wave") !== watched) watch();
});

type Me = FunctionReturnType<typeof api.access.me>;

/** Show the waves of the account once it has some, else the public ones. */
function follow(me: Me, waves: Listed[]): void {
  const own = Boolean(me?.admitted && waves.length);
  const changed = own === demo || !watching;
  stored = me && !own ? [] : waves;
  demo = !own;
  if (me) {
    $("hint").hidden = own;
    put($("hint"), own ? "" : accountHint(me));
  }
  put($("room"), me && own ? room(me.stored, me.quota) : "");
  renderChoice();
  if (!changed) return;
  watching = true;
  watch();
}
let watching = false;

/** Say above the demo that the sign-in did not work; it stays until one does. */
function tellTrouble(): void {
  $("hint").hidden = false;
  put($("hint"), SIGN_IN_FAILED);
}

/** The button for the account in the header; it does nothing twice. */
function offer(label: string, act: () => void): void {
  const button = $<HTMLButtonElement>("account");
  button.textContent = label;
  button.hidden = false;
  button.onclick = act;
}

const failed = (error: unknown): void => {
  tellTrouble();
  report(error);
};

/** Take up the session of a visitor who signed in here before, or offer to sign in. */
async function enter(): Promise<void> {
  const workos = await client.query(api.access.client, {});
  if (!workos) return;
  const completing = returning();
  const authkit = expected() ? await session(workos.id) : null;
  if (authkit?.getUser()) {
    remember(true);
    authenticate(client, authkit);
    offer("Sign out", () => {
      remember(false);
      authkit.signOut({ returnTo: `${location.origin}/` });
    });
  } else {
    if (completing) tellTrouble(); // WorkOS sent the visitor back, but the page got no session
    offer("Sign in", () => {
      Promise.resolve(authkit ?? session(workos.id))
        .then(signIn)
        .catch(failed);
    });
  }
}

function start(): void {
  openDesk(client, (shown) => {
    if (!shown && clock.since !== null) {
      leftWhilePlaying = true;
      pause();
    } else if (shown && leftWhilePlaying) {
      leftWhilePlaying = false;
      play(clock.moment);
    } else if (shown) render();
  });
  let me: Me | undefined;
  let waves: Listed[] | undefined;
  const settle = () => me !== undefined && waves !== undefined && follow(me, waves);
  client.onUpdate(api.access.me, {}, (answer) => {
    me = answer;
    settle();
  }, report);
  client.onUpdate(api.waves.list, {}, (answer) => {
    waves = answer;
    settle();
  }, report);
}

if (expected()) {
  const slowly = setTimeout(() => notice("The yard has not answered yet. Still trying."), SLOW_MS);
  enter()
    .catch(failed) // the page still shows the demo
    .finally(() => {
      clearTimeout(slowly);
      start();
    });
} else {
  start();
  enter().catch(report);
}
