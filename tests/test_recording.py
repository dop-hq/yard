"""The recording export: what of a wave leaves the machine, and what never does."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from follow_waves import Playback, journals
from simulated_wave import demo_recording
from typer.testing import CliRunner

from dop_yard.cli import app
from dop_yard.details import Scrubber
from dop_yard.recording import REASON_CHARS, public_reason, recording

WAVE = "20261201-1000-aaaa"
LANDED = "20261201-1001-bbbb"
PARKED = "20261201-1001-cccc"
TS = "2026-12-01T10:{:02d}:00.000000Z"
SECRET = "sk-planted-0123456789abcdef"
PRIVATE = [
    SECRET,
    "/home/someone",
    "someone@example.com",
    "seat-of-someone",
    "lane-T-1",
    "PROMPT TEXT",
    "LOG TEXT",
    "0a1b2c3d4e",
]

WORKFLOW = """version: 1
name: toy
description: PROMPT TEXT of the workflow
entry: wave
scheduler: {land: land}
modules:
  implement: {type: agent, prompt: p.md, description: PROMPT TEXT, access: worktree-write}
  review: {type: agent, prompt: r.md, access: read-only, outputs: [review.findings]}
  ask: {type: exec, cmd: "cat /home/someone/x", outputs: [{name: task.park, optional: true}]}
  merge: {type: exec, cmd: "true", access: base-write}
flows:
  wave:
    - {id: lanes, type: pool, items: wave.units, concurrency: 2, run: build}
  build:
    - use: implement
    - use: review
      on_findings: {goto: implement, max: 2, min_severity: medium}
    - use: ask
  land:
    - use: merge
"""


def _write(path: Path, events: list[dict[str, Any]]) -> None:
    path.mkdir(parents=True, exist_ok=True)
    lines = [json.dumps({"ts": TS.format(i), **e}) for i, e in enumerate(events)]
    (path / "events.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _start(task: str, step: str, attempt: int = 1, flow: str = "build", kind: str = "agent") -> dict[str, Any]:
    agent = {"harness": "claude", "model": "sonnet", "account": "seat-of-someone"} if kind == "agent" else {}
    return {
        "event": "node_started",
        "node_id": f"{flow}/{step}",
        "flow": flow,
        "step_id": step,
        "module": step,
        "node_type": kind,
        "task_id": task,
        "attempt": attempt,
        "head": "0a1b2c3d4e",
        "prompt_path": "artifacts/prompt.md",
        "log_path": "logs/x.log",
        **agent,
    }


def _done(task: str, step: str, flow: str = "build", **more: Any) -> dict[str, Any]:
    return {
        "event": "node_completed",
        "node_id": f"{flow}/{step}",
        "task_id": task,
        "exit_code": 0,
        "outputs": {},
        **more,
    }


def _write_wave(runs: Path, reason: str = "Round to 2.5 kg or 1.25 kg?") -> None:
    (runs / WAVE / "artifacts").mkdir(parents=True)
    (runs / WAVE / "artifacts" / "workflow-x.yaml").write_text(WORKFLOW, encoding="utf-8")
    unit = {"node_id": "wave/lanes"}
    _write(
        runs / WAVE,
        [
            {
                "event": "run_started",
                "run_id": WAVE,
                "workflow": "toy",
                "entry": "wave",
                "wave_units": ["T-1", "T-2"],
                "workflow_file": {
                    "path": "/home/someone/w.yaml",
                    "sha256": "0",
                    "copy_path": "artifacts/workflow-x.yaml",
                },
            },
            {"event": "pool_started", **unit, "units": ["T-1", "T-2"]},
            {"event": "unit_run_started", **unit, "unit": "T-1", "run_id": LANDED, "lane": "lane-T-1"},
            {"event": "unit_run_started", **unit, "unit": "T-2", "run_id": PARKED, "lane": "lane-T-2"},
            {"event": "unit_run_ended", **unit, "unit": "T-1", "run_id": LANDED, "landed": True, "status": "ok"},
            {"event": "unit_run_ended", **unit, "unit": "T-2", "run_id": PARKED, "landed": False, "status": "parked"},
            {"event": "run_completed", "run_id": WAVE, "ok": True},
        ],
    )
    finding = {"severity": "high", "file": "/home/someone/a.py", "line": 1, "body": f"{SECRET} someone@example.com"}
    started = {"event": "run_started", "workflow": "toy", "entry": "build", "wave_run": WAVE}
    _write(
        runs / LANDED,
        [
            {**started, "run_id": LANDED},
            _start("T-1", "implement"),
            _done("T-1", "implement", cost_usd=0.5, tokens=1000, outputs={"note": "PROMPT TEXT"}),
            _start("T-1", "review"),
            _done("T-1", "review", cost_usd=0.25, tokens=10, outputs={"review.findings": [finding]}),
            {
                "event": "edge_taken",
                "node_id": "build/review",
                "flow": "build",
                "step_id": "review",
                "task_id": "T-1",
                "edge": "on_findings",
                "target": "implement",
                "count": 1,
            },
            _start("T-1", "implement", 2),
            {
                "event": "node_failed",
                "node_id": "build/implement",
                "task_id": "T-1",
                "error": f"{SECRET} at /home/someone/a.py",
            },
            {"event": "run_completed", "run_id": LANDED, "ok": True},
        ],
    )
    park = {"reason": reason, "kind": "decision"}
    _write(
        runs / PARKED,
        [
            {**started, "run_id": PARKED},
            _start("T-2", "ask", kind="exec"),
            _done("T-2", "ask", cmd="cat /home/someone/x", outputs={"task.park": park}),
            {"event": "run_completed", "run_id": PARKED, "ok": False, "park": park},
        ],
    )
    for run in (LANDED, PARKED):
        (runs / run / "artifacts").mkdir()
        (runs / run / "artifacts" / "prompt.md").write_text(f"PROMPT TEXT {SECRET}", encoding="utf-8")
        (runs / run / "logs").mkdir()
        (runs / run / "logs" / "x.log").write_text(f"LOG TEXT {SECRET}", encoding="utf-8")


@pytest.fixture
def runs(tmp_path: Path) -> Path:
    _write_wave(tmp_path)
    return tmp_path


def test_a_recording_holds_only_the_listed_fields(runs: Path) -> None:
    data = recording(runs, WAVE)
    assert set(data) == {"version", "source", "wave", "workflow", "lanes", "attempts"}
    assert set(data["wave"]) == {
        "run_id",
        "status",
        "started_at",
        "finished_at",
        "tokens",
        "cost_usd",
        "cost_usd_estimated",
    }
    assert set(data["workflow"]) == {"name", "entry", "land", "flows"}
    assert {key for flow in data["workflow"]["flows"] for key in flow} == {"name", "steps"}
    steps = [step for flow in data["workflow"]["flows"] for step in flow["steps"]]
    assert {key for step in steps for key in step} == {"step_id", "type", "access", "run", "on_fail", "on_findings"}
    assert {key for lane in data["lanes"] for key in lane} == {
        "key",
        "label",
        "tasks",
        "order",
        "pool",
        "earlier",
        "status",
        "park",
        "started_at",
        "finished_at",
        "tokens",
        "cost_usd",
        "cost_usd_estimated",
    }
    assert {key for attempt in data["attempts"] for key in attempt} == {
        "lane",
        "flow",
        "step_id",
        "node_type",
        "attempt",
        "status",
        "started_at",
        "ended_at",
        "runner",
        "tokens",
        "cost_usd",
        "cost_usd_estimated",
        "findings",
        "edge",
    }


def test_a_recording_carries_no_private_text(runs: Path) -> None:
    text = json.dumps(recording(runs, WAVE))
    assert [private for private in PRIVATE if private in text] == []


def test_a_recording_keeps_what_the_page_draws(runs: Path) -> None:
    data = recording(runs, WAVE)
    assert (data["source"], data["wave"]["run_id"], data["wave"]["status"]) == ("recorded", WAVE, "completed")
    lanes = {lane["label"]: lane for lane in data["lanes"]}
    assert (lanes["T-1"]["status"], lanes["T-1"]["park"], lanes["T-1"]["cost_usd"]) == ("ok", None, 0.75)
    assert lanes["T-2"]["status"] == "parked"
    assert lanes["T-2"]["park"] == {"kind": "decision", "step": "ask", "reason": "Round to 2.5 kg or 1.25 kg?"}
    review = next(a for a in data["attempts"] if a["step_id"] == "review")
    assert (review["lane"], review["runner"], review["findings"]) == (LANDED, "claude:sonnet", 1)
    assert review["edge"] == {"edge": "on_findings", "target": "implement", "count": 1}
    build = next(flow for flow in data["workflow"]["flows"] if flow["name"] == "build")
    assert build["steps"][1]["on_findings"] == {"target": "implement", "max": 2}


@pytest.mark.parametrize(
    "reason",
    [
        "see /home/someone/notes",
        "see ~/notes",
        r"see C:\notes",
        "see src/app/main.py",
        "ask someone@example.com",
        "open https://intern.example.com",
        "open intern.example.com",
        "reach 10.0.0.12",
        f"use {SECRET}",
        "reach fe80::1ff:fe23:4567:890a",
        "reach buildbox:8080",
        "see main.c",
        "the password is hunter2",
        "set the API key",
        "commit 0a1b2c3d4e5f",
        "clear \x1b[2J the screen",
        "read \u202ebackwards",
        "",
    ],
)
def test_a_reason_that_names_a_place_an_address_or_a_token_stays_out(reason: str) -> None:
    assert public_reason(reason) is None


def test_a_reason_is_one_short_line() -> None:
    assert public_reason("Round to\n 2.5 kg\tor 1.25 kg?") == "Round to 2.5 kg or 1.25 kg?"
    long = public_reason("word " * 100)
    assert long is not None and len(long) <= REASON_CHARS and long.endswith("…")


@pytest.mark.parametrize("kind", ["10.0.0.12", "intern.example.com", SECRET, "a/b", "ask Someone", "password"])
def test_a_kind_that_is_no_plain_name_becomes_a_question(runs: Path, kind: str) -> None:
    journal = runs / PARKED / "events.jsonl"
    journal.write_text(journal.read_text(encoding="utf-8").replace('"decision"', f'"{kind}"'), encoding="utf-8")
    lane = next(lane for lane in recording(runs, WAVE)["lanes"] if lane["label"] == "T-2")
    assert lane["park"]["kind"] == "question"


def test_a_private_reason_leaves_the_kind_and_the_step(tmp_path: Path) -> None:
    _write_wave(tmp_path, reason=f"use {SECRET} in /home/someone")
    lane = next(lane for lane in recording(tmp_path, WAVE)["lanes"] if lane["label"] == "T-2")
    assert lane["park"] == {"kind": "decision", "step": "ask", "reason": None}


@pytest.mark.parametrize("name", ["someone@example.com", "10.0.0.12", "fe80::1", "intern.example.com", SECRET])
def test_a_name_that_is_a_path_an_address_or_a_key_refuses_the_export(runs: Path, name: str) -> None:
    journal = runs / PARKED / "events.jsonl"
    journal.write_text(journal.read_text(encoding="utf-8").replace('"ask"', f'"{name}"'), encoding="utf-8")
    with pytest.raises(ValueError, match="step"):
        recording(runs, WAVE)


def test_a_user_named_like_the_prefix_of_a_queued_lanes_key_can_export(runs: Path) -> None:
    journal = runs / WAVE / "events.jsonl"
    journal.write_text(journal.read_text(encoding="utf-8").replace('"T-2"]', '"T-2", "T-3"]'), encoding="utf-8")
    keys = [lane["key"] for lane in recording(runs, WAVE, Scrubber([], "unit"))["lanes"]]
    assert "unit:wave/lanes:T-3" in keys


def test_a_user_named_like_the_loop_target_that_ends_can_export(runs: Path) -> None:
    workflow = runs / WAVE / "artifacts" / "workflow-x.yaml"
    text = workflow.read_text(encoding="utf-8").replace("goto: implement, max: 2", "goto: end, max: 2")
    workflow.write_text(text, encoding="utf-8")
    data = recording(runs, WAVE, Scrubber([], "end"))
    build = next(flow for flow in data["workflow"]["flows"] if flow["name"] == "build")
    assert build["steps"][1]["on_findings"] == {"target": "end", "max": 2}


def test_the_cli_prints_the_recording_and_writes_nothing(runs: Path) -> None:
    before = sorted(p for p in runs.rglob("*"))
    result = CliRunner().invoke(app, [WAVE, "--runs-dir", str(runs), "--export"])
    assert result.exit_code == 0
    assert json.loads(result.stdout) == recording(runs, WAVE)
    assert "T-2: Round to 2.5 kg or 1.25 kg?" in result.stderr
    assert sorted(p for p in runs.rglob("*")) == before


def test_the_cli_refuses_an_export_without_a_wave(tmp_path: Path) -> None:
    result = CliRunner().invoke(app, ["--runs-dir", str(tmp_path), "--export"])
    assert result.exit_code == 2


def test_the_demo_recording_is_the_simulated_wave_as_the_export_prints_it() -> None:
    demo = Path(__file__).parent.parent / "hosted" / "demo" / "recording.json"
    data = demo_recording()
    assert json.loads(demo.read_text(encoding="utf-8")) == data
    assert data["source"] == "simulated"
    parked = [lane for lane in data["lanes"] if lane["status"] == "parked"]
    assert parked and all(lane["park"]["reason"] for lane in parked)


def _filler(length: int) -> str:
    """`length` characters of short plain words, ending in a space."""
    return ("go " * 100)[: length - 2] + "o "


def _parked_reason(runs: Path, reason: str, names: list[str]) -> str:
    """The park reason `recording` returns for a lane parked with `reason`, with `names` hidden."""
    events = journals(units=1)
    walk = events[f"{WAVE[:13]}-u000"]
    end = next(e for e in reversed(walk) if e["event"] == "node_completed")
    end["outputs"] = {"task.park": {"kind": "question", "reason": reason}}
    unit = next(e for e in events[WAVE] if e["event"] == "unit_run_ended")
    unit |= {"status": "parked", "landed": False}
    wave = Playback(runs, events)
    wave.all()
    wave.scheduler(False)
    park = recording(runs, WAVE, names=Scrubber(names))["lanes"][0]["park"]
    return str(park["reason"])


@pytest.mark.parametrize("name", ["Northwind Distributors", "Qzx"])
def test_no_part_of_a_hidden_name_stands_in_a_park_reason_at_the_cut(tmp_path: Path, name: str) -> None:
    for start in range(REASON_CHARS - len(name) - 3, REASON_CHARS + 4):
        line = f"{_filler(start)}{name} and then some more words"
        reason = _parked_reason(tmp_path / str(start), line, [name])
        assert name[0] not in reason.replace("[name]", ""), start
        if start < REASON_CHARS - 1:  # it begins before the cut
            assert reason.startswith(f"{line[:start]}[name]"), start
        else:
            assert reason == public_reason(line), start


@pytest.mark.parametrize(
    ("line", "names", "ends"),
    [
        # the cut makes a whole word of a short name
        (f"{_filler(156)}Qzxtra words behind", ["Qzx"], "[name]…"),
        # a long name runs through the cut, a short one stands where it begins
        (f"{_filler(154)}Qzx Northwind words", ["Qzx Northwind", "Qzx"], "[name]…"),
        # the cut makes a word of a short name that overlaps a name running through it
        (f"{_filler(146)}Northwind Qzxtra words", ["thwind Qzxtra", "Qzx"], "Nor[name]…"),
    ],
)
def test_the_names_of_the_line_and_of_its_cut_are_replaced_together(
    tmp_path: Path, line: str, names: list[str], ends: str
) -> None:
    reason = _parked_reason(tmp_path, line, names)
    assert reason.endswith(ends) and reason.count("[name]") == 1, reason


def test_a_reason_without_a_hidden_name_is_cut_as_before(tmp_path: Path) -> None:
    line = "go " * 100
    assert _parked_reason(tmp_path, line, ["Northwind Distributors", "Qzx"]) == public_reason(line)
