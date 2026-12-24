"use strict";

// dop yard: a wave's lanes over time (the train graph), the departure board, and a followed lane's drawer.
// Reads /api/wave and /api/attempt from the dop-yard server; writes nothing anywhere.

const POLL_LIVE_MS = 2000;
const POLL_IDLE_MS = 10000;
const TABS = ["input", "output", "session"];
const LABEL_TRACK = 6;   // px between parallel lanes inside one step row
const ROW_MAX = 36;      // a step row's height when the pane has room
const ROW_FLOOR = 22;    // the least a step row shrinks to so later flows come into view
const BAND_H = 24;
const IDLE_BAND_H = 22;

const S = {
  data: null,
  range: "all",
  follow: null,      // run id of the followed lane
  sel: null,         // {run, node, attempt, task, started_at}
  tab: null,
  sort: { key: "order", dir: 1 },
  detail: null,
  detailKey: null,
  followLog: true,
  failedSince: null,
  layout: null,
};

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ms = (iso) => (iso ? Date.parse(iso) : NaN);

// ------------------------------------------------------------------ formatting

function dur(msv) {
  if (!isFinite(msv) || msv < 0) return "—";
  const s = Math.round(msv / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
function clock(t, withDay) {
  const d = new Date(t);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return withDay ? `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${hm}` : hm;
}
function money(measured, estimated) {
  const parts = [];
  if (measured != null) parts.push(`$${measured.toFixed(2)}`);
  if (estimated != null) parts.push(`<span class="est">≈$${estimated.toFixed(2)} est.</span>`);
  return parts.join(" ") || "—";
}
function tokens(n) {
  if (!n) return "—";
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}
const stepOf = (nodeId) => nodeId.slice(nodeId.indexOf("/") + 1);
const flowOf = (nodeId) => nodeId.slice(0, nodeId.indexOf("/"));

// ------------------------------------------------------------------ rules in words

function edgeWords(kind, e) {
  const on = kind === "on_fail" ? "on fail" : `on findings ≥ ${e.min_severity}`;
  const to = e.goto ? `back to ${e.goto}` : `calls ${e.call}${e.then ? `, then ${e.then}` : ""}`;
  const bits = [`${on}: ${to}`];
  if (e.session === "resume") bits.push("resumes the session");
  bits.push(`at most ${e.max} round${e.max === 1 ? "" : "s"}`);
  if (e.when) bits.push(`only when ${e.when}`);
  if (e.stop_on_stagnation) bits.push("stops when a round fixes nothing");
  if (e.park) bits.push("parks when exhausted");
  else if (e.exhausted === "pass") bits.push(`when exhausted goes on${e.fail_severity ? ` unless a ${e.fail_severity} finding stays open` : ""}`);
  else bits.push("when exhausted fails");
  return bits.join(", ");
}

function stepRules(step) {
  const rules = [];
  if (step.when) rules.push({ kind: "when", text: `runs only when ${step.when}` });
  if (step.on_fail) rules.push({ kind: "on_fail", text: edgeWords("on_fail", step.on_fail), edge: step.on_fail });
  if (step.on_findings) rules.push({ kind: "on_findings", text: edgeWords("on_findings", step.on_findings), edge: step.on_findings });
  if (step.lock) rules.push({ kind: "lock", text: `holds the lock ${step.lock}` });
  return rules;
}

// ------------------------------------------------------------------ the model the page draws

function nowMs(d) { return ms(d.now); }

function buildLanes(d) {
  const byRun = new Map(d.runs.map((r) => [r.run_id, r]));
  const lanes = [];
  const wave = d.wave;
  const now = nowMs(d);
  const waveAttempts = wave.attempts.slice();
  // the wave line stands on its pool step while unit runs run
  const pool = d.units[0]?.pool;
  const unitAttempts = d.runs.flatMap((r) => r.attempts);
  if (pool && unitAttempts.length) {
    const start = Math.min(...unitAttempts.map((a) => ms(a.started_at)));
    const open = unitAttempts.some((a) => !a.ended_at) && d.live;
    const end = open ? now : Math.max(...unitAttempts.map((a) => ms(a.ended_at || a.started_at)));
    waveAttempts.push({ synthetic: true, node_id: pool, flow: flowOf(pool), step_id: stepOf(pool), attempt: 1, run_id: wave.run_id,
      status: open ? "running" : "completed", started_at: new Date(start).toISOString(), ended_at: open ? null : new Date(end).toISOString() });
    waveAttempts.sort((a, b) => ms(a.started_at) - ms(b.started_at));
  }
  lanes.push({ key: wave.run_id, label: "wave", tasks: [], unit: null, run: wave, attempts: waveAttempts, order: 0, status: d.live ? "running" : wave.status === "completed" ? "ok" : wave.status });
  const seen = new Set();
  const pools = [...new Set(d.units.map((u) => u.pool))];
  let seq = 0;
  for (const u of [...d.units].sort((a, b) => pools.indexOf(a.pool) - pools.indexOf(b.pool) || a.order - b.order)) {
    seq++;
    const run = u.run_id ? byRun.get(u.run_id) : null;
    if (run) seen.add(run.run_id);
    const status = u.status === "waiting" && !u.run_id ? "queued" : u.status;
    lanes.push({ key: run ? run.run_id : `unit:${u.pool}:${u.id}`, label: u.id, tasks: u.tasks, unit: u, run, attempts: run ? run.attempts : [], order: seq, status, pool: u.pool });
  }
  // a run no unit holds is an earlier one only when a unit or a later run covers each of its tasks;
  // else it is the latest of a task, as after a pool ran again with other tasks, and counts as a lane
  const heldTasks = d.units.flatMap((u) => u.tasks);
  d.runs.forEach((run, at) => {
    if (seen.has(run.run_id)) return;
    const covered = new Set([...heldTasks, ...d.runs.slice(at + 1).flatMap((r) => r.tasks)]);
    const earlier = run.tasks.every((t) => covered.has(t));
    const label = run.tasks.join(", ") || run.run_id;
    const unit = earlier ? d.units.find((u) => u.tasks.some((t) => run.tasks.includes(t))) : { id: label, tasks: run.tasks };
    lanes.push({ key: run.run_id, label: unit ? unit.id : label, tasks: run.tasks, unit, run, attempts: run.attempts,
      order: unit && earlier ? (lanes.find((l) => l.unit === unit)?.order ?? 999) + 0.5 : ++seq, status: run.status === "completed" ? "ok" : run.status, earlier });
  });
  for (const lane of lanes) lane.arms = laneArms(lane);
  return lanes;
}

// a lane's arm per experiment: its tasks' arms, `mixed` when its tasks sit in different arms
function laneArms(lane) {
  const per = lane.run?.experiments || {};
  const tasks = lane.tasks.length ? lane.tasks.filter((t) => per[t]) : Object.keys(per);
  const arms = {};
  for (const t of tasks) for (const [exp, arm] of Object.entries(per[t] || {})) {
    arms[exp] = arms[exp] === undefined || arms[exp] === arm ? arm : "mixed";
  }
  return arms;
}
const armsText = (arms) => Object.keys(arms).sort().map((e) => `${e} ${arms[e]}`).join(" · ");
const inArm = (lane, f) => !f || lane.arms?.[f.exp] === f.arm;

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// the wave's experiments: the ones its lanes have arms in, each arm with its lanes' figures
function waveExperiments(d, lanes) {
  const units = lanes.filter((l) => l.unit && !l.earlier);
  const names = [...new Set(units.flatMap((l) => Object.keys(l.arms)))].sort();
  return names.map((name) => {
    const spec = d.experiments?.[name] || null;
    const armNames = [...new Set([...Object.keys(spec?.arms || {}), ...units.map((l) => l.arms[name]).filter(Boolean)])];
    const arms = armNames.map((arm) => {
      const ls = units.filter((l) => l.arms[name] === arm);
      const rows = ls.map((l) => laneRow(l, d));
      const ended = rows.filter((r) => r.state === "ok" && r.time >= 0).map((r) => r.time);
      const m = ls.reduce((acc, l) => (l.run?.cost_usd != null ? (acc ?? 0) + l.run.cost_usd : acc), null);
      const e = ls.reduce((acc, l) => (l.run?.cost_usd_estimated != null ? (acc ?? 0) + l.run.cost_usd_estimated : acc), null);
      const count = (st) => rows.filter((r) => r.state === st).length;
      return { arm, spec: spec?.arms?.[arm] || null, n: ls.length, landed: count("ok"), failed: count("failed"), parked: count("parked"),
        on: rows.filter((r) => ["running", "waiting", "queued"].includes(r.state)).length, median: median(ended), cost: money(m, e) };
    });
    return { name, spec, arms };
  });
}

function buildRows(d, lanes) {
  const wf = d.workflow;
  const used = new Map(); // flow -> Set(step)
  for (const lane of lanes) for (const a of lane.attempts) {
    if (!used.has(a.flow)) used.set(a.flow, new Set());
    used.get(a.flow).add(a.step_id);
  }
  const flows = [];
  const known = wf ? Object.keys(wf.flows) : [];
  for (const f of [...known, ...[...used.keys()].filter((f) => !known.includes(f))]) {
    const declared = wf && wf.flows[f] ? wf.flows[f] : [];
    const steps = declared.map((s) => s);
    for (const st of used.get(f) || []) {
      if (steps.some((s) => s.step_id === st)) continue;
      const seen = lanes.flatMap((l) => l.attempts).find((a) => a.flow === f && a.step_id === st && !a.synthetic);
      steps.push({ step_id: st, type: seen ? seen.node_type : "step", access: seen?.access || null, unlisted: true });
    }
    flows.push({ name: f, steps, entered: used.has(f) });
  }
  // a unit's route first (the flows the pools run, then landing), the wave's own flow after, unentered flows last
  const pooled = wf ? Object.values(wf.flows).flat().filter((s) => s.run).map((s) => s.run) : [];
  const rank = (f) => {
    if (!f.entered) return 9;
    if (pooled.includes(f.name)) return 0;
    if (wf && f.name === wf.land) return 1;
    if (wf && f.name === wf.entry) return 3;
    return 2;
  };
  flows.sort((a, b) => rank(a) - rank(b));
  return flows;
}

function layout(d, avail = Infinity) {
  const lanes = buildLanes(d);
  const flows = buildRows(d, lanes);
  const now = nowMs(d);
  // tracks: lanes that sit on one step at overlapping times get their own offset within the row
  const rowIntervals = new Map();
  for (const lane of lanes) for (const a of lane.attempts) {
    const key = a.node_id;
    const s = ms(a.started_at), e = a.ended_at ? ms(a.ended_at) : now;
    if (!rowIntervals.has(key)) rowIntervals.set(key, []);
    rowIntervals.get(key).push({ s, e, a, lane: lane.key });
  }
  const trackOf = new Map();
  const tracksIn = new Map();
  for (const [key, list] of rowIntervals) {
    list.sort((x, y) => x.s - y.s);
    const ends = [];
    for (const iv of list) {
      let t = ends.findIndex((end) => end <= iv.s);
      if (t < 0) { t = ends.length; ends.push(iv.e); } else ends[t] = iv.e;
      trackOf.set(iv.a, t);
    }
    tracksIn.set(key, ends.length);
  }
  // fit the step rows to the pane, between ROW_FLOOR and ROW_MAX, so the land flow shows without scrolling where it can
  const entered = flows.filter((f) => f.entered);
  const fixed = entered.length * BAND_H + (flows.length - entered.length) * IDLE_BAND_H;
  const stepCount = entered.reduce((n, f) => n + f.steps.length, 0) || 1;
  const rowMin = Math.max(ROW_FLOOR, Math.min(ROW_MAX, Math.floor((avail - fixed) / stepCount)));
  const track = rowMin < 30 ? 4 : LABEL_TRACK;
  const rows = []; // {kind: band|step, flow, step, y, h}
  let y = 0;
  for (const f of flows) {
    if (!f.entered) {
      rows.push({ kind: "idle", flow: f, y, h: IDLE_BAND_H });
      y += IDLE_BAND_H;
      continue;
    }
    rows.push({ kind: "band", flow: f, y, h: BAND_H });
    y += BAND_H;
    for (const step of f.steps) {
      const node = `${f.name}/${step.step_id}`;
      const tracks = Math.max(1, tracksIn.get(node) || 0);
      const h = Math.max(rowMin, 12 + tracks * track);
      // each step letters its own rules; the step's tooltip spells them out
      const marks = stepRules(step).filter((r) => r.kind !== "lock").map((r, i) => ({ mark: String.fromCharCode(97 + (i % 26)), text: r.text }));
      rows.push({ kind: "step", flow: f, step, node, y, h, tracks, marks, compact: h < 32 });
      y += h;
    }
  }
  const rowByNode = new Map(rows.filter((r) => r.kind === "step").map((r) => [r.node, r]));
  return { lanes, flows, rows, rowByNode, trackOf, height: y, experiments: waveExperiments(d, lanes) };
}

// ------------------------------------------------------------------ top bar

function renderBar(d, L) {
  const wf = d.workflow;
  $("bar-workflow").textContent = wf ? wf.name : d.wave.workflow;
  $("bar-wave").textContent = `wave ${d.wave.run_id}`;
  const link = $("wf-link");
  link.hidden = !wf;
  link.href = `/workflow?run=${encodeURIComponent(d.wave.run_id)}`;
  const st = $("bar-state");
  if (d.live) { st.className = "bar-state live"; st.innerHTML = `<span class="dot"></span>Live`; }
  else {
    st.className = "bar-state ended";
    const end = ms(d.wave.finished_at);
    st.innerHTML = `<span class="dot"></span>${esc(d.wave.status)}${isFinite(end) ? ` · ${esc(clock(end, true))}` : ""}`;
  }
  const units = L.lanes.filter((l) => l.unit && !l.earlier);
  const count = (s) => units.filter((l) => l.status === s).length;
  const runningNow = L.lanes.filter((l) => l.unit && l.attempts.length && !l.attempts.at(-1).ended_at && l.status === "running").length;
  const cost = [d.wave, ...d.runs].reduce((acc, r) => ({ m: r.cost_usd != null ? (acc.m || 0) + r.cost_usd : acc.m, e: r.cost_usd_estimated != null ? (acc.e || 0) + r.cost_usd_estimated : acc.e }), { m: null, e: null });
  const start = ms(d.wave.started_at);
  const end = d.live ? nowMs(d) : ms(d.wave.finished_at) || nowMs(d);
  const stat = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  $("bar-stats").innerHTML = [
    stat("Landed", `${count("ok")} / ${units.length}`),
    stat("Running", String(runningNow)),
    stat("Failed · parked", `${count("failed") + count("not_started")} · ${count("parked") + count("interrupted")}`),
    stat("Cost", money(cost.m, cost.e)),
    stat("Elapsed", dur(end - start)),
  ].join("");
  document.title = `${d.live ? "● " : ""}${count("ok")}/${units.length} · dop yard`;
}

// ------------------------------------------------------------------ the train graph

function timeWindow(d, L) {
  const now = nowMs(d);
  const all = L.lanes.flatMap((l) => l.attempts);
  const first = Math.min(ms(d.wave.started_at) || now, ...all.map((a) => ms(a.started_at)));
  const last = d.live ? now : Math.max(ms(d.wave.finished_at) || 0, ...all.map((a) => ms(a.ended_at || a.started_at)));
  const t1 = Math.max(last, first + 60000);
  if (S.range === "lane") {
    const lane = laneByKey(S.follow);
    const own = lane ? lane.attempts : [];
    if (own.length) {
      const s = Math.min(...own.map((a) => ms(a.started_at)));
      const e = Math.max(...own.map((a) => (a.ended_at ? ms(a.ended_at) : now)));
      const padT = Math.max(60000, (e - s) * 0.03);
      return { t0: Math.max(first, s - padT), t1: Math.min(t1, e + padT), now };
    }
  }
  const t0 = S.range === "all" || S.range === "lane" ? first : Math.max(first, t1 - Number(S.range) * 1000);
  return { t0, t1, now };
}

function ticks(t0, t1, width) {
  const steps = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400].map((s) => s * 1000);
  const want = Math.max(2, Math.floor(width / 110));
  const step = steps.find((s) => (t1 - t0) / s <= want) || steps.at(-1);
  const out = [];
  const offset = new Date(t0).getTimezoneOffset() * 60000;
  let t = Math.ceil((t0 - offset) / step) * step + offset;
  for (; t <= t1; t += step) out.push(t);
  return { out, withDay: t1 - t0 > 20 * 3600000 };
}

function renderGraph(d, L) {
  const plot = $("plot");
  const width = Math.max(320, $("graph-scroll").clientWidth - $("timetable").offsetWidth);
  const { t0, t1, now } = timeWindow(d, L);
  const pad = 14;
  const x = (t) => pad + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * (width - pad * 2);
  const H = Math.max(L.height, 40);
  const tk = ticks(t0, t1, width);

  // the axis
  const axis = $("axis");
  axis.setAttribute("viewBox", `0 0 ${width} 28`);
  axis.setAttribute("width", width);
  axis.style.width = `${width}px`;
  let a = tk.out.map((t) => `<text x="${x(t)}" y="18" text-anchor="middle">${esc(clock(t, tk.withDay))}</text>`).join("");
  if (d.live && now >= t0) {
    const nx = x(now);
    a += `<rect class="now-tab" x="${nx - 32}" y="4" width="64" height="20" rx="3"/><text class="now-text" x="${nx}" y="18" text-anchor="middle">now ${esc(clock(now))}</text>`;
  }
  axis.innerHTML = a;

  // rows and grid
  const parts = ['<defs><marker id="loop-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path class="loop-head" d="M0 0 L8 4 L0 8Z"/></marker></defs>'];
  let alt = false;
  for (const r of L.rows) {
    if (r.kind === "band" || r.kind === "idle") { parts.push(`<rect class="band" x="0" y="${r.y}" width="${width}" height="${r.h}"/>`); alt = false; continue; }
    if (alt) parts.push(`<rect class="row-alt" x="0" y="${r.y}" width="${width}" height="${r.h}"/>`);
    alt = !alt;
  }
  parts.push(...tk.out.map((t) => `<line class="grid-line" x1="${x(t)}" y1="0" x2="${x(t)}" y2="${H}"/>`));
  if (d.live && now >= t0) parts.push(`<line class="now-line" x1="${x(now)}" y1="0" x2="${x(now)}" y2="${H}"/>`);

  // the lanes
  const segs = [];
  const tags = [];
  const focus = S.follow;
  for (const lane of L.lanes) {
    const pts = [];
    for (const at of lane.attempts) {
      const row = L.rowByNode.get(at.node_id);
      if (!row) continue;
      const s = ms(at.started_at), e = at.ended_at ? ms(at.ended_at) : (d.live ? now : ms(lane.run?.finished_at) || now);
      if (e < t0 || s > t1) { pts.push(null); continue; }
      const track = L.trackOf.get(at) || 0;
      const yy = row.y + 10 + (row.h - 20) * (row.tracks > 1 ? track / (row.tracks - 1) : 0.5);
      pts.push({ at, x0: x(s), x1: Math.max(x(e), x(s) + 2), y: yy, lane });
    }
    const g = [];
    const halo = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!p) continue;
      const prev = pts.slice(0, i).reverse().find(Boolean);
      if (prev && pts[i - 1]) {
        const up = p.y < prev.y && prev.at.edge && prev.at.edge.target === p.at.step_id;
        const path = `M${prev.x1} ${prev.y} L${p.x0} ${p.y}`;
        halo.push(`<path class="halo" d="${path}"/>`);
        g.push(`<path class="${up ? "link-loop" : "link"}" d="${path}"/>`);
      }
      const cls = p.at.status === "failed" ? "seg-fail" : p.at.status === "waiting" || p.at.status === "interrupted" ? "seg-wait" : !p.at.ended_at && d.live ? "seg-run" : "seg-done";
      halo.push(`<line class="halo" x1="${p.x0}" y1="${p.y}" x2="${p.x1}" y2="${p.y}"/>`);
      g.push(`<line class="${cls}" x1="${p.x0}" y1="${p.y}" x2="${p.x1}" y2="${p.y}"/>`);
      if (!p.at.ended_at && d.live && !p.at.synthetic) g.push(`<circle class="head-run pulse" cx="${p.x1}" cy="${p.y}" r="3.5"/>`);
      if (S.sel && !p.at.synthetic && same(p.at, S.sel)) {
        g.push(`<rect class="sel-ring" x="${p.x0 - 3}" y="${p.y - 6}" width="${p.x1 - p.x0 + 6}" height="12" rx="3"/>`);
      }
      segs.push(p);
      g.push(`<line class="hit" data-seg="${segs.length - 1}" x1="${p.x0}" y1="${p.y}" x2="${p.x1}" y2="${p.y}"/>`);
    }
    const last = pts.filter(Boolean).at(-1);
    const bad = ["failed", "parked", "not_started", "interrupted"].includes(lane.status);
    let tagX = last ? last.x1 + 5 : 0;
    if (last && lane.unit && (lane.status === "ok" || bad)) {
      const c = lane.status === "ok" ? "end-ok" : lane.status === "parked" || lane.status === "interrupted" ? "end-park" : "end-fail";
      const sz = bad ? 10 : 7;
      g.push(`<rect class="${c}" x="${last.x1}" y="${last.y - sz / 2}" width="${sz}" height="${sz}"/>`);
      tagX = last.x1 + sz + 4;
    }
    if (last && lane.unit && !(S.armFilter && !inArm(lane, S.armFilter) && focus !== lane.key)) tags.push({ lane, x: tagX, y: last.y, bad, on: focus === lane.key });
    const off = S.armFilter && lane.unit && !inArm(lane, S.armFilter);
    const cls = ["lane", focus === lane.key ? "on" : "", !d.live && lane.status === "ok" ? "landed" : "", bad ? "bad" : "", off ? "off-arm" : ""].filter(Boolean).join(" ");
    parts.push(`<g class="${cls}" data-lane="${esc(lane.key)}">${halo.join("")}${g.join("")}</g>`);
  }
  // a lane's task id at the end of its line, like a train number; the followed and the stopped lanes win a crowded spot
  const placed = [];
  tags.sort((p, q) => Number(q.on) - Number(p.on) || Number(q.bad) - Number(p.bad));
  for (const t of tags) {
    const text = t.lane.label + (t.bad ? ` ${STATE_WORDS[t.lane.status] || t.lane.status}` : "");
    const w = text.length * 6.4 + 4;
    let x0 = t.x, anchor = "start";
    if (x0 + w > width - 2) { x0 = width - 2 - w; }
    const box = { x0, x1: x0 + w, y0: t.y - 13, y1: t.y + 1 };
    if (!t.on && placed.some((b) => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1)) continue;
    placed.push(box);
    const tone = !t.bad ? "" : t.lane.status === "parked" || t.lane.status === "interrupted" ? " tag-park" : " tag-bad";
    parts.push(`<text class="tag${tone}${t.on ? " tag-on" : ""}" data-lane-tag="${esc(t.lane.key)}" x="${x0}" y="${t.y - 4}" text-anchor="${anchor}">${esc(text)}</text>`);
  }
  plot.setAttribute("viewBox", `0 0 ${width} ${H}`);
  plot.setAttribute("width", width);
  plot.setAttribute("height", H);
  plot.style.width = `${width}px`;
  plot.style.height = `${H}px`;
  plot.classList.toggle("focus", Boolean(focus));
  plot.classList.toggle("armed", Boolean(S.armFilter));
  plot.innerHTML = parts.join("");
  S.segs = segs;
  // the followed lane draws over the others
  const on = plot.querySelector(".lane.on");
  if (on) plot.appendChild(on);
}

function peek(key) {
  const plot = $("plot");
  plot.querySelectorAll(".lane.peeked").forEach((g) => g.classList.remove("peeked"));
  plot.querySelectorAll(".tag.peeked").forEach((g) => g.classList.remove("peeked"));
  plot.classList.toggle("peek", Boolean(key));
  if (!key) return;
  const g = plot.querySelector(`.lane[data-lane="${CSS.escape(key)}"]`);
  if (g) { g.classList.add("peeked"); plot.appendChild(g); }
  plot.querySelector(`.tag[data-lane-tag="${CSS.escape(key)}"]`)?.classList.add("peeked");
}

function renderTimetable(d, L) {
  const occupied = new Map();
  for (const lane of L.lanes) {
    const last = lane.attempts.at(-1);
    if (!last || last.ended_at || !d.live || last.synthetic) continue;
    const o = occupied.get(last.node_id) || { r: 0, w: 0 };
    if (last.status === "waiting") o.w++; else o.r++;
    occupied.set(last.node_id, o);
  }
  const html = [];
  for (const r of L.rows) {
    if (r.kind === "idle") {
      html.push(`<div class="tt-flow idle" style="height:${r.h}px">${esc(r.flow.name)} <small>${r.flow.steps.length} steps · not entered</small></div>`);
      continue;
    }
    if (r.kind === "band") {
      html.push(`<div class="tt-flow" style="height:${r.h}px">${esc(r.flow.name)} <small>${r.flow.steps.length} steps</small></div>`);
      continue;
    }
    const s = r.step;
    const meta = [s.type, s.access, s.run ? `runs ${s.run}` : null, s.lock ? `lock ${s.lock}` : null, s.unlisted ? "not in the wave's workflow" : null].filter(Boolean).join(" · ");
    const marks = r.marks.length ? `<span class="fn" aria-hidden="true">${r.marks.map((m) => m.mark).join("")}</span>` : "";
    const said = [`${s.step_id}: ${meta}`, ...r.marks.map((m) => m.text)].join(". ");
    const o = occupied.get(r.node);
    const occ = o ? `<span class="occ">${o.r ? `<span title="${o.r} running">${o.r}</span>` : ""}${o.w ? `<span class="w" title="${o.w} waiting">${o.w}</span>` : ""}</span>` : "";
    html.push(`<div class="tt-step${o ? " hot" : ""}${r.compact ? " compact" : ""}" style="height:${r.h}px" data-node="${esc(r.node)}"${r.marks.length ? ` tabindex="0" role="group" aria-label="${esc(said)}"` : ""}><span class="tt-name">${esc(s.step_id)}${marks}</span>${occ}<span class="tt-meta">${esc(meta)}</span></div>`);
  }
  const tt = $("timetable");
  const next = html.join("");
  if (next === S.ttHtml) return;
  const st = uiState(tt);
  tt.innerHTML = next;
  S.ttHtml = next;
  restoreUi(tt, st);
}

// ------------------------------------------------------------------ tooltip

// the step card: kind, access and lock, then each rule beside its letter
function stepTip(node) {
  const r = S.layout?.rowByNode.get(node);
  if (!r) return null;
  const s = r.step;
  const meta = [s.type, s.access, s.run ? `runs ${s.run}` : null, s.lock ? `lock ${s.lock}` : null, s.unlisted ? "not in the wave's workflow" : null].filter(Boolean).join(" · ");
  const rules = r.marks.map((m) => `<li><b>${m.mark}</b> ${esc(m.text)}</li>`).join("");
  return `<b>${esc(s.step_id)}</b> <span class="dim">${esc(r.flow.name)}</span><br><span class="dim">${esc(meta)}</span>${rules ? `<ol class="tip-rules">${rules}</ol>` : ""}`;
}

function showTip(html, clientX, clientY) {
  const tip = $("tip");
  const box = tip.parentElement.getBoundingClientRect();
  tip.innerHTML = html;
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = clientX - box.left + 14, top = clientY - box.top + 16;
  if (left + w > box.width - 8) left = clientX - box.left - w - 14;
  if (top + h > box.height - 8) top = clientY - box.top - h - 12;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, top)}px`;
}
const hideTip = () => { $("tip").hidden = true; };

function segTip(p) {
  const a = p.at;
  const d = S.data;
  const end = a.ended_at ? ms(a.ended_at) : nowMs(d);
  if (a.synthetic) return `<b>${esc(p.lane.label)}</b> · ${esc(a.step_id)}<br><span class="dim">the pool runs its unit runs · ${dur(end - ms(a.started_at))}</span>`;
  const state = a.status === "waiting" ? `waiting: ${esc(a.waiting || "")}` : [a.status, waitText(a)].filter(Boolean).map(esc).join(" · ");
  const edge = a.edge ? `<br>then ${a.edge.edge === "on_fail" ? "fail" : "findings"} → ${esc(a.edge.target)} · round ${a.edge.count}` : "";
  const findings = a.findings != null ? ` · ${a.findings} finding${a.findings === 1 ? "" : "s"}` : "";
  return `<b>${esc(p.lane.label)}</b> · ${esc(a.flow)} · ${esc(a.step_id)} #${a.attempt}<br>
    <span class="mono">${esc(a.ref)}</span><br>
    <span class="dim">${esc(a.runner || a.node_type)}</span>${a.arm ? ` · arm ${esc(a.experiment)} ${esc(a.arm)}` : ""} · ${esc(state)}${findings}<br>
    ${esc(clock(ms(a.started_at)))}–${a.ended_at ? esc(clock(end)) : "now"} · ${dur(end - ms(a.started_at))} · ${money(a.cost_usd, a.cost_usd_estimated)}${edge}`;
}

// ------------------------------------------------------------------ departure board

const STATE_WORDS = { ok: "landed", running: "running", waiting: "waiting", queued: "queued", failed: "failed", parked: "parked", interrupted: "interrupted", closed: "closed", not_started: "not started", completed: "ended" };

function laneRow(lane, d) {
  const last = lane.attempts.filter((a) => !a.synthetic).at(-1);
  const now = nowMs(d);
  const run = lane.run;
  let state = lane.status;
  let sub = "";
  if (state === "running" && last && last.status === "waiting") { state = "waiting"; sub = last.waiting || ""; }
  else if (state === "running" && last && !last.ended_at) sub = `${last.step_id} #${last.attempt} · ${dur(now - ms(last.started_at))}`;
  else if ((state === "failed" || state === "not_started") && run?.error) sub = run.error.split("\n").map((l) => l.trim()).find((l) => l && !/^\[[\w-]+\]$/.test(l)) || "";
  else if (run?.waiting && state !== "ok") sub = run.waiting;
  const edges = lane.attempts.filter((a) => a.edge);
  const lastEdge = edges.at(-1);
  let rounds = "—";
  if (lastEdge) {
    const step = d.workflow?.flows[lastEdge.flow]?.find((s) => s.step_id === lastEdge.step_id);
    const max = step?.[lastEdge.edge.edge]?.max;
    rounds = `${esc(lastEdge.step_id)} → ${esc(lastEdge.edge.target)} ${lastEdge.edge.count}${max ? `/${max}` : ""}`;
  }
  const start = ms(run?.started_at);
  const end = run?.finished_at && !d.live ? ms(run.finished_at) : run?.finished_at && state !== "running" && state !== "waiting" ? ms(run.finished_at) : now;
  return {
    lane, state, sub, rounds,
    order: lane.order, unit: lane.label,
    at: last ? `${last.step_id}` : "",
    atFlow: last ? last.flow : "",
    time: isFinite(start) ? end - start : -1,
    cost: (run?.cost_usd || 0) + (run?.cost_usd_estimated || 0),
    costText: run ? money(run.cost_usd, run.cost_usd_estimated) : "—",
    runner: lane.attempts.filter((a) => a.runner).at(-1)?.runner || "",
    arm: Object.keys(lane.arms || {}).sort().map((k) => lane.arms[k]).join(" · "),
    attempt: last ? `#${last.attempt}` : "",
    edgeCount: edges.length,
  };
}

const COLUMNS = [
  { key: "order", label: "#", cls: "ord" },
  { key: "unit", label: "Lane", cls: "c-unit" },
  { key: "at", label: "At step", cls: "c-at hide-xs" },
  { key: "state", label: "State", cls: "c-state" },
  { key: "rounds", label: "Last loop", cls: "c-rounds hide-s" },
  { key: "time", label: "Time", cls: "num c-time" },
  { key: "cost", label: "Cost", cls: "num c-cost hide-xs", title: "Measured cost; below it, ≈ the cost estimated from tokens" },
  { key: "runner", label: "Runner", cls: "c-runner hide-s" },
];

function renderBoard(d, L) {
  const rows = L.lanes.map((l) => laneRow(l, d));
  const withArms = L.experiments.length > 0;
  const columns = withArms ? [...COLUMNS.slice(0, 4), { key: "arm", label: "Arm", cls: "c-arm hide-s", title: "The lane's arm in each experiment" }, ...COLUMNS.slice(4)] : COLUMNS;
  const filter = S.armFilter;
  const { key, dir } = S.sort;
  rows.sort((a, b) => {
    const va = a[key], vb = b[key];
    const c = typeof va === "number" ? va - vb : String(va).localeCompare(String(vb));
    return c * dir || a.order - b.order;
  });
  const head = columns.map((c) => {
    const sorted = S.sort.key === c.key ? ` aria-sort="${S.sort.dir > 0 ? "ascending" : "descending"}"` : "";
    const caret = sorted ? `<svg class="caret" width="9" height="6" viewBox="0 0 9 6" aria-hidden="true"><path d="${S.sort.dir > 0 ? "M0 6 L4.5 0 L9 6Z" : "M0 0 L4.5 6 L9 0Z"}"/></svg>` : "";
    return `<th class="${c.cls || ""}"${sorted}${c.title ? ` title="${esc(c.title)}"` : ""}><button type="button" data-sort="${c.key}">${c.label}${caret}</button></th>`;
  }).join("");
  const body = rows.map((r) => {
    const tasks = r.lane.tasks.length > 1 || (r.lane.tasks[0] && r.lane.tasks[0] !== r.unit) ? `<small>${esc(r.lane.tasks.join(", "))}</small>` : r.lane.earlier ? `<small>earlier run ${esc(r.lane.key)}</small>` : r.lane.label === "wave" ? `<small>${esc(r.lane.key)}</small>` : "";
    const armCell = withArms ? `<td class="hide-s arm-cell" title="${esc(armsText(r.lane.arms))}">${r.arm ? esc(r.arm) : '<span class="dim">—</span>'}</td>` : "";
    const off = filter && r.lane.unit && !inArm(r.lane, filter) ? " off-arm" : "";
    return `<tr tabindex="0" data-lane="${esc(r.lane.key)}"${off ? ` class="${off.trim()}"` : ""}>
      <td class="ord">${r.lane.label === "wave" ? "" : esc(Math.floor(r.order))}</td>
      <td class="unit">${esc(r.unit)}${tasks}</td>
      <td class="at hide-xs">${r.at ? `${esc(r.at)} <small>${esc(r.atFlow)}</small>` : '<span class="dim">—</span>'}</td>
      <td class="state"><span class="st st-${esc(r.state)}">${esc(STATE_WORDS[r.state] || r.state)}</span>${r.sub ? `<span class="st-sub">${esc(r.sub)}</span>` : ""}</td>
      ${armCell}<td class="hide-s" title="${esc(r.rounds)}">${r.rounds === "—" ? '<span class="dim">—</span>' : r.rounds}</td>
      <td class="num">${r.time >= 0 ? dur(r.time) : '<span class="dim">—</span>'}</td>
      <td class="num hide-xs">${r.costText}</td>
      <td class="hide-s dim runner" title="${esc(r.runner)}">${esc(r.runner)}</td>
    </tr>`;
  }).join("");
  const html = `<table class="${withArms ? "with-arms" : ""}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  const board = $("board");
  if (html === S.boardHtml && board.querySelector("table")) return;
  S.boardHtml = html;
  const st = uiState(board);
  board.innerHTML = html;
  restoreUi(board, st);
}

// ------------------------------------------------------------------ experiments over the board

function renderExps(d, L) {
  const box = $("exps");
  // the drawer needs the height; the followed lane's arms stand in its facts, the filter stays
  if (!L.experiments.length || S.follow) { box.hidden = true; box.innerHTML = ""; S.expsHtml = null; return; }
  const f = S.armFilter;
  const html = L.experiments.map((x) => {
    const least = x.spec?.min_samples_per_arm;
    const source = x.spec ? `policy · ${x.spec.applies_to}${x.spec.enabled ? "" : " · disabled"}` : "picked by the workflow";
    const arms = x.arms.map((a) => {
      const pressed = Boolean(f && f.exp === x.name && f.arm === a.arm);
      const sets = a.spec ? [a.spec.account, a.spec.model, a.spec.flow ? `flow ${a.spec.flow}` : null].filter(Boolean).join(" · ") : "";
      const counts = [`${a.landed} landed`, a.failed ? `${a.failed} failed` : null, a.parked ? `${a.parked} parked` : null, a.on ? `${a.on} on the way` : null].filter(Boolean).join(" · ");
      const n = least ? `<span class="arm-n" title="Lanes of this arm in this wave, of the ${least} per arm dop compare waits for across runs">${a.n}<small>/${least}</small></span>` : `<span class="arm-n" title="Lanes of this arm in this wave">${a.n}</span>`;
      const label = `${x.name} ${a.arm}: ${a.n} lanes, ${counts}${a.median != null ? `, median ${dur(a.median)}` : ""}, cost ${a.cost.replace(/<[^>]*>/g, "")}`;
      return `<button type="button" class="arm" data-arm="${esc(JSON.stringify({ exp: x.name, arm: a.arm }))}" aria-pressed="${pressed}" aria-label="${esc(label)}"${sets ? ` title="${esc(sets)}"` : ""}>
        <span class="arm-name">${esc(a.arm)}</span>${n}
        <span class="arm-figs">${esc(counts)}${a.median != null ? ` · ⌀ ${esc(dur(a.median))}` : ""}</span>
        <span class="arm-cost">${a.cost}</span>
      </button>`;
    }).join("");
    return `<div class="exp">
      <div class="exp-head"><span class="exp-name"${x.spec?.hypothesis ? ` title="${esc(x.spec.hypothesis)}"` : ""}>${esc(x.name)}</span><small>${esc(source)}</small></div>
      <div class="arms" role="group" aria-label="Arms of ${esc(x.name)}; pressing one dims the other arms' lanes">${arms}</div>
      ${cmdChip(`dop compare ${x.name}`)}
    </div>`;
  }).join("") + (d.experiments_error ? `<p class="exp-err">The policy's experiments did not read: ${esc(d.experiments_error)}</p>` : "");
  box.hidden = false;
  if (html === S.expsHtml) return;
  S.expsHtml = html;
  const st = uiState(box);
  box.innerHTML = html;
  restoreUi(box, st);
}

// ------------------------------------------------------------------ the drawer of a followed lane

function laneByKey(key) { return S.layout?.lanes.find((l) => l.key === key); }

// what a rebuild of `root` would lose: the focused control and the open <details>
function uiState(root) {
  const el = document.activeElement;
  const keyAttr = ["data-att", "data-tab", "data-lane", "data-sort", "data-act", "data-copy", "data-node", "data-arm"].find((k) => el && root.contains(el) && el.hasAttribute(k));
  const open = [...root.querySelectorAll("details")].map((x, i) => (x.open ? i : -1)).filter((i) => i >= 0);
  return { keyAttr, keyVal: keyAttr ? el.getAttribute(keyAttr) : null, open };
}
function restoreUi(root, st) {
  const all = root.querySelectorAll("details");
  for (const i of st.open) if (all[i]) all[i].open = true;
  if (st.keyAttr) root.querySelector(`[${st.keyAttr}="${CSS.escape(st.keyVal)}"]`)?.focus({ preventScroll: true });
}
function selecting(root) {
  const s = window.getSelection();
  return s && !s.isCollapsed && root.contains(s.anchorNode);
}

function renderDrawer() {
  const d = S.data;
  const lane = laneByKey(S.follow);
  const drawer = $("drawer");
  if (!lane) { closeDrawer(); return; }
  $("board").hidden = true;
  drawer.hidden = false;
  const attempts = lane.attempts.filter((a) => !a.synthetic);
  if (!S.sel && attempts.length) {
    const a = attempts.at(-1);
    S.sel = selOf(a);
  }
  const row = laneRow(lane, d);
  const runId = lane.run?.run_id || "";
  const ref = S.sel ? attempts.find((a) => same(a, S.sel))?.ref : null;
  const head = `<div class="drawer-head">
      <button type="button" class="back" data-act="back"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke-width="2" aria-hidden="true"><path d="M9 2 L4 7 L9 12"/></svg>All lanes</button>
      <span class="who">${esc(lane.label)}</span>
      <span class="st st-${esc(row.state)}">${esc(STATE_WORDS[row.state] || row.state)}</span>
      <span class="what">${esc([lane.tasks.join(", "), runId, row.time >= 0 ? dur(row.time) : "", ].filter(Boolean).join(" · "))} · ${row.costText}</span>
      <span class="cmds">
        ${runId ? cmdChip(`dop tail ${runId}`) : ""}
        ${ref ? cmdChip(`dop session log ${ref}`) : ""}
      </span>
    </div>`;
  let list = "";
  let flow = null;
  for (const a of attempts) {
    if (a.flow !== flow) { flow = a.flow; list += `<h4>${esc(flow)}</h4>`; }
    const end = a.ended_at ? ms(a.ended_at) : nowMs(d);
    const sub = [waitText(a) || null, a.findings != null ? `${a.findings} finding${a.findings === 1 ? "" : "s"}` : null,
      a.edge ? `→ ${a.edge.target}, round ${a.edge.count}` : null, a.exit_code != null && a.exit_code !== 0 ? `exit ${a.exit_code}` : null].filter(Boolean).join(" · ");
    list += `<button type="button" class="att" aria-current="${same(a, S.sel) ? "true" : "false"}" data-att="${esc(JSON.stringify(selOf(a)))}">
      <span class="dot ${esc(a.status === "running" && !d.live ? "waiting" : a.status)}"></span>
      <span class="att-name">${esc(a.step_id)} #${a.attempt}</span>
      <span class="att-time">${dur(end - ms(a.started_at))}</span>
      ${sub ? `<span class="att-sub">${esc(sub)}</span>` : ""}
    </button>`;
  }
  if (!attempts.length) list = `<p class="empty-state muted">This lane has not started yet.</p>`;
  const html = `${head}<div class="drawer-body"><div class="attempts" role="group" aria-label="Attempts">${list}</div><div class="detail" id="detail">${detailHtml()}</div></div>`;
  if (html === S.drawerHtml && !drawer.hidden) return;
  if (selecting(drawer)) return; // the operator is selecting log text; the next poll catches up
  S.drawerHtml = html;
  const st = uiState(drawer);
  const prevScroll = drawer.querySelector(".attempts")?.scrollTop;
  const prevPane = drawer.querySelector(".pane");
  const paneScroll = prevPane ? { top: prevPane.scrollTop, atEnd: prevPane.scrollHeight - prevPane.scrollTop - prevPane.clientHeight < 40 } : null;
  drawer.innerHTML = html;
  restoreUi(drawer, st);
  if (prevScroll != null) drawer.querySelector(".attempts").scrollTop = prevScroll;
  else drawer.querySelector('.att[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  const pane = drawer.querySelector(".pane");
  if (pane && paneScroll) {
    pane.scrollTop = S.tab === "session" && S.followLog && paneScroll.atEnd ? pane.scrollHeight : paneScroll.top;
  }
}

function cmdChip(text) {
  return `<span class="cmd"><span>${esc(text)}</span><button type="button" data-copy="${esc(text)}">Copy</button></span>`;
}

const selOf = (a) => ({ run: a.run_id, node: a.node_id, attempt: a.attempt, task: a.task_id || null, started_at: a.started_at || null });
// what an attempt waits for, or waited for when the wave stopped while it did
const waitText = (a) => (!a.waiting ? "" : a.status === "waiting" ? a.waiting : `waited for ${a.waiting}`);
const same = (a, sel) => sel && a.run_id === sel.run && a.node_id === sel.node && a.attempt === sel.attempt && (a.task_id || null) === sel.task && (!sel.started_at || a.started_at === sel.started_at);

function detailHtml() {
  const det = S.detail;
  if (!S.sel) return `<div class="pane muted">Select an attempt.</div>`;
  if (!det || S.detailKey !== keyOf(S.sel)) return `<div class="skeleton"><i style="width:40%"></i><i style="width:70%"></i><i style="width:55%"></i></div>`;
  if (det.error) return `<div class="pane"><p class="err">${esc(det.error)}</p></div>`;
  const a = det.attempt;
  const d = S.data;
  const end = a.ended_at ? ms(a.ended_at) : nowMs(d);
  const step = d.workflow?.flows[a.flow]?.find((s) => s.step_id === a.step_id);
  const rules = step ? stepRules(step) : [];
  const facts = [
    ["Started", clock(ms(a.started_at), true)],
    ["Ended", a.ended_at ? clock(end, true) : a.status],
    ["Took", dur(end - ms(a.started_at))],
    ["Tokens", tokens(a.tokens)],
    ["Cost", money(a.cost_usd, a.cost_usd_estimated)],
    a.account ? ["Account", a.account] : null,
    a.experiment ? ["Arm", `${a.experiment} ${a.arm}`] : null,
    (() => { const lane = laneByKey(S.follow); const rest = Object.entries(lane?.arms || {}).filter(([e]) => e !== a.experiment); return rest.length ? [a.experiment ? "Also" : "Arm", armsText(Object.fromEntries(rest))] : null; })(),
    a.access ? ["Access", a.access] : null,
    a.head ? ["HEAD", a.head.slice(0, 10) + (a.head_after && a.head_after !== a.head ? ` → ${a.head_after.slice(0, 10)}` : "")] : null,
  ].filter(Boolean).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${k === "Cost" ? v : esc(v)}</dd></div>`).join("");
  const stateText = [a.status === "running" && !d.live ? "interrupted" : a.status, waitText(a)].filter(Boolean).join(" · ");
  const edge = a.edge ? `<p class="rule-line"><b>Took ${a.edge.edge === "on_fail" ? "on fail" : "on findings"}</b> → ${esc(a.edge.target)}${a.edge.then ? `, then ${esc(a.edge.then)}` : ""} · round ${a.edge.count}</p>` : "";
  const rule = rules.length ? `<p class="rule-line">${rules.map((r) => esc(r.text)).join("<br>")}</p>` : "";
  const tab = TABS.includes(S.tab) ? S.tab : defaultTab(a);
  const tabs = [["input", "Input"], ["output", "Output"], ["session", "Session"]]
    .map(([k, label]) => `<button type="button" role="tab" id="tab-${k}" data-tab="${k}" aria-controls="pane" aria-selected="${tab === k}" tabindex="${tab === k ? 0 : -1}">${label}</button>`).join("");
  const follow = tab === "session" && !a.ended_at && d.live
    ? `<label class="live-tag"><input type="checkbox" data-act="follow-log" ${S.followLog ? "checked" : ""}>Follow the log</label>` : "";
  return `<div class="detail-head">
      <div class="ref">${esc(a.ref)}</div>
      <h3>${esc(a.step_id)} #${a.attempt} <span class="runner">${esc(a.runner || a.node_type)}</span> <span class="stx ${esc(a.status)}">${esc(stateText)}</span></h3>
      <dl class="facts">${facts}</dl>${edge}${rule}
    </div>
    <div class="tabs" role="tablist" aria-label="Attempt">${tabs}${follow}</div>
    <div class="pane" id="pane" role="tabpanel" aria-labelledby="tab-${tab}" tabindex="0">${paneHtml(tab, det)}</div>`;
}

function defaultTab(a) { return !a.ended_at || a.status === "interrupted" ? "session" : "output"; }

function paneHtml(tab, det) {
  const a = det.attempt;
  if (tab === "input") {
    if (det.prompt != null) return `<pre>${esc(det.prompt)}</pre>`;
    if (a.cmd) return `<h5>command</h5><pre>${esc(a.cmd)}</pre>`;
    return `<p class="muted">${a.node_type === "agent" ? "The prompt of this attempt is no longer in the run directory." : "This attempt sent no prompt; its command shows once it ends."}</p>`;
  }
  if (tab === "output") {
    const out = [];
    if (a.error) out.push(`<h5>error${a.end_kind ? ` · ${esc(a.end_kind)}` : ""}</h5><p class="err">${esc(a.error)}</p>`);
    if (a.exit_code != null) out.push(`<h5>exit code</h5><pre>${esc(a.exit_code)}</pre>`);
    for (const [k, v] of Object.entries(a.outputs || {})) out.push(`<h5>${esc(k)}</h5>${valueHtml(k, v)}`);
    if (a.absent?.length) out.push(`<h5>left out (optional)</h5><p class="muted">${esc(a.absent.join(", "))}</p>`);
    if (!out.length) return `<p class="muted">${a.ended_at ? "This attempt declared no outputs." : "Outputs show once the attempt ends."}</p>`;
    return out.join("");
  }
  const log = det.log;
  if (!log) return `<p class="muted">This attempt has no session log in the run directory.</p>`;
  if (log.steps) {
    if (!log.steps.length) return `<p class="muted">The log holds no step yet.</p>`;
    return `<div class="log">${log.steps.map(stepHtml).join("")}</div>`;
  }
  const why = `<p class="muted">${log.harness ? `The harness <code>${esc(log.harness)}</code> has no log reader installed next to dop-yard; these are the raw lines.` : "The raw output of this attempt."}</p>`;
  const more = (log.harness ? why : "") + (log.lines_left_out ? `<p class="muted">${log.lines_left_out} earlier lines left out.</p>` : "");
  return `${more}<pre>${esc((log.lines || []).join("\n"))}</pre>`;
}

function valueHtml(key, v) {
  if (key.endsWith(".findings") && Array.isArray(v)) {
    if (!v.length) return `<p class="muted">No findings.</p>`;
    return `<ul class="findings">${v.map((f) => {
      const loc = [f.file, f.line].filter((x) => x != null && x !== "").join(":");
      const body = f.body ?? f.text ?? f.summary ?? JSON.stringify(f);
      return `<li><span class="sev ${esc(f.severity || "")}">${esc(f.severity || "")}</span> <span class="loc">${esc(loc)}</span>${f.title ? ` <b>${esc(f.title)}</b>` : ""}<p>${esc(body)}</p></li>`;
    }).join("")}</ul>`;
  }
  if (typeof v === "string") return `<pre>${esc(v)}</pre>`;
  return `<pre>${esc(JSON.stringify(v, null, 2))}</pre>`;
}

function stepHtml(s) {
  if (s.kind === "session") return `<div class="divider">Session started · ${esc(s.title)}</div>`;
  if (s.kind === "result") return `<div class="divider${s.failed ? " bad" : ""}">Session ${s.failed ? "failed" : "ended"} · ${esc(s.title)}</div>${s.text ? `<div class="say">${esc(s.text)}</div>` : ""}`;
  if (s.kind === "text") return `<div class="say">${s.title ? `<b>${esc(s.title)}:</b> ` : ""}${esc(s.text.trim())}</div>`;
  const oneLine = s.text && !s.text.includes("\n") && s.text.length <= 140;
  const body = [!oneLine && s.text ? s.text : null, s.output || null].filter(Boolean).join("\n\n— output —\n");
  return `<details class="${s.failed ? "bad" : ""}"><summary><b>${esc(s.title)}</b>${oneLine ? `<code>${esc(s.text)}</code>` : ""}${s.failed ? ' <span class="sev high">failed</span>' : ""}</summary>${body ? `<pre>${esc(body)}</pre>` : ""}</details>`;
}

function setRangeAfterClose() {
  const back = S.range === "lane" ? S.rangeBefore || "all" : S.range;
  S.follow = null;
  setRange(back);
}

function closeDrawer() {
  S.drawerHtml = null;
  S.boardHtml = null;
  if (S.follow) setRangeAfterClose();
  S.follow = null; S.sel = null; S.detail = null; S.detailKey = null; S.tab = null;
  $("drawer").hidden = true;
  $("drawer").innerHTML = "";
  $("board").hidden = false;
  writeHash();
}

// ------------------------------------------------------------------ data

const keyOf = (sel) => (sel ? `${sel.run}|${sel.node}|${sel.attempt}|${sel.task || ""}|${sel.started_at || ""}` : "");

async function loadDetail(force) {
  if (!S.sel) return;
  const key = keyOf(S.sel);
  const current = S.detail && S.detailKey === key;
  const ended = current && S.detail.attempt?.ended_at;
  if (current && ended && !force) return;
  const q = new URLSearchParams({ run: S.sel.run, node: S.sel.node, attempt: String(S.sel.attempt) });
  if (S.sel.task) q.set("task", S.sel.task);
  if (S.sel.started_at) q.set("started_at", S.sel.started_at);
  try {
    const res = await fetch(`/api/attempt?${q}`, { cache: "no-store" });
    const body = await res.json();
    if (keyOf(S.sel) !== key) return;
    S.detail = res.ok ? body : { error: body.error || `HTTP ${res.status}` };
    S.detailKey = key;
  } catch (e) {
    S.detail = { error: `dop-yard did not answer: ${e.message}` };
    S.detailKey = key;
  }
  if (S.follow) renderDrawer();
}

async function loadWave() {
  const q = new URLSearchParams(location.search).get("run");
  try {
    const res = await fetch(`/api/wave${q ? `?run=${encodeURIComponent(q)}` : ""}`, { cache: "no-store" });
    const d = await res.json();
    S.failedSince = null;
    $("notice").hidden = true;
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    if (d.empty) { renderEmpty(d); return POLL_IDLE_MS; }
    S.data = d;
    render();
    if (S.follow && S.sel) loadDetail(false);
    return d.live ? POLL_LIVE_MS : POLL_IDLE_MS;
  } catch (e) {
    S.failedSince = S.failedSince || Date.now();
    const n = $("notice");
    n.hidden = false;
    n.textContent = `No answer from dop-yard since ${clock(S.failedSince)} (${e.message}); retrying every ${POLL_LIVE_MS / 1000} s. Is \`dop-yard\` still running?`;
    return POLL_LIVE_MS;
  }
}

function renderEmpty(d) {
  $("timetable").innerHTML = "";
  $("plot").innerHTML = "";
  $("board").innerHTML = `<div class="empty-state"><h2>No wave yet</h2><p>dop-yard reads ${esc(d.runs_dir)} and finds no wave run there.</p><p>Start one with <code>dop run &lt;workflow.yaml&gt;</code>; this page picks it up within ten seconds.</p></div>`;
}

function render() {
  const d = S.data;
  if (!d) return;
  const box = $("graph-scroll");
  const avail = box.clientHeight - (box.querySelector(".axis-row")?.offsetHeight || 0);
  S.layout = layout(d, avail > 0 ? avail : Infinity);
  renderBar(d, S.layout);
  renderTimetable(d, S.layout);
  if (S.armFilter && !S.layout.experiments.some((x) => x.name === S.armFilter.exp && x.arms.some((a) => a.arm === S.armFilter.arm))) S.armFilter = null;
  renderGraph(d, S.layout);
  renderExps(d, S.layout);
  if (S.follow) renderDrawer(); else renderBoard(d, S.layout);
  $("graph-hint").textContent = S.follow ? "Esc or All lanes returns to the board" : "Select a lane or an attempt to follow it";
}

async function poll() {
  const wait = await loadWave();
  setTimeout(poll, wait);
}

// ------------------------------------------------------------------ state in the URL

function writeHash() {
  const h = new URLSearchParams();
  if (S.follow) h.set("lane", S.follow);
  if (S.sel) { h.set("node", S.sel.node); h.set("attempt", String(S.sel.attempt)); if (S.sel.task) h.set("task", S.sel.task); if (S.sel.started_at) h.set("at", S.sel.started_at); h.set("in", S.sel.run); }
  if (S.tab) h.set("tab", S.tab);
  if (S.armFilter) h.set("arm", `${S.armFilter.exp}:${S.armFilter.arm}`);
  history.replaceState(null, "", h.toString() ? `#${h}` : location.pathname + location.search);
}
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  S.follow = h.get("lane");
  if (h.get("node")) S.sel = { run: h.get("in") || S.follow, node: h.get("node"), attempt: Number(h.get("attempt")), task: h.get("task"), started_at: h.get("at") };
  const tab = h.get("tab");
  S.tab = TABS.includes(tab) ? tab : null;
  const arm = h.get("arm");
  const cut = arm ? arm.indexOf(":") : -1;
  S.armFilter = cut > 0 ? { exp: arm.slice(0, cut), arm: arm.slice(cut + 1) } : null;
}

// ------------------------------------------------------------------ interaction

function setRange(r) {
  S.range = r;
  document.querySelectorAll(".seg [data-range]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.range === r)));
  const laneBtn = document.querySelector('.seg [data-range="lane"]');
  laneBtn.disabled = !S.follow;
}

function revealSelection() {
  // bring the selected attempt's row, else the followed lane's latest one, into the graph's view
  const lane = laneByKey(S.follow);
  if (!lane || !S.layout) return;
  const at = lane.attempts.find((a) => same(a, S.sel)) || lane.attempts.at(-1);
  const row = at && S.layout.rowByNode.get(at.node_id);
  if (!row) return;
  const box = $("graph-scroll");
  const top = row.y, bottom = row.y + row.h, axis = 30;
  if (top < box.scrollTop || bottom > box.scrollTop + box.clientHeight - axis) box.scrollTo({ top: Math.max(0, top - box.clientHeight / 3), behavior: "smooth" });
}

function follow(laneKey, sel) {
  if (!S.follow) S.rangeBefore = S.range;
  S.follow = laneKey;
  S.sel = sel || null;
  S.detail = null; S.detailKey = null; S.tab = null; S.followLog = true;
  setRange(S.range === "all" ? "lane" : S.range);
  writeHash();
  render();
  revealSelection();
  loadDetail(true);
}

function wire() {
  readHash();
  $("plot").addEventListener("pointermove", (ev) => {
    const hit = ev.target.closest?.(".hit");
    document.querySelectorAll(".lane.hover").forEach((g) => g.classList.remove("hover"));
    if (!hit) { hideTip(); return; }
    const p = S.segs[Number(hit.dataset.seg)];
    hit.parentElement.classList.add("hover");
    showTip(segTip(p), ev.clientX, ev.clientY);
  });
  $("plot").addEventListener("pointerleave", hideTip);
  $("plot").addEventListener("click", (ev) => {
    const hit = ev.target.closest?.(".hit");
    if (!hit) return;
    const p = S.segs[Number(hit.dataset.seg)];
    const a = p.at;
    follow(p.lane.key, a.synthetic ? null : selOf(a));
  });
  $("timetable").addEventListener("pointermove", (ev) => {
    const row = ev.target.closest(".tt-step");
    const html = row && stepTip(row.dataset.node);
    if (html) showTip(html, ev.clientX, ev.clientY); else hideTip();
  });
  $("timetable").addEventListener("pointerleave", hideTip);
  $("timetable").addEventListener("focusin", (ev) => {
    const row = ev.target.closest(".tt-step");
    const html = row && stepTip(row.dataset.node);
    if (html) { const b = row.getBoundingClientRect(); showTip(html, b.right, b.top); }
  });
  $("timetable").addEventListener("focusout", hideTip);
  $("board").addEventListener("click", (ev) => {
    const sort = ev.target.closest("[data-sort]");
    if (sort) {
      const k = sort.dataset.sort;
      S.sort = S.sort.key === k ? { key: k, dir: -S.sort.dir } : { key: k, dir: 1 };
      renderBoard(S.data, S.layout);
      return;
    }
    const tr = ev.target.closest("tr[data-lane]");
    if (tr) follow(tr.dataset.lane);
  });
  $("board").addEventListener("pointerover", (ev) => { const tr = ev.target.closest("tr[data-lane]"); if (tr) peek(tr.dataset.lane); });
  $("board").addEventListener("pointerleave", () => peek(null));
  $("board").addEventListener("focusin", (ev) => { const tr = ev.target.closest("tr[data-lane]"); peek(tr ? tr.dataset.lane : null); });
  $("board").addEventListener("focusout", (ev) => { if (!$("board").contains(ev.relatedTarget)) peek(null); });
  $("board").addEventListener("keydown", (ev) => {
    const tr = ev.target.closest("tr[data-lane]");
    if (!tr) return;
    if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); follow(tr.dataset.lane); }
    if (ev.key === "ArrowDown") { ev.preventDefault(); tr.nextElementSibling?.focus(); }
    if (ev.key === "ArrowUp") { ev.preventDefault(); tr.previousElementSibling?.focus(); }
  });
  $("exps").addEventListener("click", async (ev) => {
    const copy = ev.target.closest("[data-copy]");
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.copy); copy.textContent = "Copied"; } catch { copy.textContent = "Select it"; }
      setTimeout(() => { copy.textContent = "Copy"; }, 1400);
      return;
    }
    const btn = ev.target.closest("[data-arm]");
    if (!btn) return;
    const pick = JSON.parse(btn.dataset.arm);
    const f = S.armFilter;
    S.armFilter = f && f.exp === pick.exp && f.arm === pick.arm ? null : pick;
    writeHash();
    render();
  });
  $("drawer").addEventListener("click", async (ev) => {
    const t = ev.target;
    if (t.closest('[data-act="back"]')) { const lane = S.follow; closeDrawer(); render(); document.querySelector(`tr[data-lane="${CSS.escape(lane)}"]`)?.focus(); return; }
    const copy = t.closest("[data-copy]");
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.copy); copy.textContent = "Copied"; } catch { copy.textContent = "Select it"; }
      setTimeout(() => { copy.textContent = "Copy"; }, 1400);
      return;
    }
    const att = t.closest("[data-att]");
    if (att) {
      S.sel = JSON.parse(att.dataset.att);
      S.detail = null; S.detailKey = null; S.tab = null; S.followLog = true;
      writeHash();
      renderDrawer();
      renderGraph(S.data, S.layout);
      revealSelection();
      loadDetail(true);
      return;
    }
    const tab = t.closest("[data-tab]");
    if (tab) { S.tab = tab.dataset.tab; writeHash(); renderDrawer(); if (S.tab === "session") { const p = $("drawer").querySelector(".pane"); if (p && S.followLog && !S.detail?.attempt?.ended_at) p.scrollTop = p.scrollHeight; } }
  });
  $("drawer").addEventListener("change", (ev) => {
    if (ev.target.matches('[data-act="follow-log"]')) S.followLog = ev.target.checked;
  });
  $("drawer").addEventListener("keydown", (ev) => {
    const tabBtn = ev.target.closest("[data-tab]");
    if (tabBtn && (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "Home" || ev.key === "End")) {
      ev.preventDefault();
      const i = TABS.indexOf(tabBtn.dataset.tab);
      const next = ev.key === "Home" ? 0 : ev.key === "End" ? 2 : (i + (ev.key === "ArrowRight" ? 1 : 2)) % 3;
      S.tab = TABS[next];
      writeHash();
      renderDrawer();
      $("drawer").querySelector(`[data-tab="${S.tab}"]`)?.focus();
      return;
    }
    const att = ev.target.closest(".att");
    if (!att) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const all = [...$("drawer").querySelectorAll(".att")];
      const i = all.indexOf(att) + (ev.key === "ArrowDown" ? 1 : -1);
      all[Math.max(0, Math.min(all.length - 1, i))]?.focus();
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && S.follow && !ev.target.closest?.("input, textarea")) { const lane = S.follow; closeDrawer(); render(); document.querySelector(`tr[data-lane="${CSS.escape(lane)}"]`)?.focus(); }
  });
  document.querySelector(".seg").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-range]");
    if (!b) return;
    setRange(b.dataset.range);
    if (S.data) renderGraph(S.data, S.layout);
  });
  // the splitter between graph and board
  const yard = $("yard");
  const split = $("splitter");
  const saved = Number(localStorage.getItem("dop-yard.split"));
  if (saved) document.documentElement.style.setProperty("--split", `${saved}%`);
  const setSplit = (pct) => {
    const v = Math.max(22, Math.min(80, pct));
    document.documentElement.style.setProperty("--split", `${v}%`);
    localStorage.setItem("dop-yard.split", String(v));
  };
  split.addEventListener("pointerdown", (ev) => {
    split.setPointerCapture(ev.pointerId);
    const move = (e) => { const r = yard.getBoundingClientRect(); setSplit(((e.clientY - r.top) / r.height) * 100); };
    const up = () => { split.removeEventListener("pointermove", move); split.removeEventListener("pointerup", up); if (S.data) render(); };
    split.addEventListener("pointermove", move);
    split.addEventListener("pointerup", up);
  });
  split.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") return;
    ev.preventDefault();
    const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--split")) || 56;
    setSplit(cur + (ev.key === "ArrowDown" ? 4 : -4));
    if (S.data) render();
  });
  let resizeTimer = null;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => S.data && render(), 120); });
  $("board").innerHTML = `<div class="skeleton">${'<i style="width:92%"></i>'.repeat(6)}</div>`;
}

wire();
if (S.follow) { S.rangeBefore = "all"; setRange("lane"); }
poll().then(() => { if (S.follow) { revealSelection(); loadDetail(true); } });
