"""Execute app.js and workflow.js in Node with hostile inputs to catch missing or weak escaping."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

STATIC = Path(__file__).resolve().parent.parent / "src" / "dop_yard" / "static"
APP_JS = STATIC / "app.js"
WORKFLOW_JS = STATIC / "workflow.js"

HOSTILE_TAG = '<img src=x onerror="alert(1)">'
HOSTILE_ATTR = 'x" onmouseover="alert(1)'
HOSTILE_SQ = "x' onclick='alert(1)"
HOSTILE_AMP = "a&b"
HOSTILE_MARKERS = (
    "<img ",
    "<script",
    'onerror="alert(1)"',
    '" onmouseover="',
    "' onclick='",
    'aria-labelledby="tab-output">',
)

NODE_HARNESS = r"""
const fs = require("node:fs");
const vm = require("node:vm");

const config = JSON.parse(fs.readFileSync(0, "utf8"));
const code = fs.readFileSync(config.scriptPath, "utf8");
const sink = [];

function makeEl(id) {
  let html = "";
  const el = {
    id,
    hidden: false,
    textContent: "",
    className: "",
    href: "",
    clientWidth: 1200,
    clientHeight: 600,
    offsetWidth: 200,
    offsetHeight: 30,
    scrollTop: 0,
    scrollHeight: 400,
    style: { setProperty() {} },
    dataset: {},
    attributes: {},
    parentElement: null,
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    hasAttribute(k) { return k in this.attributes; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild() {},
    focus() {},
    scrollIntoView() {},
    scrollTo() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 600, right: 1200, bottom: 600 }; },
    matches() { return false; },
    contains() { return false; },
    closest() { return null; },
    set innerHTML(v) {
      html = String(v);
      sink.push({ id, html });
    },
    get innerHTML() {
      return html;
    },
  };
  el.parentElement = el;
  return el;
}

const elements = new Map();
const getEl = (id) => {
  if (!elements.has(id)) elements.set(id, makeEl(id));
  return elements.get(id);
};

const doc = {
  title: "",
  activeElement: null,
  documentElement: makeEl("html"),
  getElementById: getEl,
  querySelector: () => makeEl("qs"),
  querySelectorAll: () => [],
  addEventListener() {},
};

const storage = new Map();
const sandbox = {
  console,
  Date,
  Math,
  Number,
  String,
  Boolean,
  Array,
  Object,
  Map,
  Set,
  RegExp,
  JSON,
  Promise,
  Error,
  URLSearchParams,
  encodeURIComponent,
  decodeURIComponent,
  isFinite,
  parseFloat,
  parseInt,
  innerWidth: 1440,
  document: doc,
  location: {
    pathname: config.pathname || "/",
    search: config.search || "",
    hash: config.hash || "",
  },
  history: { replaceState() {} },
  localStorage: {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, String(v)),
  },
  window: {
    addEventListener() {},
    getSelection: () => ({ isCollapsed: true, anchorNode: null }),
  },
  matchMedia: () => ({ matches: false }),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  IntersectionObserver: class { observe() {} disconnect() {} },
  CSS: { escape: (v) => String(v) },
  navigator: { clipboard: { writeText: async () => {} } },
  setTimeout: () => 0,
  clearTimeout() {},
  fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
};
sandbox.window.document = doc;
sandbox.window.location = sandbox.location;

const ctx = vm.createContext(sandbox);
// Prevent automatic polling/load from racing before our synchronous calls.
const patchedCode = code
  .replace(/\bpoll\(\)\.then\(.*\);\s*$/, "")
  .replace(/\bload\(\);\s*$/, "");
vm.runInContext(patchedCode, ctx, { filename: config.scriptPath });

const result = vm.runInContext(config.evalCode, ctx);
process.stdout.write(JSON.stringify({ result, sink }));
"""


def _run_js(
    script_path: Path,
    eval_code: str,
    *,
    hash_str: str = "",
    search: str = "",
) -> tuple[Any, list[dict[str, str]]]:
    node = shutil.which("node")
    if not node:
        pytest.fail("node is required to execute page JavaScript tests")
    payload = json.dumps(
        {
            "scriptPath": str(script_path),
            "evalCode": eval_code,
            "hash": hash_str,
            "search": search,
        }
    )
    proc = subprocess.run(
        [node, "-e", NODE_HARNESS],
        input=payload,
        text=True,
        capture_output=True,
        check=False,
        timeout=10,
    )
    if proc.returncode != 0:
        raise AssertionError(f"node harness failed ({proc.returncode}): {proc.stderr}")
    out = json.loads(proc.stdout)
    return out["result"], out["sink"]


def _assert_no_raw_markup(sink: list[dict[str, str]]) -> None:
    assert sink, "expected the page code to render into innerHTML"
    for entry in sink:
        html = entry["html"]
        for marker in HOSTILE_MARKERS:
            assert marker not in html, f"unescaped {marker!r} in #{entry['id']}: {html[:300]}"


@pytest.mark.parametrize(
    ("raw_tab", "expected"),
    [
        ("input", "input"),
        ("output", "output"),
        ("session", "session"),
        ('output"><img src=x onerror=alert(1)>', None),
        ("<script>alert(1)</script>", None),
        ("unknown", None),
        ("", None),
    ],
)
def test_app_read_hash_accepts_only_known_tabs(raw_tab: str, expected: str | None) -> None:
    from urllib.parse import quote

    hash_str = f"#lane=run1&node=build/review&attempt=1&tab={quote(raw_tab)}"
    tab, _ = _run_js(APP_JS, "S.tab;", hash_str=hash_str)
    assert tab == expected


def test_app_escapes_hostile_url_names_outputs_and_logs() -> None:
    from urllib.parse import quote

    hostile_tab = 'output"><img src=x onerror="alert(1)">'
    wave_data: dict[str, Any] = {
        "now": "2026-12-01T10:05:00Z",
        "live": True,
        "wave": {
            "run_id": f"wave-{HOSTILE_TAG}",
            "workflow": HOSTILE_TAG,
            "status": HOSTILE_ATTR,
            "started_at": "2026-12-01T10:00:00Z",
            "finished_at": None,
            "attempts": [],
            "cost_usd": 1.0,
            "cost_usd_estimated": 0.5,
        },
        "units": [
            {
                "id": f"unit-{HOSTILE_ATTR}",
                "pool": f"wave/lanes-{HOSTILE_TAG}",
                "tasks": [f"T-{HOSTILE_SQ}"],
                "order": 1,
                "run_id": "run-1",
                "status": "running",
            }
        ],
        "runs": [
            {
                "run_id": "run-1",
                "tasks": [f"T-{HOSTILE_SQ}"],
                "status": "running",
                "started_at": "2026-12-01T10:00:00Z",
                "finished_at": None,
                "error": HOSTILE_TAG,
                "waiting": HOSTILE_ATTR,
                "cost_usd": 0.5,
                "experiments": {f"T-{HOSTILE_SQ}": {f"exp-{HOSTILE_ATTR}": f"arm-{HOSTILE_SQ}"}},
                "attempts": [
                    {
                        "run_id": "run-1",
                        "node_id": f"build/step-{HOSTILE_TAG}",
                        "flow": f"build-{HOSTILE_AMP}",
                        "step_id": f"step-{HOSTILE_TAG}",
                        "node_type": "agent",
                        "attempt": 1,
                        "ref": f"ref-{HOSTILE_ATTR}",
                        "runner": HOSTILE_TAG,
                        "status": "running",
                        "started_at": "2026-12-01T10:01:00Z",
                        "ended_at": None,
                        "waiting": HOSTILE_ATTR,
                        "findings": 1,
                        "experiment": f"exp-{HOSTILE_ATTR}",
                        "arm": f"arm-{HOSTILE_SQ}",
                        "edge": {
                            "edge": "on_findings",
                            "target": f"fix-{HOSTILE_TAG}",
                            "count": 1,
                        },
                    }
                ],
            }
        ],
        "workflow": {
            "name": HOSTILE_TAG,
            "entry": "wave",
            "land": "land",
            "flows": {
                f"build-{HOSTILE_AMP}": [
                    {
                        "step_id": f"step-{HOSTILE_TAG}",
                        "type": "agent",
                        "access": HOSTILE_ATTR,
                        "when": HOSTILE_SQ,
                        "lock": HOSTILE_ATTR,
                    }
                ]
            },
        },
        "experiments": {
            f"exp-{HOSTILE_ATTR}": {
                "applies_to": HOSTILE_TAG,
                "enabled": True,
                "hypothesis": HOSTILE_SQ,
                "min_samples_per_arm": 2,
                "arms": {
                    f"arm-{HOSTILE_SQ}": {
                        "account": HOSTILE_TAG,
                        "model": HOSTILE_ATTR,
                        "flow": f"build-{HOSTILE_AMP}",
                    }
                },
            }
        },
        "experiments_error": HOSTILE_TAG,
    }
    detail = {
        "attempt": {
            **wave_data["runs"][0]["attempts"][0],
            "error": HOSTILE_TAG,
            "end_kind": HOSTILE_ATTR,
            "exit_code": 1,
            "cmd": HOSTILE_TAG,
            "outputs": {
                f"out-{HOSTILE_ATTR}": HOSTILE_TAG,
                "review.findings": [
                    {
                        "severity": HOSTILE_ATTR,
                        "file": HOSTILE_TAG,
                        "line": 1,
                        "title": HOSTILE_SQ,
                        "body": f"{HOSTILE_TAG} {HOSTILE_AMP}",
                    }
                ],
            },
            "absent": [HOSTILE_TAG],
        },
        "prompt": f"{HOSTILE_TAG} {HOSTILE_AMP}",
        "log": {
            "harness": HOSTILE_TAG,
            "lines_left_out": 2,
            "lines": [HOSTILE_TAG, HOSTILE_ATTR],
            "steps": [
                {"kind": "session", "title": HOSTILE_TAG},
                {"kind": "result", "title": HOSTILE_ATTR, "text": HOSTILE_SQ, "failed": True},
                {"kind": "text", "title": HOSTILE_TAG, "text": HOSTILE_ATTR},
                {"kind": "tool", "title": HOSTILE_TAG, "text": HOSTILE_ATTR, "output": HOSTILE_SQ, "failed": True},
            ],
        },
    }
    eval_code = f"""
      S.data = {json.dumps(wave_data)};
      S.follow = null;
      render();
      S.follow = "run-1";
      S.sel = selOf(S.data.runs[0].attempts[0]);
      S.detail = {json.dumps(detail)};
      S.detailKey = keyOf(S.sel);
      render();
      S.tab = "input";
      renderDrawer();
      S.tab = "output";
      renderDrawer();
      S.tab = "session";
      renderDrawer();
      S.detail.log.steps = null;
      renderDrawer();
      ({{ tab: S.tab }});
    """
    _, sink = _run_js(
        APP_JS,
        eval_code,
        hash_str=f"#lane=run-1&node=build/step&attempt=1&tab={quote(hostile_tab)}",
    )
    _assert_no_raw_markup(sink)
    all_html = "\n".join(s["html"] for s in sink)
    assert "&lt;img " in all_html
    assert "&quot;" in all_html
    assert "&#39;" in all_html


def test_workflow_escapes_hostile_url_names_and_text() -> None:
    from urllib.parse import quote

    wf_data = {
        "now": "2026-12-01T10:05:00Z",
        "path": f"/tmp/{HOSTILE_TAG}.yaml",
        "sha256": HOSTILE_ATTR,
        "run_id": f"run-{HOSTILE_SQ}",
        "source_path": f"/src/{HOSTILE_TAG}.yaml",
        "source_changed": True,
        "valid": False,
        "workflow": {
            "name": HOSTILE_TAG,
            "entry": "wave",
            "land": "land",
            "description": f"{HOSTILE_TAG} {HOSTILE_AMP}",
            "flow_descriptions": {"wave": HOSTILE_ATTR},
            "flows": {
                "wave": [
                    {
                        "step_id": f"step-{HOSTILE_TAG}",
                        "type": "agent",
                        "module": f"mod-{HOSTILE_ATTR}",
                        "when": HOSTILE_SQ,
                        "on_fail": {"goto": f"step-{HOSTILE_TAG}", "max": 2, "when": HOSTILE_TAG},
                    }
                ],
                "land": [],
            },
        },
        "flow_order": ["wave", "land"],
        "unreached": [],
        "modules": {
            f"mod-{HOSTILE_ATTR}": {
                "description": HOSTILE_TAG,
                "access": HOSTILE_ATTR,
                "requires": [HOSTILE_SQ],
                "command": HOSTILE_TAG,
                "prompt_text": f"{HOSTILE_TAG} {HOSTILE_AMP}",
                "resume_prompt_text": HOSTILE_ATTR,
                "outputs": [{"key": f"out-{HOSTILE_ATTR}", "description": HOSTILE_TAG, "enum": [HOSTILE_SQ]}],
                "used_by": [f"wave/step-{HOSTILE_TAG}"],
            }
        },
        "outputs": [
            {
                "key": f"out-{HOSTILE_ATTR}",
                "modules": [f"mod-{HOSTILE_ATTR}"],
                "steps": [f"wave/step-{HOSTILE_TAG}"],
                "readers": [],
                "unread": True,
                "exempt": HOSTILE_SQ,
            }
        ],
        "issues": [
            {
                "severity": "error",
                "flow": "wave",
                "step": f"step-{HOSTILE_TAG}",
                "module": f"mod-{HOSTILE_ATTR}",
                "message": HOSTILE_TAG,
            }
        ],
        "policy": HOSTILE_ATTR,
        "policy_error": HOSTILE_TAG,
        "routes": {},
        "experiments": {},
        "board": {
            "provider": HOSTILE_TAG,
            "units_by": "task",
            "intake_status": [HOSTILE_SQ],
            "intake_labels": [HOSTILE_ATTR],
            "intake_exclude_labels": [HOSTILE_TAG],
            "comment_steps": [HOSTILE_TAG],
            "transitions": [{"event": "start", "to": HOSTILE_SQ, "add_labels": [HOSTILE_TAG], "remove_labels": []}],
        },
    }
    eval_code = f"""
      S.d = {json.dumps(wf_data)};
      S.M = build(S.d);
      S.view = "ablauf";
      render();
      S.view = "fahrplan";
      render();
      S.view = "kursbuch";
      render();
      S.sel = {{ step: "wave/step-" + {json.dumps(HOSTILE_TAG)}, flow: "wave" }};
      renderPanel();
      ({{ view: S.view }});
    """
    _, sink = _run_js(
        WORKFLOW_JS,
        eval_code,
        hash_str=f"#view={quote(HOSTILE_TAG)}&step={quote(HOSTILE_ATTR)}&output={quote(HOSTILE_SQ)}",
    )
    _assert_no_raw_markup(sink)
    all_html = "\n".join(s["html"] for s in sink)
    assert "&lt;img " in all_html
    assert "&quot;" in all_html
    assert "&#39;" in all_html
