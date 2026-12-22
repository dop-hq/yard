"use strict";
// The workflow view: one workflow as dopflow reads it for review (GET /api/workflow), in three views
// on one selection. Ablauf draws each flow as a BPMN lane, Fahrplan the outputs between steps,
// Kursbuch the workflow as a book of flows. Every fact comes from the payload; nothing is written.

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const VIEWS = ["ablauf", "fahrplan", "kursbuch"];
const S = { d: null, M: null, view: "ablauf", sel: null, folded: new Set(), shut: false };

// ------------------------------------------------------------------ the model

function letter(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(97 + ((n - 1) % 26)) + s;
  return s;
}

const COND_KINDS = new Set(["when", "items", "by", "on_fail.when", "on_findings.when"]);
const READER_KIND = {
  prompt: "its prompt", resume_prompt: "its resume prompt", cmd: "its command", comment: "a board comment",
  labels: "board labels", transition: "a board transition", when: "its when", items: "the pool's items",
  by: "its switch", "on_fail.when": "its on_fail when", "on_findings.when": "its on_findings when",
  from: "the drafts it files",
};

// names the task provider fills: the pass's task, its unit, and the wave's units and landed tasks
const BOARD_NAME = /^(task|unit)\.[\w.-]+$|^wave\.(units|landed_tasks)$/;
const refs = (text) => [...String(text || "").matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1]);
const words = (text) => [...String(text || "").matchAll(/\b(?:task|unit)\.[\w-]+|\bwave\.(?:units|landed_tasks)\b/g)].map((m) => m[0]);
const boardName = () => (S.d.board ? `the board (${S.d.board.provider})` : "the board");

// what the board gets on a run event, as a short line: "board: todo +parked"
function boardWrite(event) {
  const t = (S.d.board?.transitions || []).find((x) => x.event === event)
    || (event === "landed" ? (S.d.board?.transitions || []).find((x) => x.event === "success") : null);
  if (!t) return null;
  return `board: ${[t.to, ...t.add_labels.map((l) => `+${l}`), ...t.remove_labels.map((l) => `−${l}`)].join(" ")}`;
}

function switchWays(st, mods) {
  const s = st.s;
  if (s.type !== "switch") return [];
  const byFlow = new Map();
  const add = (flow, value) => {
    if (!byFlow.has(flow)) byFlow.set(flow, []);
    const list = byFlow.get(flow);
    if (!list.includes(value)) list.push(value);
  };
  for (const [val, flow] of Object.entries(s.cases || {})) add(flow, val);
  if (s.default) {
    const enums = [...new Set(Object.values(mods).flatMap((m) => (m.outputs || []).filter((o) => o.key === s.by).flatMap((o) => o.enum || [])))];
    const rest = enums.filter((v) => !(v in (s.cases || {})));
    if (rest.length) for (const v of rest) add(s.default, v);
    else if (!byFlow.has(s.default)) add(s.default, "default");
  }
  return [...byFlow.entries()].map(([flow, values]) => ({ flow, values }));
}

function build(d) {
  const wf = d.workflow;
  const mods = d.modules || {};
  const steps = new Map();
  const flows = d.flow_order.filter((n) => wf.flows[n]).map((name) => ({
    name, description: (wf.flow_descriptions || {})[name] || null, unreached: d.unreached.includes(name),
    steps: [], issues: [], roles: [],
  }));
  const flowBy = new Map(flows.map((f) => [f.name, f]));
  let n = 0;
  const rules = [];
  for (const f of flows) {
    wf.flows[f.name].forEach((s, i) => {
      const mod = s.module ? mods[s.module] || null : null;
      const st = { key: `${f.name}/${s.step_id}`, flow: f.name, id: s.step_id, i, s, mod, ways: [], rules: [], issues: [], writes: [], reads: [] };
      st.ways = switchWays(st, mods);
      for (const kind of ["when", "on_fail", "on_findings"]) {
        if (!s[kind]) continue;
        const r = { kind, letter: letter(n++), v: s[kind], st };
        st.rules.push(r);
        rules.push(r);
      }
      f.steps.push(st);
      steps.set(st.key, st);
    });
  }
  // what each flow is to the others
  const role = (name, text) => flowBy.get(name)?.roles.push(text);
  if (flowBy.has(wf.entry)) role(wf.entry, "entry: dop run starts here");
  if (wf.land && flowBy.has(wf.land)) role(wf.land, "lands each lane");
  const pools = new Map();
  for (const f of flows) for (const st of f.steps) if (st.s.type === "pool" && st.s.run) pools.set(st.s.run, [...(pools.get(st.s.run) || []), st.key]);
  const poolRole = (d.board?.units_by || "task") === "task" ? "runs once per task, each task in a lane of its own" : "runs once per task, a unit's tasks one after another in one lane";
  for (const [run, keys] of pools) role(run, `${poolRole}, for ${keys.join(" and ")}`);
  for (const f of flows) for (const st of f.steps) {
    if (st.s.type === "subflow" && st.s.run) role(st.s.run, `run by ${st.key}`);
    for (const w of st.ways) role(w.flow, `switched by ${st.key} when ${st.s.by} is ${w.values.join(" or ")}`);
    for (const r of st.rules) if (r.v.call && flowBy.has(r.v.call)) role(r.v.call, `called by ${st.key} on ${r.kind === "on_fail" ? "failure" : "findings"}`);
  }
  const armFlows = new Map();
  for (const x of Object.values(d.experiments || {})) for (const [arm, a] of Object.entries(x.arms || {})) {
    if (a.flow && flowBy.has(a.flow)) { role(a.flow, `flow of the arm ${arm} in the experiment ${x.name}`); armFlows.set(a.flow, { exp: x.name, arm }); }
  }
  for (const f of flows) if (f.unreached && !armFlows.has(f.name)) f.roles.push(`not reached from ${wf.entry}`);

  // findings, at the step, else the module's steps, else the flow, else the workflow
  const general = [];
  for (const is of d.issues) {
    const at = is.flow && is.step ? steps.get(`${is.flow}/${is.step}`) : null;
    if (at) { at.issues.push(is); continue; }
    const users = is.module && mods[is.module] ? mods[is.module].used_by.map((k) => steps.get(k)).filter(Boolean) : [];
    if (users.length) { users.forEach((u) => u.issues.push(is)); continue; }
    if (is.flow && flowBy.has(is.flow)) { flowBy.get(is.flow).issues.push(is); continue; }
    general.push(is);
  }

  // outputs: who writes them, who reads them
  const outputs = d.outputs.map((o) => ({ ...o, writers: [], readersAt: [] }));
  for (const o of outputs) {
    const writers = [...o.modules.flatMap((m) => (mods[m]?.used_by || [])), ...o.steps];
    for (const k of writers) { const st = steps.get(k); if (st && !o.writers.includes(st)) { st.writes.push(o); o.writers.push(st); } }
    for (const rd of o.readers) {
      const at = rd.flow && rd.step ? [steps.get(`${rd.flow}/${rd.step}`)] : rd.module ? (mods[rd.module]?.used_by || []).map((k) => steps.get(k)) : [];
      for (const st of at.filter(Boolean)) { st.reads.push({ o, rd }); o.readersAt.push({ st, rd }); }
    }
  }
  const order = [...steps.values()];
  const first = (o) => { const i = o.writers.length ? Math.min(...o.writers.map((w) => order.indexOf(w))) : Infinity; return i; };
  outputs.sort((a, b) => first(a) - first(b) || a.key.localeCompare(b.key));
  const outBy = new Map(outputs.map((o) => [o.key, o]));

  // the board: the names a step reads that the task provider fills, and what a step writes to it
  for (const st of steps.values()) {
    const reads = new Map();
    const add = (name, where) => { if (BOARD_NAME.test(name)) reads.set(name, [...new Set([...(reads.get(name) || []), where])]); };
    const m = st.mod;
    if (m) {
      for (const n of m.placeholders || []) add(n, m.type === "agent" ? "its prompt" : "its command");
      for (const n of refs(m.requires)) add(n, "its requires");
    }
    for (const r of st.rules) for (const n of words(r.kind === "when" ? r.v : r.v.when)) add(n, r.kind === "when" ? "its when" : "an edge condition");
    if (st.s.type === "pool" && st.s.items === "wave.units") add("wave.units", "the pool's items");
    for (const l of st.s.labels || []) for (const n of refs(l)) add(n, "its labels");
    st.boardReads = reads;
    st.boardWrites = [
      st.s.type === "file-tasks" ? "files new tasks" : null,
      m && (m.outputs || []).some((o) => o.key === "task.park") ? "can park the task" : null,
    ].filter(Boolean);
  }
  const boardNames = [...new Set([...steps.values()].flatMap((st) => [...st.boardReads.keys()]))].sort();

  // the flows that run for one task: a pool's flow, the land flow, an arm's flow, and what they call
  const perTask = new Set([...pools.keys(), ...armFlows.keys(), ...(wf.land ? [wf.land] : [])]);
  for (const name of [...perTask]) flowBy.get(name) && (flowBy.get(name).poolRun = pools.has(name));
  // with units of several tasks, a pool's flow and an arm's flow run once per task of the unit, in turn
  const severalTasks = (d.board?.units_by || "task") !== "task";
  const landPer = new Map();
  for (const st of steps.values()) if (st.s.type === "pool" && st.s.run) landPer.set(st.s.run, [...(landPer.get(st.s.run) || []), st.s.land_per || "unit"]);
  for (const f of flows) if (severalTasks && (pools.has(f.name) || armFlows.has(f.name))) {
    f.passes = true;
    const per = landPer.get(f.name) || [...landPer.values()].flat();
    f.landPerTask = per.length > 0 && per.every((x) => x === "task");
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of flows) if (perTask.has(f.name)) for (const st of f.steps) {
      const targets = [
        ...(st.s.type === "subflow" && st.s.run ? [st.s.run] : []),
        ...st.ways.map((w) => w.flow),
        ...st.rules.map((r) => r.v.call).filter(Boolean),
      ];
      for (const t of targets) if (flowBy.has(t) && !perTask.has(t)) { perTask.add(t); grew = true; }
    }
  }
  return { wf, mods, flows, flowBy, steps, rules, general, outputs, outBy, armFlows, boardNames, perTask };
}

// ------------------------------------------------------------------ words

const code = (v) => `<code>${esc(v)}</code>`;
const plural = (n, one, many) => { const k = Number(n); return `${k} ${k === 1 ? one : many}`; }; // a number only, so it is safe in markup

function ruleText(r) {
  const v = r.v;
  if (r.kind === "when") return `Runs only when ${code(v)}; otherwise the flow goes on without it.`;
  const on = r.kind === "on_fail" ? "On failure" : `On findings${v.min_severity && v.min_severity !== "low" ? ` of ${esc(v.min_severity)} severity or higher` : ""}`;
  const cond = v.when ? ` and when ${code(v.when)}` : "";
  const go = v.goto
    ? `goes back to <b>${esc(v.goto)}</b>${v.session === "resume" ? " with its session resumed" : ""}, at most ${plural(v.max, "round", "rounds")}`
    : `calls <b>${esc(v.call)}</b> and then ${v.then ? `goes on at <b>${esc(v.then)}</b>` : "runs this step again"}, at most ${plural(v.max, "time", "times")}`;
  const stag = v.stop_on_stagnation ? "; it stops early when a round finds at least as many blocking findings as the one before" : "";
  let end;
  if (r.kind === "on_fail") end = v.park ? "when the call fails or the rounds run out, the run parks on this step" : "when the rounds run out, the run fails";
  else if (v.exhausted === "pass") end = v.fail_severity ? `when the loop ends, the flow goes on, unless a finding of ${esc(v.fail_severity)} severity or higher is still open: then the run fails` : "when the loop ends, the flow goes on with the findings left open";
  else end = "when the loop ends, the run fails";
  return `${on}${cond}, it ${go}${stag}; ${end}.`;
}

function endsOf(st) {
  const t = st.s.type;
  if (t !== "agent" && t !== "exec") return [];
  const out = [];
  if (!st.s.on_fail) out.push("A failure here fails the run.");
  return out;
}

function kindLine(st, withLock = true) {
  const s = st.s;
  if (s.type === "pool") return `pool · ${s.run || "?"} ×${s.concurrency ?? 1}`;
  if (s.type === "subflow") return `runs ${s.run || "?"}`;
  if (s.type === "switch") return `switch · ${s.by || "?"}`;
  if (s.type === "file-tasks") return "files tasks";
  const acc = s.access === "worktree-write" ? " · worktree" : s.access ? ` · ${s.access}` : "";
  return `${s.type}${acc}${withLock && s.lock ? ` · lock ${s.lock}` : ""}`;
}

function describe(st) {
  if (st.s.description) return { text: st.s.description, from: null };
  if (st.mod?.description) return { text: st.mod.description, from: `the module ${st.mod.name}` };
  return { text: null, from: null };
}

const worst = (issues) => (issues.some((i) => i.severity === "error") ? "error" : issues.length ? "warning" : null);
function issueTag(issues) {
  if (!issues.length) return "";
  const e = issues.filter((i) => i.severity === "error").length;
  const w = issues.length - e;
  return [e ? `<span class="tag error">${plural(e, "error", "errors")}</span>` : "", w ? `<span class="tag warning">${plural(w, "warning", "warnings")}</span>` : ""].join(" ");
}

// ------------------------------------------------------------------ Ablauf: BPMN lanes

const TH = 58, X0 = 72, WAY_STEP = 50, BH = 34;
let TW = 136, GAP = 30;

// sizes the tasks so the longest lane fits `avail` px, within readable bounds
function fitLanes(flows, avail) {
  const n = Math.max(1, ...flows.map((f) => f.steps.length));
  GAP = 24;
  TW = Math.max(118, Math.min(140, Math.floor((avail - X0 - 130) / n - GAP)));
}

function fit(text, px, size) {
  const max = Math.floor(px / (size * 0.49));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// a step id in one or two lines that fit `px`: split at the hyphen nearest the middle
function nameLines(id, px, size) {
  const max = Math.floor(px / (size * 0.56));
  if (id.length <= max) return [id];
  let best = -1;
  for (let i = id.indexOf("-"); i >= 0; i = id.indexOf("-", i + 1)) {
    if (i + 1 <= max && id.length - i - 1 <= max && (best < 0 || Math.abs(i - id.length / 2) < Math.abs(best - id.length / 2))) best = i;
  }
  if (best >= 0) return [id.slice(0, best + 1), id.slice(best + 1)];
  return [id.slice(0, max), fit(id.slice(max), px, size)];
}

function belowItems(st) {
  const items = [];
  if (st.s.type === "pool" && st.s.run) items.push({ kind: "note", lines: (S.d.board?.units_by || "task") === "task" ? ["a lane per task", `runs ${st.s.run}`] : ["a lane per unit", `runs ${st.s.run} per task`], go: st.s.run });
  const ends = new Map();
  for (const r of st.rules) {
    if (r.kind === "when") continue;
    if (r.v.call) { items.push({ kind: "call", r, text: r.v.call, end: r.v.park ? "parked" : "failed" }); continue; }
    if (r.kind === "on_findings" && r.v.exhausted === "pass" && !r.v.fail_severity) continue;
    const e = ends.get("failed") || { kind: "end", end: "failed", letters: [] };
    e.letters.push(r.letter);
    ends.set("failed", e);
  }
  return [...items, ...ends.values()];
}

function flowEnd(f, M) {
  if (f.name === M.wf.land) return { cls: "landed", text: "landed" };
  if (f.passes) return { cls: "", text: !M.wf.land ? "task done → next task" : f.landPerTask ? `task done → ${M.wf.land}, then the next task` : `task done → next task; after the last → ${M.wf.land}` };
  if (f.poolRun) return { cls: "", text: M.wf.land ? `lane done → ${M.wf.land}` : "lane done" };
  if (f.name === M.wf.entry) return { cls: "", text: "run done" };
  if (f.roles.some((r) => r.startsWith("called by") || r.startsWith("run by") || r.startsWith("switched by"))) return { cls: "", text: "back to the caller" };
  if (M.armFlows.has(f.name)) return { cls: "", text: M.wf.land ? `lane done → ${M.wf.land}` : "lane done" };
  return { cls: "", text: "done" };
}

// where each step stands: its x and width; a switch step spans its split gateway, the yard for its
// case labels, one flow box per way and its join gateway, so the ways meet at the next step
function laneLayout(f) {
  const pos = [];
  let x = X0;
  for (const st of f.steps) {
    if (st.s.type === "switch" && st.ways.length) {
      const label = (vs) => vs.join(" · ");
      const yard = Math.max(70, ...[st.s.by || "", ...st.ways.map((w) => label(w.values))].map((t) => t.length * 6.4 + 12));
      const splitX = x + 13, bx = splitX + 16 + yard, bw = Math.max(118, TW), joinX = bx + bw + 26;
      const w = (joinX + 13) - x;
      pos.push({ x, w, sw: { ways: st.ways, splitX, bx, bw, joinX, label } });
      x += w + GAP;
    } else {
      pos.push({ x, w: TW, sw: null });
      x += TW + GAP;
    }
  }
  return { pos, endX: x + 10 };
}

function laneSvg(f, M, selKey) {
  const L = laneLayout(f), pos = L.pos;
  const arcs = [];
  for (const st of f.steps) for (const r of st.rules) {
    if (!r.v.goto) continue;
    const t = f.steps.findIndex((x) => x.id === r.v.goto);
    if (t >= 0) arcs.push({ from: st.i, to: t, r });
  }
  arcs.sort((a, b) => Math.abs(a.from - a.to) - Math.abs(b.from - b.to));
  const levels = [];
  for (const a of arcs) {
    const lo = Math.min(pos[a.from].x, pos[a.to].x), hi = Math.max(pos[a.from].x, pos[a.to].x);
    let k = 0;
    while ((levels[k] || []).some(([l, h]) => !(hi < l || lo > h))) k += 1;
    (levels[k] ||= []).push([lo, hi]);
    a.level = k;
  }
  const readers = f.steps.filter((st) => st.boardReads.size), writers = f.steps.filter((st) => st.boardWrites.length);
  const store = readers.length || writers.length;
  const annotate = M.perTask.has(f.name) && S.d.board;
  const framed = !!f.passes, fpad = framed ? 10 : 0;
  const below = f.steps.map(belowItems);
  const rowH = annotate ? 58 : 46;
  const maxItems = Math.max(0, ...below.map((b) => b.length));
  const maxSwitchExtra = Math.max(0, ...f.steps.map((st) => (st.ways.length > 1 ? (st.ways.length - 1) * WAY_STEP + BH / 2 - TH / 2 : 0)));
  const top = 22 + (store ? 44 : 0) + fpad + levels.length * 26;
  const cy = top + TH / 2;
  const bottom = top + TH + Math.max(maxSwitchExtra + 18, maxItems ? 14 + maxItems * rowH : 18);
  const height = bottom + (annotate ? 14 : 0) + (framed ? 26 : 0);
  const endX = L.endX;
  const end = flowEnd(f, M);
  const width = endX + 30 + Math.max(60, end.text.length * 6.5, annotate ? 150 : 0);
  const p = [];
  if (store) {
    const busY = 31, last = Math.max(...[...readers, ...writers].map((st) => pos[st.i].x + pos[st.i].w - 16));
    p.push(`<g class="store"><title>${esc(boardName())}</title><path d="M20 22v18a14 4 0 0 0 28 0V22"/><ellipse cx="34" cy="22" rx="14" ry="4"/><path class="rim" d="M20 27a14 4 0 0 0 28 0"/></g>`);
    p.push(`<text class="lbl" x="56" y="${busY - 7}">${esc(boardName())}</text>`);
    p.push(`<path class="assoc" d="M48 ${busY}H${last}"/>`);
    for (const st of readers) {
      const { x, w } = pos[st.i];
      p.push(`<path class="assoc" d="M${x + w - 16} ${busY}V${top - 3}" marker-end="url(#ah-a)"><title>${esc(`${st.id} reads ${[...st.boardReads.keys()].join(", ")}`)}</title></path>`);
    }
    for (const st of writers) {
      const { x, w } = pos[st.i];
      p.push(`<path class="assoc" d="M${x + w - 24} ${top - 1}V${busY + 3}" marker-end="url(#ah-a)"><title>${esc(`${st.id} ${st.boardWrites.join(", ")}`)}</title></path>`);
    }
  }
  if (framed) {
    const fy = 22 + (store ? 44 : 0) - 8, fw = width - 14, fh = height - fy - 6;
    p.push(`<rect class="passes" x="6" y="${fy}" width="${fw}" height="${fh}" rx="10"><title>runs once per task of the unit</title></rect>`);
    const my = fy + fh - 17;
    p.push(`<path class="mi" d="M18 ${my}h14M18 ${my + 4}h14M18 ${my + 8}h14"><title>sequential: one task after the other</title></path>`);
    p.push(`<text class="lbl" x="40" y="${my + 8}">once per task of the unit, one task after the other in dependency order</text>`);
  }
  p.push(`<circle class="start" cx="34" cy="${cy}" r="12"/>`);
  p.push(`<path class="flow" d="M46 ${cy}H${X0 - 2}" marker-end="url(#ah)"/>`);
  f.steps.forEach((st, i) => {
    const { x, w, sw } = pos[i], t = top, c = cy;
    const next = i + 1 < f.steps.length ? pos[i + 1].x : endX - 13;
    const whenRule = st.rules.find((r) => r.kind === "when");
    if (whenRule) {
      const dx = x - GAP + 4;
      p.push(`<polygon class="cond" points="${dx},${c} ${dx + 7},${c - 7} ${dx + 14},${c} ${dx + 7},${c + 7}"/>`);
      p.push(`<text class="ft" x="${dx + 3}" y="${c - 11}">${esc(whenRule.letter)}</text>`);
    }
    p.push(`<path class="flow" d="M${x + w} ${c}H${next - 2}" marker-end="url(#ah)"/>`);
    const sev = worst(st.issues);
    if (sw) {
      const gwCls = ["gw", st.key === selKey ? "sel" : "", f.unreached ? "unreached" : ""].filter(Boolean).join(" ");
      const swLabel = `${st.id}, switch by ${st.s.by || "?"}${st.rules.length ? `, rules ${st.rules.map((r) => r.letter).join(" ")}` : ""}${sev ? `, ${plural(st.issues.length, "finding", "findings")}` : ""}`;
      p.push(`<g class="${gwCls}" data-key="${esc(st.key)}" tabindex="0" role="button" aria-label="${esc(swLabel)}"><title>${esc(`${st.id}: switch on ${st.s.by}`)}</title><polygon points="${sw.splitX - 13},${c} ${sw.splitX},${c - 13} ${sw.splitX + 13},${c} ${sw.splitX},${c + 13}"/><path d="M${sw.splitX - 5} ${c - 5}l10 10M${sw.splitX + 5} ${c - 5}l-10 10"/>${sev ? `<circle class="dot ${sev}" cx="${sw.splitX + 11}" cy="${c - 11}" r="4"/>` : ""}</g>`);
      p.push(`<g class="gw"><title>${esc(`the ways of ${st.s.by} meet again`)}</title><polygon points="${sw.joinX - 13},${c} ${sw.joinX},${c - 13} ${sw.joinX + 13},${c} ${sw.joinX},${c + 13}"/><path d="M${sw.joinX - 5} ${c - 5}l10 10M${sw.joinX + 5} ${c - 5}l-10 10"/></g>`);
      p.push(`<text class="lbl gkey" x="${sw.splitX + 16}" y="${c - 22}">${esc(st.s.by || "")}</text>`);
      sw.ways.forEach((way, r) => {
        const wy = c + r * WAY_STEP;
        p.push(`<text class="lbl way" x="${sw.splitX + 16}" y="${wy - 6}">${esc(sw.label(way.values))}</text>`);
        const out = r ? `M${sw.splitX} ${c + 13}V${wy}H${sw.bx - 2}` : `M${sw.splitX + 13} ${c}H${sw.bx - 2}`;
        p.push(`<path class="flow" d="${out}" marker-end="url(#ah)"/>`);
        p.push(`<g class="callgo" data-flow="${esc(way.flow)}" tabindex="0" role="button" aria-label="${esc(`opens flow ${way.flow} for ${sw.label(way.values)}`)}"><title>${esc(`${way.flow} (${sw.label(way.values)})`)}</title><rect class="callbox" x="${sw.bx}" y="${wy - BH / 2}" width="${sw.bw}" height="${BH}" rx="6"/><text class="callname" x="${sw.bx + sw.bw / 2}" y="${wy + 5}">${esc(fit(way.flow, sw.bw - 12, 13))}</text></g>`);
        const back = r ? `M${sw.bx + sw.bw} ${wy}H${sw.joinX}V${c + 15}` : `M${sw.bx + sw.bw} ${c}H${sw.joinX - 15}`;
        p.push(`<path class="flow" d="${back}" marker-end="url(#ah)"/>`);
      });
      return;
    }
    const cls = ["task", st.s.type === "subflow" ? "call" : "", st.key === selKey ? "sel" : "", f.unreached ? "unreached" : ""].filter(Boolean).join(" ");
    const label = `${st.id}, ${kindLine(st)}${st.rules.length ? `, rules ${st.rules.map((r) => r.letter).join(" ")}` : ""}${sev ? `, ${plural(st.issues.length, "finding", "findings")}` : ""}`;
    p.push(`<g class="${cls}" data-key="${esc(st.key)}" tabindex="0" role="button" aria-label="${esc(label)}"><title>${esc(st.id)}</title>
      <rect class="ring" x="${x - 3}" y="${t - 3}" width="${TW + 6}" height="${TH + 6}" rx="8"/>
      <rect class="box" x="${x}" y="${t}" width="${TW}" height="${TH}" rx="6"/>
      ${nameLines(st.id, TW - 22, 14).map((ln, k, all) => `<text class="name" x="${x + TW / 2}" y="${t + (all.length > 1 ? 18 + k * 15 : 24)}">${esc(ln)}</text>`).join("")}
      <text class="kind" x="${x + TW / 2}" y="${t + (nameLines(st.id, TW - 22, 14).length > 1 ? 47 : 40)}">${esc(fit(kindLine(st, false), TW - 12, 11.5))}</text>
      ${st.s.type === "pool" ? `<path class="mi" d="M${x + 12} ${t + TH - 14}v8M${x + 17} ${t + TH - 14}v8M${x + 22} ${t + TH - 14}v8"/>` : ""}
      ${st.s.lock ? `<g class="lock"><title>${esc(`lock ${st.s.lock}`)}</title><rect x="${x + 7}" y="${t + 9}" width="10" height="8" rx="1.5"/><path d="M${x + 9} ${t + 9}v-2.5a3 3 0 0 1 6 0V${t + 9}"/></g>` : ""}
      ${sev ? `<circle class="dot ${sev}" cx="${x + TW - 8}" cy="${t + 8}" r="4.5"/>` : ""}</g>`);
    // what hangs below the step: pool lanes, calls and the ends its edges lead to
    below[i].forEach((it, j) => {
      const y = t + TH + 14 + j * rowH;
      const tx = x + 10;
      p.push(`<path class="trunk" d="M${tx} ${t + TH}V${y + 15}H${tx + 12}"/>`);
      if (it.kind === "note") {
        p.push(`<g class="callgo" data-flow="${esc(it.go)}" tabindex="0" role="button" aria-label="${esc(it.lines.join(", "))}">${it.lines.map((ln, k) => `<text class="lbl" x="${tx + 16}" y="${y + 13 + k * 14}">${esc(fit(ln, TW + GAP - 30, 12))}</text>`).join("")}</g>`);
      } else if (it.kind === "call") {
        const bw = Math.max(80, TW - 30);
        p.push(`<text class="ft" x="${tx + 2}" y="${y + 6}">${esc(it.r.letter)}</text>`);
        p.push(`<g class="callgo" data-flow="${esc(it.text)}" tabindex="0" role="button" aria-label="calls ${esc(it.text)}"><rect class="callbox" x="${tx + 14}" y="${y}" width="${bw}" height="30" rx="6"/><text class="callname" x="${tx + 14 + bw / 2}" y="${y + 20}">${esc(fit(it.text, bw - 10, 13))}</text></g>`);
        const ex = tx + 14 + bw + 24;
        p.push(`<path class="flow" d="M${tx + 14 + bw} ${y + 15}H${ex - 12}" marker-end="url(#ah)"/><circle class="end ${it.end}" cx="${ex}" cy="${y + 15}" r="9"/><text class="lbl mid" x="${ex}" y="${y + 40}">${it.end}</text>`);
        const bw2 = annotate && boardWrite(it.end === "parked" ? "parked" : "failure");
        if (bw2) p.push(`<text class="lbl mid bw" x="${ex}" y="${y + 53}"><title>${esc(bw2)}</title>${esc(fit(bw2, TW + GAP - 10, 12))}</text>`);
      } else {
        p.push(`<circle class="end ${it.end}" cx="${tx + 24}" cy="${y + 15}" r="9"/><text class="lbl" x="${tx + 38}" y="${y + 19}">${it.end}</text><text class="ft" x="${tx + 2}" y="${y + 6}">${esc(it.letters.join(" "))}</text>`);
        const bw2 = annotate && boardWrite("exhausted");
        if (bw2) p.push(`<text class="lbl bw" x="${tx + 38}" y="${y + 33}"><title>${esc(bw2)}</title>${esc(fit(bw2, TW + GAP - 40, 12))}</text>`);
      }
    });
  });
  for (const a of arcs) {
    const t = top;
    const sx = pos[a.from].x + pos[a.from].w * 0.62 - a.level * 8;
    const tx = pos[a.to].x + pos[a.to].w * 0.38 + a.level * 8;
    const y = t - 14 - a.level * 26;
    p.push(`<path class="loop" d="M${sx} ${t}V${y}H${tx}V${t - 3}" marker-end="url(#ah)"/>`);
    const v = a.r.v;
    const lbl = `≤${v.max}${v.session === "resume" ? " · resume" : ""}${v.stop_on_stagnation ? " · stagnation" : ""}`;
    p.push(`<text class="lbl mid" x="${(sx + tx) / 2}" y="${y - 5}"><tspan class="ft">${esc(a.r.letter)}</tspan><tspan dx="5">${esc(lbl)}</tspan></text>`);
  }
  p.push(`<circle class="end ${end.cls}" cx="${endX}" cy="${cy}" r="12"/><text class="lbl" x="${endX + 20}" y="${cy + 4}">${esc(end.text)}</text>`);
  const endWrite = annotate && (f.name === M.wf.land ? boardWrite("landed") : f.poolRun || M.armFlows.has(f.name) ? boardWrite("success") : null);
  if (endWrite) p.push(`<text class="lbl bw" x="${endX + 20}" y="${cy + 19}">${esc(endWrite)}</text>`);
  return `<svg class="bp" width="${Math.ceil(width)}" height="${height}" viewBox="0 0 ${Math.ceil(width)} ${height}" role="group" aria-label="${esc(`flow ${f.name}`)}">
    <defs><marker id="ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#14215a"/></marker><marker id="ah-a" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L8 4L0 8" fill="none" stroke="#5b6478" stroke-width="1.4"/></marker></defs>${p.join("")}</svg>`;
}

const CHEVRON = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';

function renderAblauf() {
  const M = S.M;
  fitLanes(M.flows.filter((f) => !f.unreached), $("view-ablauf").clientWidth || 1000);
  const selKey = S.sel?.step || null;
  const lanes = M.flows.map((f) => {
    const folded = S.folded.has(f.name);
    const all = [...f.issues, ...f.steps.flatMap((s) => s.issues)];
    return `<section class="lane${S.sel?.flow === f.name && !S.sel.step ? " sel-flow" : ""}" data-flow="${esc(f.name)}" data-folded="${folded}">
      <div class="lane-head"><button type="button" class="lane-fold" data-fold="${esc(f.name)}" aria-expanded="${!folded}">${CHEVRON}${esc(f.name)}</button>
        <button type="button" class="lane-count" data-flow-sel="${esc(f.name)}">${plural(f.steps.length, "step", "steps")}${f.roles.length ? ` · ${esc(f.roles.join(" · "))}` : ""}</button>${issueTag(dedupe(all))}</div>
      <div class="lane-body">${folded ? "" : laneSvg(f, M, selKey)}</div></section>`;
  });
  $("view-ablauf").innerHTML = lanes.join("") + `<ul class="legend" aria-label="Legend">
    <li><svg width="18" height="20" aria-hidden="true"><path d="M2 5v10a7 2.5 0 0 0 14 0V5" fill="#fff" stroke="#14215a" stroke-width="1.5"/><ellipse cx="9" cy="5" rx="7" ry="2.5" fill="#fff" stroke="#14215a" stroke-width="1.5"/></svg>${esc(boardName())}: read and written as dotted lines show</li>
    ${S.d.board?.transitions?.length ? "<li>board: … what a task's end writes to the board</li>" : ""}
    ${S.M.flows.some((f) => f.passes) ? '<li><svg width="18" height="16" aria-hidden="true"><path d="M2 4h14M2 8h14M2 12h14" stroke="#14215a" stroke-width="1.6"/></svg>framed flow: runs once per task of a unit, one after the other</li>' : ""}
    <li><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="#fff" stroke="#14215a" stroke-width="1.5"/></svg>start</li>
    <li><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="#fff" stroke="#14215a" stroke-width="3.5"/></svg>end</li>
    <li><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="#fff" stroke="#1d8049" stroke-width="3.5"/></svg>landed</li>
    <li><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="#fff" stroke="#a86a00" stroke-width="3.5"/></svg>parked</li>
    <li><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="#fff" stroke="#c42f27" stroke-width="3.5"/></svg>failed</li>
    <li><svg width="16" height="16" aria-hidden="true"><polygon points="2,8 8,2 14,8 8,14" fill="#fff" stroke="#14215a" stroke-width="1.3"/></svg>runs only when</li>
    ${S.M.flows.some((f) => f.steps.some((st) => st.s.type === "switch")) ? '<li><svg width="18" height="18" aria-hidden="true"><polygon points="1,9 9,1 17,9 9,17" fill="#fff" stroke="#14215a" stroke-width="1.5"/><path d="M6 6l6 6M12 6l-6 6" stroke="#14215a" stroke-width="1.6"/></svg>switch: one flow per value of an output, meeting at the next step</li>' : ""}
    <li><svg width="26" height="10" aria-hidden="true"><path d="M1 5H25" stroke="#14215a" stroke-width="1.3" stroke-dasharray="5 3"/></svg>back on failure or findings</li>
    <li><svg width="22" height="16" aria-hidden="true"><rect x="2" y="2" width="18" height="12" rx="3" fill="#fff" stroke="#14215a" stroke-width="3"/></svg>calls a flow</li>
    <li><svg width="22" height="16" aria-hidden="true"><path d="M7 4v8M11 4v8M15 4v8" stroke="#14215a" stroke-width="1.6"/></svg>pool: one lane per unit</li>
    <li>Letters name the rules; a step's panel spells them out.</li></ul>`;
}

function dedupe(issues) { return [...new Set(issues)]; }

// ------------------------------------------------------------------ Fahrplan: outputs between steps

function renderFahrplan() {
  const M = S.M;
  if (!M.outputs.length && !M.boardNames.length) { $("view-fahrplan").innerHTML = '<p class="empty">This workflow declares no outputs and reads nothing from the board.</p>'; return; }
  const bcols = M.boardNames, bwrite = [...M.steps.values()].some((st) => st.boardWrites.length);
  const nb = bcols.length + (bwrite ? 1 : 0);
  const colSel = S.sel?.output || null;
  const key = `<ul class="key" aria-label="Legend"><li><span class="mk w"></span>writes</li><li><span class="mk r"></span>reads in a prompt, command or board text</li><li><span class="mk c"></span>reads in a condition</li><li><span class="mk w un"></span>nobody reads it</li>${nb ? `<li><span class="swatch-b"></span>${esc(`from and to ${boardName()}`)}</li>` : ""}</ul>`;
  const head = `<tr><th class="stepcol" scope="col">${key}<span class="stephead">Step</span></th>${bcols.map((n) => `<th class="col bcol" scope="col"><span title="${esc(`${n}, from ${boardName()}`)}">${esc(n)}</span></th>`).join("")}${bwrite ? `<th class="col bcol bend" scope="col"><span title="${esc(`writes to ${boardName()}`)}">→ board</span></th>` : ""}${M.outputs.map((o) => `<th class="col${o.unread ? " unread" : ""}${o.key === colSel ? " colsel" : ""}" scope="col"><button type="button" data-output="${esc(o.key)}" title="${esc(o.key)}${o.unread ? ": nobody reads it" : ""}">${esc(o.key)}</button></th>`).join("")}</tr>`;
  const body = M.flows.map((f) => {
    const band = `<tr class="band"><td colspan="${M.outputs.length + nb + 1}"><b>${esc(f.name)}</b><span>${esc(f.description || f.roles.join(" · "))}</span></td></tr>`;
    const rows = f.steps.map((st) => {
      const bcells = bcols.map((n) => {
        const where = st.boardReads.get(n) || [];
        const cond = where.filter((w) => w === "its when" || w === "an edge condition" || w === "the pool's items"), plain = where.filter((w) => !cond.includes(w));
        return `<td class="cell bcol">${plain.length ? `<span class="mk r" title="${esc(`${st.id} reads ${n} in ${plain.join(", ")}`)}"></span>` : ""}${cond.length ? `<span class="mk c" title="${esc(`${st.id} reads ${n} in ${cond.join(", ")}`)}"></span>` : ""}</td>`;
      }).join("") + (bwrite ? `<td class="cell bcol bend">${st.boardWrites.length ? `<span class="mk w" title="${esc(`${st.id} ${st.boardWrites.join(", ")}`)}"></span>` : ""}</td>` : "");
      const cells = M.outputs.map((o) => {
        const marks = [];
        if (st.writes.includes(o)) marks.push(`<span class="mk w${o.unread ? " un" : ""}" title="${esc(`${st.id} writes ${o.key}${o.unread ? "; nobody reads it" : ""}`)}"></span>`);
        const rds = st.reads.filter((x) => x.o === o);
        if (rds.some((x) => !COND_KINDS.has(x.rd.kind))) marks.push(`<span class="mk r" title="${esc(`${st.id} reads ${o.key} in ${rds.filter((x) => !COND_KINDS.has(x.rd.kind)).map((x) => READER_KIND[x.rd.kind] || x.rd.kind).join(", ")}`)}"></span>`);
        if (rds.some((x) => COND_KINDS.has(x.rd.kind))) marks.push(`<span class="mk c" title="${esc(`${st.id} reads ${o.key} in ${rds.filter((x) => COND_KINDS.has(x.rd.kind)).map((x) => READER_KIND[x.rd.kind] || x.rd.kind).join(", ")}`)}"></span>`);
        return `<td class="cell${o.key === colSel ? " colsel" : ""}">${marks.join("")}</td>`;
      }).join("");
      const sups = st.rules.map((r) => r.letter).join(" ");
      return `<tr class="row${S.sel?.step === st.key ? " sel" : ""}" data-key="${esc(st.key)}"><td class="stepcol"><button type="button" data-key="${esc(st.key)}"><b>${esc(st.id)}</b>${sups ? `<sup class="fn">${esc(sups)}</sup>` : ""}<small>${esc(kindLine(st))}</small>${issueTag(st.issues)}</button></td>${bcells}${cells}</tr>`;
    }).join("");
    return band + rows;
  }).join("");
  $("view-fahrplan").innerHTML = `<table class="grid"><thead>${head}</thead><tbody>${body}</tbody></table>
    <p class="legend">A module's prompt counts for every step that uses the module.</p>`;
}

// ------------------------------------------------------------------ Kursbuch: the workflow as a book

function renderKursbuch() {
  const M = S.M, d = S.d;
  fitLanes(M.flows, Math.min(1100, ($("view-kursbuch").clientWidth || 1000) - (innerWidth > 900 ? 310 : 32)));
  const errs = (list) => {
    const e = list.filter((i) => i.severity === "error").length, w = list.length - e;
    return `${e ? ` · <span class="e">${e}</span>` : ""}${w ? ` · <span class="w">${w}</span>` : ""}`;
  };
  const rail = `<nav class="rail" aria-label="Contents"><h4>Flows, in run order</h4>${M.flows.map((f) => `<button type="button" data-goto="kb-${esc(f.name)}"${S.sel?.flow === f.name ? ' class="on" aria-current="true"' : ""}><span>${esc(f.name)}</span><small>${f.steps.length}${errs(dedupe([...f.issues, ...f.steps.flatMap((s) => s.issues)]))}</small></button>`).join("")}
    <h4>Reference</h4><button type="button" data-goto="kb-board"><span>Board</span><small>${esc(d.board?.provider || "—")}</small></button><button type="button" data-goto="kb-outputs"><span>Outputs</span><small>${M.outputs.length}${M.outputs.some((o) => o.unread) ? ` · ${M.outputs.filter((o) => o.unread).length} unread` : ""}</small></button>
    <button type="button" data-goto="kb-routing"><span>Routing</span><small>${d.policy ? "policy" : "no policy"}</small></button>
    <button type="button" data-goto="kb-findings"><span>Findings</span><small>${d.issues.length}${errs(d.issues)}</small></button></nav>`;
  const main = M.flows.filter((f) => !f.unreached && (f.name === M.wf.entry || f.name === M.wf.land || f.poolRun));
  const rest = M.flows.filter((f) => !main.includes(f));
  const runline = main.map((f) => `<span>${esc(f.name)}</span>`).join("<i></i>") + (rest.length ? `<em>and ${esc(rest.map((f) => f.name).join(", "))}, on call or for an arm</em>` : "");
  const chapters = M.flows.map((f) => {
    const rows = f.steps.map((st, i) => {
      const ds = describe(st);
      const w = worst(st.issues);
      const writes = st.writes.map((o) => `<span>${esc(o.key)}</span>`).join("") || "–";
      return `<tr class="${S.sel?.step === st.key ? "sel " : ""}${w === "error" ? "err" : ""}"><td class="n">${i + 1}</td><td class="s"><button type="button" data-key="${esc(st.key)}">${esc(st.id)}</button>${st.rules.length ? `<sup class="fn">${esc(st.rules.map((r) => r.letter).join(" "))}</sup>` : ""}</td>
        <td class="d">${ds.text ? esc(ds.text) : '<span class="dim">No description.</span>'}${st.issues.map((is) => `<span class="iss ${is.severity}">${esc(is.message)}</span>`).join("")}</td>
        <td>${esc(st.s.module ? `${st.s.type} · ${st.s.module}` : kindLine(st))}</td><td class="hide-s acc">${esc(st.s.access || "")}${st.s.lock ? `<br><span class="dim">lock ${esc(st.s.lock)}</span>` : ""}</td><td class="m hide-s">${writes}</td></tr>`;
    }).join("");
    const notes = f.steps.flatMap((st) => st.rules.map((r) => `<p><sup>${esc(r.letter)}</sup><b>${esc(st.id)}</b>: ${ruleText(r)}</p>`)).join("")
      + f.steps.filter((st) => st.s.type === "pool" && st.s.run).map((st) => `<p><b>${esc(st.id)}</b>: ${esc(poolHow(st).join(" "))}</p>`).join("");
    return `<section class="chapter" id="kb-${esc(f.name)}"><h2>${esc(f.name)}<small>${esc([plural(f.steps.length, "step", "steps"), ...f.roles].join(" · "))}</small></h2>
      ${f.description ? `<p class="fd">${esc(f.description)}</p>` : ""}
      ${f.issues.length ? `<ul class="issues">${f.issues.map(issueLi).join("")}</ul>` : ""}
      <div class="bpwrap">${laneSvg(f, M, S.sel?.step || null)}</div>
      <table class="tt"><thead><tr><th>#</th><th>Step</th><th>What it does</th><th>Runs</th><th class="hide-s">Access</th><th class="hide-s">Writes</th></tr></thead><tbody>${rows}</tbody></table>
      ${notes ? `<div class="foot">${notes}</div>` : ""}</section>`;
  }).join("");
  const outRows = M.outputs.map((o) => `<tr><td class="m"><button type="button" data-output="${esc(o.key)}">${esc(o.key)}</button></td><td>${esc(o.writers.map((w) => w.key).join(", ") || o.modules.join(", ") || "–")}</td>
    <td>${o.readersAt.length ? esc([...new Set(o.readersAt.map((x) => x.st.key))].join(", ")) : o.unread ? '<span class="iss warning">nobody reads it</span>' : `<span class="dim">${esc(o.exempt || "–")}</span>`}</td></tr>`).join("");
  const routing = Object.entries(d.routes || {}).map(([m, r]) => `<h3>${esc(m)} <span class="dim">${esc(r.requires || r.kind)}</span></h3>${routeTable(r)}`).join("");
  $("view-kursbuch").innerHTML = `<div class="kb">${rail}<article class="sheet">
    <header><h1>${esc(M.wf.name)}</h1>${M.wf.description ? `<p class="intro">${esc(M.wf.description)}</p>` : ""}<div class="runline">${runline}</div></header>
    ${M.general.length ? `<ul class="issues">${M.general.map(issueLi).join("")}</ul>` : ""}
    ${chapters}
    <section class="chapter" id="kb-board"><h2>Board<small>what the workflow takes from the task board and writes to it</small></h2>${boardHtml(true)}</section>
    <section class="chapter" id="kb-outputs"><h2>Outputs<small>${plural(M.outputs.length, "output", "outputs")}, in the order they are first written</small></h2>
      <table class="tt"><thead><tr><th>Output</th><th>Written by</th><th>Read by</th></tr></thead><tbody>${outRows}</tbody></table></section>
    <section class="chapter" id="kb-routing"><h2>Routing<small>${d.policy ? esc(`from ${d.policy}, without a quota probe`) : "no policy"}</small></h2>${d.policy_error ? `<p class="missing">${esc(d.policy_error)}</p>` : ""}${routing || '<p class="dim">No agent step is routed.</p>'}${experimentsHtml()}</section>
    <section class="chapter" id="kb-findings"><h2>Findings<small>what dop validate says</small></h2>${d.issues.length ? `<ul class="issues">${d.issues.map(issueLi).join("")}</ul>` : "<p>dop validate finds nothing to report.</p>"}</section>
  </article></div>`;
}

// ------------------------------------------------------------------ the panel

function issueLi(is) {
  const at = is.flow && is.step ? `${is.flow}/${is.step}` : is.module ? `module ${is.module}` : is.flow ? `flow ${is.flow}` : "";
  return `<li class="${is.severity}"><b>${is.severity === "error" ? "Error" : "Warning"}</b>${esc(is.message)}${at ? `<span class="at">at ${esc(at)}</span>` : ""}</li>`;
}

function routeTable(r) {
  const rows = r.tiers.map((t) => {
    const tier = t.tier ?? "no tier";
    if (t.error) return `<tr><td class="tier">${esc(tier)}</td><td colspan="2" class="err">${esc(t.error)}</td></tr>`;
    const accts = t.accounts.map((a, i) => `<tr><td class="tier">${i === 0 ? esc(tier) : ""}</td><td>${esc(a.account)}${a.opt_in ? ' <span class="opt">opt-in</span>' : ""}${a.automatic ? "" : ' <span class="opt">not automatic</span>'}</td><td>${esc([a.harness, a.model, a.effort].filter(Boolean).join(" · "))}</td></tr>`).join("");
    const exps = t.experiments.length ? `<tr><td></td><td colspan="2" class="dim">experiment ${esc(t.experiments.join(", "))}</td></tr>` : "";
    return `${accts || `<tr><td class="tier">${esc(tier)}</td><td colspan="2" class="dim">no account</td></tr>`}<tr><td></td><td colspan="2" class="dim">route ${esc(t.route || "–")}${t.prefer ? ` · prefers ${esc(t.prefer)}` : ""}</td></tr>${exps}`;
  }).join("");
  return `<table class="route"><thead><tr><th>Tier</th><th>Account, in order</th><th>Harness · model · effort</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function experimentsHtml(names) {
  const xs = Object.values(S.d.experiments || {}).filter((x) => !names || names.includes(x.name));
  return xs.map((x) => `<p class="arms"><b>${esc(x.name)}</b>${x.enabled ? "" : " (off)"} on ${esc(x.applies_to)}${x.hypothesis ? `: ${esc(x.hypothesis)}` : ""}<br>${Object.entries(x.arms).map(([arm, a]) => `arm <b>${esc(arm)}</b> ${esc([a.account, a.model, a.flow ? `flow ${a.flow}` : "", a.weight != null ? `weight ${a.weight}` : ""].filter(Boolean).join(" · "))}`).join("<br>")}</p>`).join("");
}

function promptHtml(label, path, present, text, names) {
  if (!path) return "";
  if (!present) return `<p class="missing">${esc(label)} <code>${esc(path)}</code> is missing.</p>`;
  const lines = text ? text.split("\n").length : 0;
  const body = esc(text || "").replace(/\{\{([^{}]*)\}\}/g, (m) => `<mark>${m}</mark>`);
  return `<details class="prompt"><summary><b>${esc(label)}</b><code>${esc(path)}</code><small>${plural(lines, "line", "lines")}${names?.length ? ` · reads ${esc(names.join(", "))}` : ""}</small></summary><pre>${body}</pre></details>`;
}

function cmdHtml(text) {
  return `<div class="cmd"><code>${esc(text)}</code><button type="button" data-copy="${esc(text)}">Copy</button></div>`;
}

const VIEW_NAME = { ablauf: "Ablauf", fahrplan: "Fahrplan", kursbuch: "Kursbuch" };
function panelTop() {
  return `<div class="ptop"><button type="button" class="back" data-back>Back to the ${esc(VIEW_NAME[S.view])}</button><button type="button" class="close" data-clear>Overview</button></div>`;
}

// ------------------------------------------------------------------ the board

const EVENT_WHEN = {
  start: "a task's run starts; in a wave, its pass",
  success: "its run ends ok without landing; in a wave, its pass",
  landed: "its change landed; in a wave, once the wave lands on its base",
  failure: "its run fails",
  exhausted: "a bounded loop runs out of rounds",
  parked: "a step parks the task",
};
const listing = (xs, word = "and") => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${word} ${xs[xs.length - 1]}`);

function unitsText(b) {
  if (!b || b.units_by === "task") return "Each task is a unit of its own.";
  if (b.units_by === "parent") return "Tasks with the same parent task form one unit; a task without a parent is a unit of its own.";
  return `Tasks that share a label starting with “${b.units_label_prefix}” form one unit; a task without such a label is a unit of its own.`;
}

function intakeText(b) {
  const parts = [`whose status is ${listing(b.intake_status, "or")}`];
  if (b.intake_labels.length) parts.push(`that carry ${listing(b.intake_labels)}`);
  if (b.intake_exclude_labels.length) parts.push(`that carry none of ${listing(b.intake_exclude_labels, "or")}`);
  return `A wave takes the tasks ${listing(parts)}.`;
}

// how a pool turns tasks into lanes and runs its flow in them
function poolHow(st) {
  const s = st.s, b = S.d.board, byTask = (b?.units_by || "task") === "task", land = S.M.wf.land;
  const lines = [
    s.items === "wave.units"
      ? `It runs the units of the wave: the tasks the intake admitted when the wave started${s.intake === "live" ? ", and those it admits while the pool runs" : ""}.`
      : `It runs the tasks ${s.items} lists, each checked with the intake again.`,
    unitsText(b),
    `Each unit gets a lane of its own, ${s.concurrency ?? 1} at once, ${s.order === "board" ? "in board order" : "the unit heading the longest dependency chain first"}.`,
    byTask ? `In the lane, the flow ${s.run} runs once, for the unit's task.` : `In the lane, the flow ${s.run} runs once per task of the unit: one task after the other, in dependency order.`,
  ];
  if (land) lines.push(byTask ? `Then the flow ${land} lands the lane on the wave lane.` : s.land_per === "task" ? `Each task lands on the wave lane, through the flow ${land}, before the next task starts.` : `The unit lands on the wave lane once, through the flow ${land}, after its last task.`);
  if (!byTask) lines.push(`A task that fails or parks stops its unit: the later tasks do not start, ${s.land_per === "task" ? "the tasks that landed stay landed" : "nothing lands"}, and the lane stays for the next wave.`);
  return lines;
}

function boardHtml(full) {
  const b = S.d.board;
  if (!b) return '<p class="dim">The workflow\'s tasks, intake or units block does not load.</p>';
  const opts = Object.entries(b.options || {});
  const head = `<div class="how"><p>Tasks come from the task provider <b>${esc(b.provider)}</b>${b.installed ? "" : ", which is not installed here"}${opts.length ? `, with ${esc(opts.map(([k, v]) => `${k} ${typeof v === "string" ? v : JSON.stringify(v)}`).join(", "))}` : ""}.</p>
    <p>${esc(intakeText(b))}</p><p>${esc(unitsText(b))}</p>
    <p>${esc(b.conflict_rule === "none" ? "A task starts whatever paths running tasks touch." : "A task waits while its paths overlap a running task's.")}${b.blocked_label ? ` ${esc(`A task labelled ${b.blocked_label} reads as blocked.`)}` : ""}</p></div>`;
  const rows = b.transitions.map((t) => {
    const labels = [...t.add_labels.map((l) => `+${l}`), ...t.remove_labels.map((l) => `−${l}`)];
    const comment = t.comment ? (full ? `<code class="tpl">${esc(t.comment)}</code>` : "posts a comment") : "";
    return `<tr><td class="ev">${esc(t.event)}<small>${esc(EVENT_WHEN[t.event] || "")}</small></td><td>${esc(t.to)}</td><td>${labels.map((l) => `<code>${esc(l)}</code>`).join(" ")}${comment ? `${labels.length ? "<br>" : ""}${full ? comment : `<small>${comment}</small>`}` : ""}</td></tr>`;
  }).join("");
  const silent = Object.keys(EVENT_WHEN).filter((e) => !b.transitions.some((t) => t.event === e));
  return `${head}<h3>What it writes to the board</h3><table class="route writes"><thead><tr><th>When</th><th>Status</th><th>Labels, comment</th></tr></thead><tbody>${rows}</tbody></table>
    ${silent.length ? `<p class="dim">${esc(`On ${listing(silent, "or")}, it writes nothing.`)}</p>` : ""}
    ${b.comment_steps.length ? `<p class="dim">${esc(`The attempts of ${listing(b.comment_steps)} post a board comment.`)}</p>` : ""}`;
}

function stepPanel(st) {
  const M = S.M, d = S.d;
  const f = M.flowBy.get(st.flow);
  const s = st.s, mod = st.mod;
  const ds = describe(st);
  const facts = [s.type, s.module && s.module !== st.id ? `module ${s.module}` : null, s.access, s.lock ? `lock ${s.lock}` : null,
    mod && mod.type === "agent" ? `session ${mod.session}` : null, mod?.requires ? `requires ${mod.requires}` : null,
    mod?.interactive ? "interactive" : null,
    mod?.retry_on_exit ? `reruns on exit ${mod.retry_on_exit.codes.join(", ")} (${mod.retry_on_exit.max}×, ${mod.retry_on_exit.wait_seconds} s apart)` : null,
    mod?.park_on_exit ? `parks the run on exit ${mod.park_on_exit}` : null, s.items ? `items ${s.items}` : null, s.concurrency != null ? `${s.concurrency} at once` : null,
    s.land_per ? `lands per ${s.land_per}` : null, s.order ? `order ${s.order}` : null, s.intake ? `intake ${s.intake}` : null,
    s.from_output ? `from ${s.from_output}` : null, s.into ? `into ${s.into}` : null, s.labels?.length ? `labels ${s.labels.join(", ")}` : null,
    s.by ? `by ${s.by}` : null, s.default ? `default ${s.default}` : null].filter(Boolean);
  const reads = new Map();
  for (const x of st.reads) { const e = reads.get(x.o.key) || { o: x.o, kinds: new Set() }; e.kinds.add(READER_KIND[x.rd.kind] || x.rd.kind); reads.set(x.o.key, e); }
  const readsHtml = [...reads.values()].map((e) => `<li><button type="button" class="key" data-output="${esc(e.o.key)}">${esc(e.o.key)}</button><small>${esc([...new Set(e.o.writers.map((w) => w.id))].join(", ") || "context")} · ${esc([...e.kinds].join(", "))}</small></li>`).join("");
  const writesHtml = st.writes.map((o) => {
    const by = [...new Set(o.readersAt.map((x) => x.st.id))];
    const note = by.length ? `read by ${by.join(", ")}` : o.unread ? "nobody reads it" : o.exempt || "";
    return `<li><button type="button" class="key" data-output="${esc(o.key)}">${esc(o.key)}</button><small class="${o.unread ? "un" : ""}">${esc(note)}</small></li>`;
  }).join("");
  const ends = endsOf(st);
  let routing = "";
  if (mod?.type === "agent") {
    const r = d.routes?.[mod.name];
    routing = `<h3>Routing${mod.requires ? ` · ${esc(mod.requires)}` : ""}</h3>${r ? routeTable(r) + experimentsHtml(r.tiers.flatMap((t) => t.experiments)) : d.policy_error ? `<p class="missing">${esc(d.policy_error)}</p>` : '<p class="dim">No policy was read: start dop yard with --policy to see the routing.</p>'}`;
  }
  let told = "";
  if (mod?.type === "agent") {
    told = `<h3>What it is told</h3>${promptHtml("Prompt", mod.prompt, mod.prompt_file, mod.prompt_text, mod.placeholders)}${promptHtml("Resume prompt", mod.resume_prompt, mod.resume_prompt_file, mod.resume_prompt_text, null)}${mod.prompt_source === "lane" ? '<p class="dim">Read from the lane worktree first, so a task may change it.</p>' : ""}`;
  } else if (mod?.cmd) {
    told = `<h3>What it runs</h3><div class="cmd"><code>${esc(mod.cmd)}</code></div>`;
  }
  const flowCrumb = `<button type="button" data-flow-sel="${esc(st.flow)}">${esc(st.flow)}</button>`;
  return `${panelTop()}<h2>${esc(st.id)}</h2><p class="meta">${flowCrumb} · step ${st.i + 1} of ${f.steps.length}</p><ul class="facts">${facts.map((x, i) => `<li${i === 0 ? ' class="strong"' : ""}>${esc(x)}</li>`).join("")}</ul>
    ${ds.text ? `<p class="desc">${esc(ds.text)}</p>${ds.from ? `<p class="desc-src">The description of ${esc(ds.from)}.</p>` : ""}` : '<p class="desc-src">No description on the step or its module.</p>'}
    ${st.issues.length ? `<h3>What dop validate says</h3><ul class="issues">${st.issues.map(issueLi).join("")}</ul>` : ""}
    ${s.type === "pool" && s.run ? `<h3>How it runs its tasks</h3><div class="how">${poolHow(st).map((x) => `<p>${esc(x)}</p>`).join("")}</div>` : ""}
    ${st.ways.length ? `<h3>Ways</h3><ul class="flows-list">${st.ways.map((w) => `<li><button type="button" data-flow-sel="${esc(w.flow)}">${esc(w.flow)}</button> <small>${esc(w.values.join(" · "))}</small></li>`).join("")}</ul>` : ""}
    ${st.rules.length || ends.length ? `<h3>Rules</h3><ul class="rules">${st.rules.map((r) => `<li><sup>${esc(r.letter)}</sup><span>${ruleText(r)}</span></li>`).join("")}${ends.map((e) => `<li><sup></sup><span>${esc(e)}</span></li>`).join("")}</ul>` : ""}
    ${st.reads.length || st.boardReads.size ? `<h3>Reads</h3><ul class="io">${[...st.boardReads].map(([n, where]) => `<li><span class="key">${esc(n)}</span><small>${esc(`from ${boardName()} · ${where.join(", ")}`)}</small></li>`).join("")}${readsHtml}</ul>` : ""}
    ${st.writes.length || st.boardWrites.length ? `<h3>Writes</h3><ul class="io">${st.boardWrites.map((w) => `<li><span>${esc(boardName())}</span><small>${esc(w)}</small></li>`).join("")}${writesHtml}</ul>` : ""}
    ${told}${routing}`;
}

function flowPanel(f) {
  const all = dedupe([...f.issues, ...f.steps.flatMap((s) => s.issues)]);
  return `${panelTop()}<h2>${esc(f.name)}</h2><p class="meta">a flow of ${esc(S.M.wf.name)}</p>
    <ul class="facts"><li>${esc(plural(f.steps.length, "step", "steps"))}</li></ul>${f.roles.map((x) => `<p class="role">${esc(x[0].toUpperCase() + x.slice(1))}.</p>`).join("")}
    ${f.description ? `<p class="desc">${esc(f.description)}</p>` : '<p class="desc-src">No description.</p>'}
    ${all.length ? `<h3>What dop validate says</h3><ul class="issues">${all.map(issueLi).join("")}</ul>` : ""}
    <h3>Steps</h3><ul class="flows-list">${f.steps.map((st) => { const ds = describe(st); return `<li><button type="button" data-key="${esc(st.key)}">${esc(st.id)}</button> <small>${esc(kindLine(st))}</small>${ds.text ? `<p>${esc(ds.text)}</p>` : ""}</li>`; }).join("")}</ul>`;
}

function outputPanel(o) {
  const decl = S.d.modules;
  const enums = o.modules.flatMap((m) => (decl[m]?.outputs || []).filter((x) => x.key === o.key));
  const facts = [o.optional || enums.some((x) => x.optional) ? "optional" : null, enums.find((x) => x.enum)?.enum ? `one of ${enums.find((x) => x.enum).enum.join(", ")}` : null, enums.some((x) => x.record) ? "recorded" : null].filter(Boolean);
  return `${panelTop()}<h2 class="mono">${esc(o.key)}</h2><p class="meta">an output</p>
    ${facts.length ? `<ul class="facts">${facts.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    <h3>Written by</h3><ul class="io">${o.writers.map((w) => `<li><button type="button" class="key" data-key="${esc(w.key)}">${esc(w.key)}</button><small>${esc(kindLine(w))}</small></li>`).join("") || `<li><small>${esc(o.modules.join(", ") || "no step")}</small></li>`}</ul>
    <h3>Read by</h3>${o.readers.length ? `<ul class="io">${o.readers.map((rd) => `<li><span>${esc(rd.where)}</span><small>${esc(READER_KIND[rd.kind] || rd.kind)}</small></li>`).join("")}</ul>` : o.unread ? '<p class="unread">Nobody reads it: no prompt, command, board text, when or edge condition. dop validate warns about it.</p>' : `<p class="dim">${esc(o.exempt ? `No reader is needed: ${o.exempt}.` : "No reader.")}</p>`}`;
}

function overviewPanel() {
  const M = S.M, d = S.d;
  const cmds = d.run_id ? "" : `<h3>Check it yourself</h3>${cmdHtml(`dop validate ${d.path}`)}${cmdHtml(`dop plan ${d.path}${d.policy ? ` --policy ${d.policy}` : ""}`)}`;
  return `<div class="ptop"></div><h2>${esc(M.wf.name)}</h2><p class="meta">the workflow, ${esc(d.run_id ? `as run ${d.run_id} journaled it` : "from its file")}</p>
    ${M.wf.description ? `<p class="desc">${esc(M.wf.description)}</p>` : '<p class="desc-src">The workflow has no description.</p>'}
    <ul class="facts"><li class="strong">entry ${esc(M.wf.entry)}</li>${M.wf.land ? `<li>lands with ${esc(M.wf.land)}</li>` : ""}<li>${plural(Object.keys(d.modules).length, "module", "modules")}</li><li>${plural(M.outputs.length, "output", "outputs")}</li></ul>
    ${M.general.length ? `<h3>What dop validate says</h3><ul class="issues">${M.general.map(issueLi).join("")}</ul>` : ""}
    <h3>Flows, in run order</h3><ul class="flows-list">${M.flows.map((f) => `<li><button type="button" data-flow-sel="${esc(f.name)}">${esc(f.name)}</button> <small>${esc([plural(f.steps.length, "step", "steps"), ...f.roles].join(" · "))}</small>${f.description ? `<p>${esc(f.description)}</p>` : ""}</li>`).join("")}</ul>
    <h3>Board</h3>${boardHtml(false)}
    ${Object.keys(d.experiments || {}).length ? `<h3>Experiments</h3>${experimentsHtml()}` : ""}
    ${cmds}<p class="desc-src" style="margin-top:16px">Pick a step, a flow or an output to read it here.</p>`;
}

function renderPanel() {
  const M = S.M, sel = S.sel;
  let html;
  if (sel?.step && M.steps.has(sel.step)) html = stepPanel(M.steps.get(sel.step));
  else if (sel?.output && M.outBy.has(sel.output)) html = outputPanel(M.outBy.get(sel.output));
  else if (sel?.flow && M.flowBy.has(sel.flow)) html = flowPanel(M.flowBy.get(sel.flow));
  else html = overviewPanel();
  $("panel").innerHTML = html;
  renderSide();
}

// the detail panel folds to a strip at the right edge; the strip names the selection and opens it again
const SHUT_KEY = "dop-yard.workflow.panel-shut";
function renderSide() {
  const shut = S.shut && !narrow(), name = S.sel?.step || S.sel?.output || S.sel?.flow;
  $("desk").classList.toggle("shut", shut);
  const t = $("side-toggle");
  t.setAttribute("aria-expanded", String(!shut));
  t.title = shut ? "Show the detail panel" : "Hide the detail panel";
  $("side-label").textContent = shut ? (name ? `Detail · ${name}` : "Detail") : "Hide";
}
function toggleSide() {
  S.shut = !S.shut;
  try { localStorage.setItem(SHUT_KEY, S.shut ? "1" : ""); } catch { /* storage off: the fold lasts for this page */ }
  renderSide();
  if (!S.shut) $("side-toggle").focus();
}

// ------------------------------------------------------------------ frame, state and events

function renderBar() {
  const d = S.d, M = S.M;
  $("bar-workflow").textContent = M.wf.name;
  $("lead").textContent = M.wf.description || "";
  $("lead").title = M.wf.description || "";
  document.title = `${M.wf.name} · workflow · dop yard`;
  $("bar-source").innerHTML = d.run_id
    ? `journaled by run <a href="/?run=${encodeURIComponent(d.run_id)}">${esc(d.run_id)}</a>`
    : `<code>${esc(d.path)}</code>`;
  const e = d.issues.filter((i) => i.severity === "error").length, w = d.issues.length - e;
  const stat = (label, value, cls) => `<div${cls ? ` class="${cls}"` : ""}><dt>${label}</dt><dd>${value}</dd></div>`;
  $("bar-stats").innerHTML = [
    stat("Flows", M.flows.length), stat("Steps", M.steps.size),
    stat("Errors", e, e ? "fail" : ""), stat("Warnings", w, w ? "warn" : ""),
    stat("Board", esc(d.board?.provider || "—")), stat("Routing", d.policy ? "policy" : "none"),
  ].join("");
  const notes = [];
  if (d.source_changed) notes.push(`<div class="notice wait"><b>The workflow file changed since this run started.</b><span>Flows, steps and rules are the copy run ${esc(d.run_id)} journaled; the prompts are read from <code>${esc(d.source_path)}</code> as it is now, so they may differ from what the run sent.</span></div>`);
  if (!d.valid) notes.push(`<div class="notice fail"><b>dop validate refuses this workflow.</b><span>The page shows what still reads; the errors stand at the steps they concern.</span></div>`);
  if (d.policy_error) notes.push(`<div class="notice fail"><b>The policy does not read.</b><span>${esc(d.policy_error)}</span></div>`);
  $("notices").innerHTML = notes.join("");
}

let chapterWatch = null;
// keeps the rail's mark on the chapter the reader is in
function watchChapters() {
  chapterWatch?.disconnect();
  if (S.view !== "kursbuch" || !("IntersectionObserver" in window)) return;
  const rail = document.querySelector("#view-kursbuch .rail");
  chapterWatch = new IntersectionObserver((entries) => {
    const seen = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (!seen) return;
    for (const b of rail.querySelectorAll("button")) {
      const on = b.dataset.goto === seen.target.id;
      b.classList.toggle("on", on);
      if (on) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
    }
  }, { root: $("view-kursbuch"), rootMargin: "0px 0px -70% 0px" });
  for (const c of document.querySelectorAll("#view-kursbuch .chapter")) chapterWatch.observe(c);
}

function render() {
  for (const v of VIEWS) {
    $(`view-${v}`).hidden = v !== S.view;
    $(`tab-${v}`).setAttribute("aria-selected", String(v === S.view));
    $(`tab-${v}`).tabIndex = v === S.view ? 0 : -1;
  }
  if (S.view === "ablauf") renderAblauf();
  else if (S.view === "fahrplan") renderFahrplan();
  else renderKursbuch();
  renderPanel();
  watchChapters();
}

function writeHash() {
  const h = new URLSearchParams();
  if (S.view !== "ablauf") h.set("view", S.view);
  if (S.sel?.step) h.set("step", S.sel.step);
  else if (S.sel?.output) h.set("output", S.sel.output);
  else if (S.sel?.flow) h.set("flow", S.sel.flow);
  history.replaceState(null, "", h.toString() ? `#${h}` : location.pathname + location.search);
}
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  S.view = VIEWS.includes(h.get("view")) ? h.get("view") : "ablauf";
  S.sel = h.get("step") ? { step: h.get("step"), flow: h.get("step").split("/")[0] } : h.get("output") ? { output: h.get("output") } : h.get("flow") ? { flow: h.get("flow") } : null;
  if (S.sel?.flow) S.folded.delete(S.sel.flow);
}

const narrow = () => matchMedia("(max-width: 900px)").matches;

function select(sel) {
  S.sel = sel;
  if (sel?.flow && S.folded.has(sel.flow)) S.folded.delete(sel.flow);
  writeHash();
  render();
  if (sel && narrow()) $("panel").scrollIntoView({ block: "start" });
  else if (sel?.step) reveal();
}

// brings the selection into view: the step's task, row or table line, else the flow's lane or chapter
function reveal() {
  const sel = S.sel;
  if (!sel) return;
  const el = sel.step ? document.querySelector(`#view-${S.view} [data-key="${CSS.escape(sel.step)}"]`)
    : sel.flow && S.view === "kursbuch" ? document.getElementById(`kb-${sel.flow}`)
    : sel.flow && S.view === "ablauf" ? document.querySelector(`#view-ablauf .lane[data-flow="${CSS.escape(sel.flow)}"]`)
    : sel.output && S.view === "fahrplan" ? document.querySelector(`#view-fahrplan [data-output="${CSS.escape(sel.output)}"]`) : null;
  el?.scrollIntoView({ block: sel.flow && !sel.step ? "start" : "nearest", inline: "nearest" });
}

function onClick(ev) {
  if (ev.target.closest("#side-toggle")) { toggleSide(); return; }
  const t = ev.target.closest("[data-key],[data-output],[data-flow-sel],[data-flow],[data-fold],[data-view],[data-goto],[data-copy],[data-clear],[data-back]");
  if (!t) return;
  if (t.dataset.view) { S.view = t.dataset.view; writeHash(); render(); return; }
  if (t.dataset.fold) { const n = t.dataset.fold; S.folded.has(n) ? S.folded.delete(n) : S.folded.add(n); render(); return; }
  if (t.dataset.clear !== undefined) { select(null); return; }
  if (t.dataset.back !== undefined) { reveal(); return; }
  if (t.dataset.copy) { navigator.clipboard?.writeText(t.dataset.copy).then(() => { t.textContent = "Copied"; setTimeout(() => { t.textContent = "Copy"; }, 1400); }); return; }
  if (t.dataset.goto) { document.getElementById(t.dataset.goto)?.scrollIntoView({ block: "start" }); return; }
  if (t.dataset.key) { select({ step: t.dataset.key, flow: t.dataset.key.split("/")[0] }); return; }
  if (t.dataset.output) { select({ output: t.dataset.output }); return; }
  const flow = t.dataset.flowSel || t.dataset.flow;
  if (flow && S.M.flowBy.has(flow)) { select({ flow }); reveal(); }
}

function onKey(ev) {
  if (ev.key === "Escape" && S.sel) { select(null); return; }
  const tab = ev.target.closest('[role="tab"]');
  if (tab && (ev.key === "ArrowRight" || ev.key === "ArrowLeft")) {
    const i = VIEWS.indexOf(tab.dataset.view) + (ev.key === "ArrowRight" ? 1 : -1);
    S.view = VIEWS[(i + VIEWS.length) % VIEWS.length];
    writeHash(); render(); $(`tab-${S.view}`).focus();
    return;
  }
  if ((ev.key === "Enter" || ev.key === " ") && ev.target.matches('g[role="button"]')) { ev.preventDefault(); onClick(ev); }
}

async function load() {
  const run = new URLSearchParams(location.search).get("run");
  try {
    const res = await fetch(`/api/workflow${run ? `?run=${encodeURIComponent(run)}` : ""}`, { cache: "no-store" });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    S.d = d;
    S.M = build(d);
    try { S.shut = localStorage.getItem(SHUT_KEY) === "1"; } catch { S.shut = false; }
    for (const f of S.M.flows) if (f.unreached || f.roles.every((r) => r.startsWith("called by"))) S.folded.add(f.name);
    readHash();
    renderBar();
    render();
    reveal();
  } catch (err) {
    $("notices").innerHTML = `<div class="notice fail"><b>No workflow to show.</b><span>${esc(err.message)}</span></div>`;
    $("view-ablauf").innerHTML = '<p class="empty">Start dop yard with --workflow &lt;path&gt;, or open a wave in the live view and follow its Workflow link.</p>';
    $("panel").innerHTML = "";
  }
}

document.addEventListener("click", onClick);
document.addEventListener("keydown", onKey);
window.addEventListener("hashchange", () => { if (S.M) { readHash(); render(); reveal(); } });
load();
