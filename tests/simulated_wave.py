"""A simulated wave of the sample workflow: the demo data of the hosted yard.

`write_wave` writes the journals a wave of `tests/fixtures/sample` would leave, step by step from the
timeline below; no agent ran and no task exists. Print the demo recording from them with

    uv run python tests/simulated_wave.py > hosted/demo/recording.json
"""

from __future__ import annotations

import json
import shutil
import tempfile
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from dop_yard.details import Scrubber
from dop_yard.recording import recording

SAMPLE = Path(__file__).parent / "fixtures" / "sample"
START = datetime(2026, 12, 21, 17, 0, tzinfo=UTC)
WAVE = "20261221-1700-a71a"
AGENTS = {
    "plan": "opus",
    "plan-review": "sonnet",
    "implement": "sonnet",
    "review": "opus",
    "repair": "opus",
    "wave-review": "opus",
    "triage": "opus",
}
TASKS = {
    "ATLAS-11": ("Cache map tiles on disk", "tile_cache.py"),
    "ATLAS-12": ("Load tiles in the order the reader sees them", "tile_queue.py"),
    "ATLAS-13": ("Draw contour lines from the height grid", "contours.py"),
    "ATLAS-14": ("Give every tile a stable address", "tile_links.py"),
    "ATLAS-15": ("Show the scale bar in both units", "scale_bar.py"),
    "ATLAS-16": ("Search places without accents", "place_search.py"),
    "ATLAS-17": ("Name the missing tile in the error", "tile_cache.py"),
}
ASKS = {
    "plan": "Write a plan for the task: the files you change, the tests you add, and what stays as it is.",
    "plan-review": "Review the plan against the task. Report a finding for each gap, or an empty list.",
    "implement": "Implement the plan test-first. Change only the files the task names.",
    "review": "Review the change against the task. Report each defect with its file and line.",
    "repair": "The gate failed after the rebase. Find the cause and repair it without changing the task's scope.",
    "wave-review": "Review what the landed tasks changed together. Look for what no single task could see.",
    "triage": "Decide for each finding whether it is fixed now, becomes a task, or is dropped.",
}
PARK = {"kind": "decision", "reason": "Old tile links would break. Keep them for one release, or drop them now?"}


FINDINGS = [
    ("An empty grid raises", "The first row is read before its length is checked. Return no lines for an empty grid."),
    ("The last column is skipped", "The range ends one short, so the right edge of the map stays without a line."),
]


@dataclass
class Step:
    """One attempt: `<flow>/<step>`, how many minutes it takes, what it costs, and how it ends."""

    node: str
    minutes: float
    cost: float = 0.0
    failed: bool = False
    findings: int | None = None
    back_to: str | None = None
    park: dict[str, str] | None = None


@dataclass
class Unit:
    task: str
    run: str
    start: float
    steps: list[Step]
    pool: str = "wave/build-lanes"
    status: str = "ok"
    end: float = field(default=0.0, init=False)


def _land(minutes: float = 3.5) -> list[Step]:
    return [Step("land/rebase", 0.2), Step("land/land-gate", minutes), Step("land/merge", 0.2)]


def _plan(minutes: float, cost: float) -> list[Step]:
    return [Step("unit/plan", minutes, cost), Step("unit/plan-review", minutes / 2, round(cost / 3, 2), findings=0)]


UNITS = [
    Unit(
        "ATLAS-11",
        "20261221-1700-11aa",
        0.4,
        [
            *_plan(4, 0.42),
            Step("unit/implement", 11, 0.96),
            Step("unit/gate", 2.5),
            Step("unit/commit", 0.2),
            *_land(),
        ],
    ),
    Unit(
        "ATLAS-12",
        "20261221-1700-12bb",
        0.5,
        [
            *_plan(5, 0.47),
            Step("unit/implement", 13, 1.12),
            Step("unit/gate", 2, failed=True, back_to="implement"),
            Step("unit/implement", 5, 0.38),
            Step("unit/gate", 2.6),
            Step("unit/commit", 0.2),
            *_land(),
        ],
    ),
    Unit(
        "ATLAS-13",
        "20261221-1700-13cc",
        0.6,
        [
            *_plan(6, 0.61),
            Step("unit/implement", 18, 1.74),
            Step("unit/gate", 2.4),
            Step("unit/review", 6, 0.58, findings=2, back_to="implement"),
            Step("unit/implement", 7, 0.52),
            Step("unit/gate", 2.5),
            Step("unit/review", 4, 0.41, findings=0),
            Step("unit/commit", 0.2),
            *_land(4),
        ],
    ),
    Unit(
        "ATLAS-14",
        "20261221-1700-14dd",
        0.7,
        [*_plan(5, 0.44), Step("unit/implement", 8, 0.63, park=PARK)],
        status="parked",
    ),
    Unit(
        "ATLAS-15",
        "20261221-1717-15ee",
        17.0,
        [
            Step("unit/plan", 5, 0.49),
            Step("unit/plan-review", 2.5, 0.18, findings=1, back_to="plan"),
            Step("unit/plan", 3, 0.27),
            Step("unit/plan-review", 2, 0.15, findings=0),
            Step("unit/implement", 14, 1.21),
            Step("unit/gate", 2.5),
            Step("unit/commit", 0.2),
            *_land(),
        ],
    ),
    Unit(
        "ATLAS-16",
        "20261221-1725-16ff",
        25.0,
        [
            *_plan(4, 0.39),
            Step("unit/implement", 12, 1.03),
            Step("unit/gate", 2.5),
            Step("unit/commit", 0.2),
            Step("land/rebase", 0.2),
            Step("land/land-gate", 3, failed=True, back_to="repair"),
            Step("repair/repair", 5, 0.46),
            Step("repair/land-gate", 3.5),
            Step("land/merge", 0.2),
        ],
    ),
    Unit(
        "ATLAS-17",
        "20261221-1812-17ab",
        72.9,
        [
            *_plan(3, 0.31),
            Step("unit/implement", 6, 0.48),
            Step("unit/gate", 2.5),
            Step("unit/commit", 0.2),
            *_land(3),
        ],
        pool="wave/fix-lanes",
    ),
]
WAVE_STEPS = [
    (58.3, Step("wave/verify-after-lanes", 4)),
    (62.4, Step("wave/wave-review", 7, 0.88, findings=1)),
    (69.5, Step("wave/triage", 3, 0.29)),
    (72.6, Step("wave/file-fixes", 0.1)),
    (90.2, Step("wave/final-verify", 4)),
]
WAVE_END = 94.4


def _ts(minutes: float) -> str:
    return (START + timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _prompt(step_id: str, task: str | None) -> str:
    title, path = TASKS[task] if task else ("The whole wave", "")
    scope = f"\nFiles: `{path}`, `tests/test_{path}`\n" if path else ""
    return f"# {task or 'atlas-build'}: {title}\n\nSimulated prompt; no agent read it.\n{scope}\n{ASKS[step_id]}\n"


def _session(step: Step, step_id: str, model: str, task: str | None) -> list[dict[str, Any]]:
    """A short session log as Claude Code would write it."""
    path = TASKS[task][1] if task else "tile_cache.py"
    calls: list[tuple[str, dict[str, str], str]] = [("Read", {"file_path": path}, f"# {path}\n…")]
    if step_id in ("implement", "repair"):
        calls.append(("Edit", {"file_path": f"tests/test_{path}"}, "The file has been updated."))
        calls.append(("Edit", {"file_path": path}, "The file has been updated."))
        calls.append(("Bash", {"command": f"pytest -q tests/test_{path}"}, "6 passed in 0.21s"))
    if step.park:
        closing = f"I stop here, because this needs a decision. {step.park['reason']}"
    elif step.findings:
        closing = f"I found {step.findings} thing(s) that must change before this lands."
    else:
        closing = {"plan": "The plan is ready.", "implement": "The change is in and its tests pass."}.get(
            step_id, "Nothing left to report."
        )
    lines: list[dict[str, Any]] = [{"type": "system", "subtype": "init", "model": f"{model} (simulated)"}]
    for i, (name, args, output) in enumerate(calls):
        use = {"type": "tool_use", "id": f"t{i}", "name": name, "input": args}
        lines.append({"type": "assistant", "message": {"content": [use]}})
        result = {"type": "tool_result", "tool_use_id": f"t{i}", "content": output}
        lines.append({"type": "user", "message": {"content": [result]}})
    lines.append({"type": "assistant", "message": {"content": [{"type": "text", "text": closing}]}})
    lines.append({"type": "result", "subtype": "success", "is_error": False, "result": closing})
    return lines


def _write_content(run_dir: Path, name: str, step: Step, model: str | None, task: str | None) -> dict[str, str]:
    """Write the attempt's prompt and log, and return the fields that name them."""
    step_id = step.node.split("/")[1]
    (run_dir / "artifacts").mkdir(parents=True, exist_ok=True)
    (run_dir / "logs").mkdir(exist_ok=True)
    if model is None:
        text = "1 failed, 41 passed in 63.20s" if step.failed else "42 passed in 61.70s"
        log = f"$ {step_id}\n{text}\n" if "gate" in step_id or "verify" in step_id else f"$ {step_id}\nok\n"
        (run_dir / "logs" / f"{name}.log").write_text(log, encoding="utf-8")
        return {"log_path": f"logs/{name}.log"}
    (run_dir / "artifacts" / f"{name}.md").write_text(_prompt(step_id, task), encoding="utf-8")
    session = "".join(json.dumps(line) + "\n" for line in _session(step, step_id, model, task))
    (run_dir / "logs" / f"{name}.jsonl").write_text(session, encoding="utf-8")
    return {"prompt_path": f"artifacts/{name}.md", "log_path": f"logs/{name}.jsonl"}


def _attempts(run_dir: Path, steps: Iterable[tuple[float, Step]], task: str | None) -> list[dict[str, Any]]:
    """The journal events of `steps`, each with its start in minutes."""
    events: list[dict[str, Any]] = []
    count: dict[str, int] = {}
    rounds: dict[str, int] = {}
    for start, step in steps:
        flow, step_id = step.node.split("/")
        count[step.node] = count.get(step.node, 0) + 1
        model = AGENTS.get(step_id)
        base = {"node_id": step.node, "flow": flow, "step_id": step_id, "task_id": task}
        agent = {"harness": "claude", "model": model, "account": "demo"} if model else {}
        content = _write_content(run_dir, f"{flow}_{step_id}-{count[step.node]}", step, model, task)
        kind = "agent" if model else "file-tasks" if step_id == "file-fixes" else "exec"
        events.append(
            {
                "ts": _ts(start),
                "event": "node_started",
                **base,
                "module": step_id,
                "node_type": kind,
                "attempt": count[step.node],
                **agent,
                **content,
            }
        )
        end: dict[str, Any] = {"ts": _ts(start + step.minutes), "node_id": step.node, "task_id": task}
        if step.cost:
            end |= {"cost_usd": step.cost, "tokens": round(step.cost * 180_000)}
        outputs: dict[str, Any] = {}
        if step.findings is not None:
            path = TASKS[task][1] if task else "tile_cache.py"
            outputs[f"{step_id}.findings"] = [
                {"severity": "medium", "file": path, "line": 12 + 30 * i, "title": title, "body": body}
                for i, (title, body) in enumerate(FINDINGS[: step.findings])
            ]
        if step.park:
            outputs["task.park"] = step.park
        if step.failed:
            events.append({**end, "event": "node_failed", "exit_code": 1, "error": "simulated: 1 test failed"})
        else:
            events.append({**end, "event": "node_completed", "exit_code": 0, "outputs": outputs})
        if step.back_to:
            rounds[step.node] = rounds.get(step.node, 0) + 1
            edge = "on_fail" if step.failed else "on_findings"
            events.append(
                {"ts": end["ts"], "event": "edge_taken", **base, "edge": edge, "target": step.back_to}
                | {"count": rounds[step.node]}
            )
    return events


def _write(run_dir: Path, events: list[dict[str, Any]]) -> None:
    (run_dir / "artifacts").mkdir(parents=True, exist_ok=True)
    text = "".join(json.dumps(event) + "\n" for event in sorted(events, key=lambda event: event["ts"]))
    (run_dir / "events.jsonl").write_text(text, encoding="utf-8")


def write_wave(runs_dir: Path) -> None:
    """Write the wave run and its unit runs under `runs_dir`."""
    wave: list[dict[str, Any]] = [
        {
            "ts": _ts(0),
            "event": "run_started",
            "run_id": WAVE,
            "workflow": "atlas-build",
            "entry": "wave",
            "wave_units": [unit.task for unit in UNITS if unit.pool == "wave/build-lanes"],
            "workflow_file": {"path": "workflow.yaml", "sha256": "0", "copy_path": "artifacts/workflow.yaml"},
        }
    ]
    for pool in ("wave/build-lanes", "wave/fix-lanes"):
        units = [unit for unit in UNITS if unit.pool == pool]
        first = min(unit.start for unit in units) - 0.05
        wave.append({"ts": _ts(first), "event": "pool_started", "node_id": pool, "units": [u.task for u in units]})
        for unit in units:
            starts, at = [], unit.start
            for step in unit.steps:
                starts.append((at, step))
                at += step.minutes + 0.05
            unit.end = at
            ids = {"node_id": pool, "unit": unit.task, "run_id": unit.run}
            parked = {"park": PARK} if unit.status == "parked" else {}
            ok = unit.status == "ok"
            _write(
                runs_dir / unit.run,
                [
                    {"ts": _ts(unit.start), "event": "run_started", "run_id": unit.run, "workflow": "atlas-build"}
                    | {"entry": "unit", "wave_run": WAVE},
                    *_attempts(runs_dir / unit.run, starts, unit.task),
                    {"ts": _ts(at), "event": "run_completed", "run_id": unit.run, "ok": ok, **parked},
                ],
            )
            wave.append({"ts": _ts(unit.start), "event": "unit_run_started", **ids, "lane": f"lane-{unit.task}"})
            wave.append({"ts": _ts(at), "event": "unit_run_ended", **ids, "landed": ok, "status": unit.status})
        landed = [unit.task for unit in units if unit.status == "ok"]
        stopped = [unit.task for unit in units if unit.status != "ok"]
        end = max(unit.end for unit in units) + 0.05
        wave.append({"ts": _ts(end), "event": "pool_ended", "node_id": pool, "landed": landed, "not_landed": stopped})
    wave += _attempts(runs_dir / WAVE, WAVE_STEPS, None)
    wave.append({"ts": _ts(WAVE_END), "event": "run_completed", "run_id": WAVE, "ok": True})
    _write(runs_dir / WAVE, wave)
    shutil.copyfile(SAMPLE / "workflow.yaml", runs_dir / WAVE / "artifacts" / "workflow.yaml")


def demo_recording() -> dict[str, Any]:
    """The simulated wave through the same export as a real one, marked as simulated."""
    with tempfile.TemporaryDirectory() as tmp:
        write_wave(Path(tmp))
        return {**recording(Path(tmp), WAVE, Scrubber([])), "source": "simulated"}


if __name__ == "__main__":
    print(json.dumps(demo_recording(), ensure_ascii=False, indent=1))
