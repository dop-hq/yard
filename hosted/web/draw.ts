import type { Attempt, Detail, Listed } from "../convex/recording";
import { cost, duration, esc, plural } from "./format";
import { type LaneView, type Recording, span, speed, sum, type WaveView } from "./replay";

// What the page shows at a moment, as markup. Every text of a recording passes `esc`.

const ms = (iso: string): number => Date.parse(iso);
const STOPPED = new Set(["parked", "interrupted", "failed", "not_started", "closed"]);
const STATES: Record<string, string> = {
  ok: "landed",
  not_started: "not started",
};
export const stateWord = (status: string): string => STATES[status] ?? status;
const tone = (status: string): string =>
  status === "ok" || status === "completed"
    ? "ok"
    : status === "parked" || status === "interrupted"
      ? "wait"
      : status === "closed"
        ? "idle"
        : STOPPED.has(status)
          ? "fail"
          : status === "running"
            ? "run"
            : "idle";

// ------------------------------------------------------------------ the summary

const current = (lanes: LaneView[]): LaneView[] => lanes.filter((lane) => !lane.earlier);

/** A time of day in the reader's own zone, with the day when it is not today. */
function clockTime(at: number): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (when.toDateString() === new Date().toDateString()) return time;
  return `${when.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
}

function headline(view: WaveView, quiet: number | null): string {
  const lanes = current(view.lanes);
  const count = (...states: string[]) => lanes.filter((lane) => states.includes(lane.status)).length;
  const parked = count("parked");
  const interrupted = count("interrupted");
  const failed = count("failed", "not_started");
  const closed = count("closed");
  const stopped = [
    parked ? `${parked} parked` : "",
    interrupted ? `${interrupted} interrupted` : "",
    failed ? `${failed} failed` : "",
    closed ? `${closed} closed` : "",
  ].filter(Boolean);
  if (quiet !== null) return [`Nothing arrived since ${clockTime(quiet)}`, ...stopped].join(" · ");
  if (view.ended && view.status === "completed") {
    const allLanded = lanes.length > 0 && lanes.every((lane) => lane.status === "ok");
    return ["Wave ended", ...(stopped.length ? stopped : allLanded ? ["everything landed"] : [])].join(" · ");
  }
  if (view.ended) {
    const last = view.steps.at(-1);
    const at = last?.status === "failed" ? ` at ${last.step_id}` : "";
    return [`Wave ${stateWord(view.status)}${at}`, ...stopped].join(" · ");
  }
  const running = count("running");
  if (running) return [`${plural(running, "lane")} running`, ...stopped].join(" · ");
  const step = view.steps.find((attempt) => attempt.ended_at === null);
  const begun = lanes.length > 0 || view.steps.length > 0;
  return [step ? `${step.step_id} running` : begun ? "Wave running" : "Wave starting", ...stopped].join(" · ");
}

/** The result line and figures; `quiet` is since when nothing of a running wave arrived, at its present moment. */
export function summary(view: WaveView, quiet: number | null = null): string {
  const lanes = current(view.lanes);
  const landed = lanes.filter((lane) => lane.status === "ok").length;
  const figure = (label: string, value: string) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`;
  return `<h1 class="headline${view.ended || quiet !== null ? "" : " live"}">${esc(headline(view, quiet))}</h1>
    <dl class="figures">
      ${figure("Landed", `${landed} / ${lanes.length}`)}
      ${figure(view.ended ? "Duration" : "Elapsed", duration(view.now - view.start))}
      ${figure("Cost", cost(view.cost_usd, view.cost_usd_estimated))}
    </dl>`;
}

/** What the page shows of a running wave: since when nothing arrived, and whether an earlier moment. */
export interface Live {
  quiet: number | null;
  back: boolean;
}

/** Where the data comes from, and how fast it plays or that it runs (ADR-0002, H5; ADR-0006). */
export function sourceLabel(recording: Recording, live?: Live): string {
  const flow = ` · workflow ${esc(recording.workflow.name)}`;
  const simulated = recording.source === "simulated";
  if (recording.wave.finished_at === null) {
    const demo = simulated ? "<b>Demo data</b> " : "";
    const what = live?.back
      ? "an earlier moment of a running wave"
      : live && live.quiet !== null
        ? `nothing arrived since ${esc(clockTime(live.quiet))}, so its times stand there`
        : "shown as it stands now";
    // without news it may have stopped, so the page claims no more than it knows
    const state = live && !live.back && live.quiet !== null ? "Quiet" : "Running";
    return `${demo}<b>${state}</b> ${what}${flow}`;
  }
  const rate = speed(recording);
  const pace = rate > 1 ? `${Math.round(rate)}× faster` : "at its own pace";
  if (simulated) return `<b>Demo data</b> Recording of a simulated wave, ${pace}${flow}`;
  const day = new Date(recording.wave.started_at).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });
  return `<b>Recording</b> A wave of ${esc(day)}, ${pace}${flow}`;
}

/** The stored waves as the options of a select, the shown one chosen; times are the reader's own. */
export function waveOptions(waves: Listed[], shown: string | null): string {
  return waves
    .map(({ run_id, status, started_at, workflow }) => {
      const time = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } as const;
      const label = `${new Date(started_at).toLocaleString("en-GB", time)} · ${workflow} · ${status}`;
      return `<option value="${esc(run_id)}"${run_id === shown ? " selected" : ""}>${esc(label)}</option>`;
    })
    .join("");
}

/** What an account keeps of its quota; the server says it in bytes. */
export const room = (stored: number, quota: number): string =>
  `${(stored / 1e6).toFixed(1)} of ${Math.round(quota / 1e6)} MB`;

export const SIGN_IN_FAILED =
  "The sign-in did not work, so you see the demo. Try it again; if it fails again, WorkOS may not allow this address.";

/** What a signed-in visitor sees above the demo while their account shows no wave of its own. */
export function accountHint(me: { user: string; admitted: boolean }): string {
  return me.admitted
    ? "Your account holds no wave yet. Send one with <code>dop-yard login</code> and <code>dop-yard push</code>; until then you see the demo."
    : `This yard takes no waves of your account yet, so you see the demo. Your id is <code>${esc(me.user)}</code>.`;
}

// ------------------------------------------------------------------ the departure board

/** The lanes in the order the board lists them: stopped lanes first, they wait for a person. */
export const boardOrder = (lanes: LaneView[]): LaneView[] =>
  [...lanes].sort((a, b) => Number(STOPPED.has(b.status)) - Number(STOPPED.has(a.status)) || a.order - b.order);

function lastLoop(lane: LaneView, recording: Recording): string {
  const attempt = lane.attempts.filter((a) => a.edge).at(-1);
  if (!attempt?.edge) return "";
  const steps = recording.workflow.flows.find((flow) => flow.name === attempt.flow)?.steps;
  const max = steps?.find((step) => step.step_id === attempt.step_id)?.[attempt.edge.edge]?.max;
  return `loop ${attempt.step_id} → ${attempt.edge.target} ${attempt.edge.count}${max ? `/${max}` : ""}`;
}

function whatNow(lane: LaneView, recording: Recording): string {
  const last = lane.attempts.at(-1);
  if (lane.status === "queued") return "waits for a free lane";
  if (lane.park) {
    const at = lane.park.step ? ` at ${lane.park.step}` : "";
    return lane.park.reason ?? `${lane.park.kind}${at}; the reason stays on the machine`;
  }
  const loop = lastLoop(lane, recording);
  const own = lane.key === recording.wave.run_id; // the wave's own steps pause while its lanes run
  if (lane.status === "running" && last && (!own || last.ended_at === null)) {
    return [`${last.step_id}${last.attempt > 1 ? ` #${last.attempt}` : ""}`, last.runner, loop].filter(Boolean).join(" · ");
  }
  if (lane.status === "failed" && last) return [`stopped at ${last.step_id}`, loop].filter(Boolean).join(" · ");
  return loop;
}

/** What a lane's row shows; the page puts it into the row's button. */
export function laneRow(lane: LaneView, view: WaveView, recording: Recording): string {
  const from = lane.started_at === null ? Number.NaN : ms(lane.started_at);
  const to = lane.finished_at === null ? view.now : ms(lane.finished_at);
  const note = whatNow(lane, recording);
  const where = lane.park?.step ? ` <small>at ${esc(lane.park.step)}</small>` : "";
  return `<span class="lane-name">${esc(lane.label)}${lane.earlier ? " <small>earlier run</small>" : ""}</span>
    <span class="lane-state ${tone(lane.status)}">${esc(stateWord(lane.status))}${where}</span>
    <span class="lane-time">${duration(to - from)}</span>
    <span class="lane-cost">${cost(lane.cost_usd, lane.cost_usd_estimated).split(" ").map((part) => `<span>${esc(part)}</span>`).join(" ")}</span>
    ${note ? `<span class="lane-note${lane.park ? " wait" : ""}">${esc(note)}</span>` : ""}`;
}

/** The wave's own steps as a row of the board, beside its lanes; null before the first one started. */
export function waveLane(view: WaveView, recording: Recording): LaneView | null {
  const { wave } = recording;
  if (!view.steps.length) return null;
  return {
    ...(view.ended ? wave : sum(view.steps)),
    key: wave.run_id,
    label: "Wave steps",
    tasks: [],
    order: 0,
    pool: null,
    earlier: false,
    status: view.status,
    park: null,
    started_at: view.steps[0]?.started_at ?? null,
    finished_at: view.ended ? wave.finished_at : null,
    attempts: view.steps,
  };
}

export const attemptId = (a: Pick<Attempt, "lane" | "flow" | "step_id" | "started_at">): string =>
  [a.lane, a.flow, a.step_id, a.started_at].join(" ");

const took = (a: Attempt, view: WaveView): string =>
  duration((a.ended_at === null ? view.now : ms(a.ended_at)) - ms(a.started_at));

/** One attempt of a followed lane; the page puts it into a button that opens the attempt. */
export function attemptRow(a: Attempt, view: WaveView): string {
  const notes = [
    a.runner,
    a.findings === null ? null : plural(a.findings, "finding"),
    a.edge ? `back to ${a.edge.target}` : null,
  ].filter(Boolean);
  return `<span class="step ${esc(a.status)}">${esc(a.flow)} · ${esc(a.step_id)} #${a.attempt}</span><span>${took(a, view)}</span><small>${esc(notes.join(" · "))}</small>`;
}

// ------------------------------------------------------------------ an open attempt

export type Tab = "input" | "output" | "session";
export const TABS: Tab[] = ["input", "output", "session"];

/** The head of an open attempt: what ran, how it ended, and what the recording's metadata says. */
export function attemptHead(a: Attempt, view: WaveView, label: string): string {
  const facts: [string, string][] = [
    ["Started", `${duration(ms(a.started_at) - view.start)} into the wave`],
    [a.ended_at === null ? "Running for" : "Took", took(a, view)],
    ["Tokens", a.tokens ? a.tokens.toLocaleString("en-US") : "–"],
    ["Cost", cost(a.cost_usd, a.cost_usd_estimated)],
  ];
  if (a.findings !== null) facts.push(["Findings", String(a.findings)]);
  if (a.edge) facts.push(["Loop", `back to ${a.edge.target}, round ${a.edge.count}`]);
  return `<h2 id="detail-title">${esc(a.step_id)} #${a.attempt} <small>${esc(label)} · ${esc(a.runner ?? a.node_type)}</small> <span class="state ${tone(a.status === "completed" ? "ok" : a.status === "waiting" ? "parked" : a.status)}">${esc(a.status)}</span></h2>
    <dl>${facts.map(([name, value]) => `<div><dt>${name}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>`;
}

const block = (title: string, text: string): string => `<h3>${esc(title)}</h3><pre>${esc(text)}</pre>`;
const muted = (text: string): string => `<p class="muted">${esc(text)}</p>`;

function sessionStep(step: Detail["session"][number]): string {
  const { kind, title, text, output, failed } = step;
  if (kind === "raw") return `<pre>${esc(text)}</pre>`;
  if (kind === "session") return `<p class="divider">Session started · ${esc(title)}</p>`;
  if (kind === "result") {
    return `<p class="divider${failed ? " bad" : ""}">Session ${failed ? "failed" : "ended"} · ${esc(title)}</p>${text ? `<p class="say">${esc(text)}</p>` : ""}`;
  }
  if (kind === "text") return `<p class="say">${title ? `<b>${esc(title)}:</b> ` : ""}${esc(text.trim())}</p>`;
  const short = text !== "" && !text.includes("\n") && text.length <= 140;
  const body = [short ? "" : text, output].filter(Boolean).join("\n\n— output —\n");
  const head = `<b>${esc(title)}</b>${short ? ` <code>${esc(text)}</code>` : ""}${failed ? ` <span class="bad">failed</span>` : ""}`;
  return body ? `<details><summary>${head}</summary><pre>${esc(body)}</pre></details>` : `<p class="call">${head}</p>`;
}

/**
 * What a tab of an open attempt shows. `detail` is undefined while it loads, null when there is none;
 * `running` says that its wave still runs, so content may yet come.
 */
export function attemptPane(a: Attempt, detail: Detail | null | undefined, tab: Tab, running = false): string {
  if (detail === undefined) return muted("Loading.");
  if (detail === null && running && a.ended_at === null) {
    return muted("Nothing of this attempt is here yet. Content, where the wave is sent with it, comes once the attempt ends.");
  }
  if (detail === null) return muted("This recording holds metadata only: no prompt, output or session.");
  if (tab === "input") {
    return detail.input === null ? muted("This step sent no prompt.") : block(detail.input_kind, detail.input);
  }
  if (a.ended_at === null) return muted(`The ${tab} shows once the attempt ends${running ? "" : " in the replay"}.`);
  if (tab === "output") {
    const parts = [
      detail.error === null ? "" : block("error", detail.error),
      detail.exit_code === null ? "" : block("exit code", String(detail.exit_code)),
      ...detail.outputs.map(({ key, text }) => block(key, text)),
    ];
    return parts.join("") || muted("This step declared no outputs.");
  }
  if (!detail.session.length && !detail.left_out) return muted("This step left no session.");
  const more = detail.left_out ? muted(`${plural(detail.left_out, "later step")} left out of the recording.`) : "";
  return detail.session.map(sessionStep).join("") + more;
}

// ------------------------------------------------------------------ the train graph

interface Row {
  flow: string;
  step: string | null; // null for the band that names the flow
}

export interface Layout {
  rows: Row[];
  /** An attempt's track in its row: attempts that overlap on one step lie side by side. */
  track: Map<string, number>;
  tracks: Map<string, number>;
}

const node = (flow: string, step: string): string => `${flow}/${step}`;
const attemptKey = (a: Attempt): string => `${a.lane} ${a.flow}/${a.step_id} ${a.started_at}`;

/** The pool steps of the wave, each from its first lane's start to its last lane's end. */
function poolRuns(lanes: LaneView[], runId: string): Attempt[] {
  const pools = [...new Set(lanes.map((lane) => lane.pool).filter((pool) => pool !== null))];
  return pools.flatMap((pool) => {
    const own = lanes.filter((lane) => lane.pool === pool);
    const starts = own.flatMap((lane) => (lane.started_at === null ? [] : [lane.started_at])).sort();
    const ends = own.flatMap((lane) => (lane.finished_at === null ? [] : [lane.finished_at])).sort();
    const [flow = "", step_id = ""] = pool.split("/");
    if (!starts[0]) return [];
    const open = ends.length < own.length;
    return {
      lane: runId,
      flow,
      step_id,
      node_type: "pool",
      attempt: 1,
      status: open ? ("running" as const) : ("completed" as const),
      started_at: starts[0],
      ended_at: open ? null : (ends.at(-1) ?? null),
      runner: null,
      tokens: 0,
      cost_usd: null,
      cost_usd_estimated: null,
      findings: null,
      edge: null,
    };
  });
}

/**
 * The rows of the graph and each attempt's track, from the whole recording, so nothing moves while
 * it plays: the flows a unit walks first, then landing, then what loops call, the wave's own last.
 */
export function layout(recording: Recording): Layout {
  const { workflow, lanes, attempts, wave } = recording;
  const all = [...attempts, ...poolRuns(lanes.map((lane) => ({ ...lane, attempts: [] })), wave.run_id)];
  const pooled = new Set(workflow.flows.flatMap((flow) => flow.steps.map((step) => step.run)));
  const rank = (name: string) => (name === workflow.entry ? 3 : pooled.has(name) ? 0 : name === workflow.land ? 1 : 2);
  const names = [...new Set([...workflow.flows.map((flow) => flow.name), ...all.map((a) => a.flow)])];
  const rows: Row[] = names
    .filter((name) => all.some((a) => a.flow === name))
    .sort((a, b) => rank(a) - rank(b))
    .flatMap((name) => {
      const declared = workflow.flows.find((flow) => flow.name === name)?.steps.map((step) => step.step_id) ?? [];
      const steps = new Set([...declared, ...all.filter((a) => a.flow === name).map((a) => a.step_id)]);
      return [{ flow: name, step: null }, ...[...steps].map((step) => ({ flow: name, step }))];
    });
  const track = new Map<string, number>();
  const ends = new Map<string, number[]>();
  for (const a of [...all].sort((x, y) => ms(x.started_at) - ms(y.started_at))) {
    const busy = ends.get(node(a.flow, a.step_id)) ?? [];
    const free = busy.findIndex((end) => end <= ms(a.started_at));
    const at = free < 0 ? busy.length : free;
    busy[at] = a.ended_at === null ? Number.POSITIVE_INFINITY : ms(a.ended_at);
    ends.set(node(a.flow, a.step_id), busy);
    track.set(attemptKey(a), at);
  }
  return { rows, track, tracks: new Map([...ends].map(([key, busy]) => [key, busy.length])) };
}

export interface Size {
  width: number;
  /** The width of the timetable, the step names left of the plot. */
  names: number;
  row: number;
}

export const AXIS_H = 24;
const PAD = 8;

/** The row height that fills `height`, within what stays readable. */
export const rowHeight = (rows: number, height: number): number =>
  Math.max(18, Math.min(34, Math.floor((height - AXIS_H) / rows)));

function ticks(length: number, width: number): number[] {
  const minutes = [1, 2, 5, 10, 15, 20, 30, 60, 120, 240, 480, 720, 1440];
  const most = Math.max(2, Math.floor(width / 64));
  const step = (minutes.find((m) => length / (m * 60_000) <= most) ?? 2880) * 60_000;
  return Array.from({ length: Math.floor(length / step) + 1 }, (_, i) => i * step);
}

export function graph(view: WaveView, recording: Recording, plan: Layout, size: Size, followed: string | null): string {
  const { start, end } = view;
  const { width, names, row: h } = size;
  const height = AXIS_H + plan.rows.length * h;
  const plot = width - names;
  const x = (t: number) => names + PAD + ((t - start) / (end - start || 1)) * (plot - PAD * 2);
  const top = new Map(plan.rows.map((row, i) => [row.step === null ? "" : node(row.flow, row.step), AXIS_H + i * h]));
  const n = (value: number) => value.toFixed(1);

  const pools = poolRuns(view.lanes, recording.wave.run_id);
  const steps = [...view.steps, ...pools].sort((a, b) => ms(a.started_at) - ms(b.started_at));
  const busy = new Set(
    [...steps, ...view.lanes.flatMap((lane) => lane.attempts)]
      .filter((a) => a.ended_at === null && !view.ended)
      .map((a) => node(a.flow, a.step_id)),
  );

  const sheet: string[] = [];
  const labels: string[] = [];
  plan.rows.forEach((row, i) => {
    const y = AXIS_H + i * h;
    const middle = n(y + h / 2 + 4.5);
    if (row.step === null) {
      sheet.push(`<rect class="band" x="0" y="${y}" width="${width}" height="${h}"/>`);
      labels.push(`<text class="flow-name" x="12" y="${middle}">${esc(row.flow)}</text>`);
      return;
    }
    const hot = busy.has(node(row.flow, row.step));
    if (hot) sheet.push(`<rect class="hot" x="0" y="${y}" width="${width}" height="${h}"/>`);
    sheet.push(`<line class="rule" x1="0" y1="${y}" x2="${width}" y2="${y}"/>`);
    labels.push(`<text class="step-name" x="12" y="${middle}">${esc(row.step)}</text>`);
  });
  for (const at of ticks(end - start, plot)) {
    const tx = n(x(start + at));
    sheet.push(`<line class="grid" x1="${tx}" y1="${AXIS_H}" x2="${tx}" y2="${height}"/>`);
    if (x(start + at) < width - 18) {
      sheet.push(`<text class="tick" x="${tx}" y="16" text-anchor="middle">${at === 0 ? "0" : esc(tickLabel(at))}</text>`);
    }
  }
  sheet.push(`<line class="edge" x1="${names}" y1="0" x2="${names}" y2="${height}"/>`);
  if (!view.ended) sheet.push(`<line class="now" x1="${n(x(view.now))}" y1="${AXIS_H - 6}" x2="${n(x(view.now))}" y2="${height}"/>`);

  const place = (a: Attempt) => {
    const key = node(a.flow, a.step_id);
    const y = top.get(key) ?? 0;
    const tracks = plan.tracks.get(key) ?? 1;
    const room = h - 8;
    const share = tracks > 1 ? (plan.track.get(attemptKey(a)) ?? 0) / (tracks - 1) : 0.5;
    const x0 = x(ms(a.started_at));
    const x1 = Math.max(x0 + 1.5, x(a.ended_at === null ? view.now : ms(a.ended_at)));
    return { a, x0, x1, y: y + 4 + room * share };
  };
  const line = (cls: string, x0: number, y0: number, x1: number, y1: number) =>
    `<line class="${cls}" x1="${n(x0)}" y1="${n(y0)}" x2="${n(x1)}" y2="${n(y1)}"/>`;

  const tags: { text: string; x: number; y: number; cls: string; first: boolean }[] = [];
  const draw = (key: string, attempts: Attempt[], lane: LaneView | null): string => {
    const points = attempts.map(place);
    const parts: string[] = [];
    const halo: string[] = [];
    points.forEach((p, i) => {
      const prev = points[i - 1];
      if (prev) {
        const loop = prev.a.edge?.target === p.a.step_id && p.y < prev.y;
        parts.push(line(loop ? "loop" : "link", prev.x1, prev.y, p.x0, p.y));
        halo.push(line("halo", prev.x1, prev.y, p.x0, p.y));
      }
      const open = p.a.ended_at === null && !view.ended;
      const cls = p.a.status === "failed" ? "seg fail" : p.a.status === "waiting" || p.a.status === "interrupted" ? "seg wait" : open ? "seg run" : "seg";
      parts.push(line(cls, p.x0, p.y, p.x1, p.y));
      halo.push(line("halo", p.x0, p.y, p.x1, p.y));
      if (open && lane) parts.push(`<circle class="head" cx="${n(p.x1)}" cy="${n(p.y)}" r="3.5"/>`);
    });
    const last = points.at(-1);
    const stopped = lane !== null && STOPPED.has(lane.status);
    if (last && lane && (stopped || lane.status === "ok")) {
      const side = stopped ? 10 : 7;
      parts.push(`<rect class="end ${tone(lane.status)}" x="${n(last.x1)}" y="${n(last.y - side / 2)}" width="${side}" height="${side}"/>`);
    }
    if (last && lane) {
      const text = stopped ? `${lane.label} ${stateWord(lane.status)}` : lane.label;
      const first = stopped || lane.key === followed;
      tags.push({ text, x: last.x1 + 13, y: last.y - 5, cls: lane.key === followed ? "on" : stopped ? tone(lane.status) : "", first });
    }
    const on = key === followed ? " on" : "";
    const landed = view.ended && lane?.status === "ok" ? " landed" : "";
    return `<g class="lane${on}${landed}">${on ? halo.join("") : ""}${parts.join("")}</g>`;
  };
  const lines = [
    draw(recording.wave.run_id, steps, null),
    ...[...view.lanes]
      .sort((a, b) => Number(a.key === followed) - Number(b.key === followed))
      .map((lane) => draw(lane.key, lane.attempts, lane)),
  ];

  // a lane's name at the end of its line; the followed and the stopped lanes win a crowded spot
  const placed: { x0: number; x1: number; y: number }[] = [];
  const labelled = [...tags]
    .sort((a, b) => Number(b.first) - Number(a.first))
    .flatMap((tag) => {
      const w = tag.text.length * 6.2 + 4;
      const x0 = Math.min(tag.x, width - 2 - w);
      if (placed.some((p) => x0 < p.x1 && p.x0 < x0 + w && Math.abs(p.y - tag.y) < 13)) return [];
      placed.push({ x0, x1: x0 + w, y: tag.y });
      return `<text class="tag ${tag.cls}" x="${n(x0)}" y="${n(tag.y)}">${esc(tag.text)}</text>`;
    });
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(
    `Train graph: each lane as a line through the steps over time, ${duration(view.now - start)} into the wave`,
  )}" class="${followed ? "focus" : ""}">${sheet.join("")}${lines.join("")}${labelled.join("")}<svg width="${names - 6}" height="${height}">${labels.join("")}</svg></svg>`;
}

function tickLabel(length: number): string {
  const minutes = length / 60_000;
  if (minutes < 60) return `${minutes}m`;
  return minutes % 60 ? `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}` : `${minutes / 60}h`;
}
