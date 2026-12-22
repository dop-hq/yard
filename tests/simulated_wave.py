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
PARK = {"kind": "decision", "reason": "Old tile links would break. Keep them for one release, or drop them now?"}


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


def _attempts(steps: Iterable[tuple[float, Step]], task: str | None) -> list[dict[str, Any]]:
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
            }
        )
        end: dict[str, Any] = {"ts": _ts(start + step.minutes), "node_id": step.node, "task_id": task}
        if step.cost:
            end |= {"cost_usd": step.cost, "tokens": round(step.cost * 180_000)}
        outputs: dict[str, Any] = {}
        if step.findings is not None:
            finding = {"severity": "medium", "file": "a.py", "line": 1, "title": "simulated", "body": "simulated"}
            outputs[f"{step_id}.findings"] = [finding] * step.findings
        if step.park:
            outputs["task.park"] = step.park
        if step.failed:
            events.append({**end, "event": "node_failed", "exit_code": 1, "error": "simulated failure"})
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
    (run_dir / "artifacts").mkdir(parents=True)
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
                    *_attempts(starts, unit.task),
                    {"ts": _ts(at), "event": "run_completed", "run_id": unit.run, "ok": ok, **parked},
                ],
            )
            wave.append({"ts": _ts(unit.start), "event": "unit_run_started", **ids, "lane": f"lane-{unit.task}"})
            wave.append({"ts": _ts(at), "event": "unit_run_ended", **ids, "landed": ok, "status": unit.status})
        landed = [unit.task for unit in units if unit.status == "ok"]
        stopped = [unit.task for unit in units if unit.status != "ok"]
        end = max(unit.end for unit in units) + 0.05
        wave.append({"ts": _ts(end), "event": "pool_ended", "node_id": pool, "landed": landed, "not_landed": stopped})
    wave += _attempts(WAVE_STEPS, None)
    wave.append({"ts": _ts(WAVE_END), "event": "run_completed", "run_id": WAVE, "ok": True})
    _write(runs_dir / WAVE, wave)
    shutil.copyfile(SAMPLE / "workflow.yaml", runs_dir / WAVE / "artifacts" / "workflow.yaml")


def demo_recording() -> dict[str, Any]:
    """The simulated wave through the same export as a real one, marked as simulated."""
    with tempfile.TemporaryDirectory() as tmp:
        write_wave(Path(tmp))
        return {**recording(Path(tmp), WAVE), "source": "simulated"}


if __name__ == "__main__":
    print(json.dumps(demo_recording(), ensure_ascii=False, indent=1))
