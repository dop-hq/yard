"""dop-yard against a synthetic wave journal: the payloads, the HTTP routes and the CLI."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from typer.testing import CliRunner

from dop_yard.cli import app
from dop_yard.model import ERROR_CHARS, attempt_payload, wave_payload
from dop_yard.server import make_server

WAVE = "20261201-1000-aaaa"
UNIT = "20261201-1001-bbbb"
TS = "2026-12-01T10:00:{:02d}.000000Z"

WORKFLOW = """version: 1
name: yard-test
entry: wave
scheduler: {land: land}
modules:
  implement: {type: agent, prompt: p.md, access: worktree-write}
  review: {type: agent, prompt: r.md, access: read-only, outputs: [review.findings]}
  merge: {type: exec, cmd: "true", access: base-write}
flows:
  wave:
    - {id: lanes, type: pool, items: wave.units, concurrency: 2, run: build}
  build:
    - use: implement
    - use: review
      on_findings: {goto: implement, max: 2}
  land:
    - use: merge
"""


def _write(path: Path, events: list[dict[str, Any]]) -> None:
    path.mkdir(parents=True, exist_ok=True)
    lines = [json.dumps({"ts": TS.format(i), **e}) for i, e in enumerate(events)]
    (path / "events.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")


@pytest.fixture
def runs(tmp_path: Path) -> Path:
    """A wave with one unit run: implement, review with findings, implement again, then running review."""
    wave_dir = tmp_path / WAVE
    (wave_dir / "artifacts").mkdir(parents=True)
    (wave_dir / "artifacts" / "workflow-x.yaml").write_text(WORKFLOW, encoding="utf-8")
    _write(
        wave_dir,
        [
            {
                "event": "run_started",
                "run_id": WAVE,
                "workflow": "yard-test",
                "entry": "wave",
                "wave_units": ["TASK-1"],
                "workflow_file": {"path": "w.yaml", "sha256": "0", "copy_path": "artifacts/workflow-x.yaml"},
            },
            {"event": "pool_started", "node_id": "wave/lanes", "units": ["TASK-1"]},
            {"event": "unit_run_started", "node_id": "wave/lanes", "unit": "TASK-1", "run_id": UNIT, "lane": "l1"},
        ],
    )
    unit_dir = tmp_path / UNIT
    (unit_dir / "artifacts").mkdir(parents=True)
    (unit_dir / "artifacts" / "prompt-build_review-1.md").write_text("Review TASK-1.", encoding="utf-8")
    (unit_dir / "logs").mkdir()
    (unit_dir / "logs" / "build_review-1.log").write_text("line one\nline two\n", encoding="utf-8")

    def started(step: str, attempt: int, kind: str = "agent") -> dict[str, Any]:
        return {
            "event": "node_started",
            "node_id": f"build/{step}",
            "flow": "build",
            "step_id": step,
            "module": step,
            "node_type": kind,
            "task_id": "TASK-1",
            "attempt": attempt,
            "prompt_path": f"artifacts/prompt-build_{step}-{attempt}.md",
            "log_path": f"logs/build_{step}-{attempt}.log",
            **({"experiment": "seats", "arm": "pair"} if kind == "agent" else {}),
        }

    finding = {"severity": "high", "file": "a.py", "line": 1, "body": "wrong"}
    _write(
        unit_dir,
        [
            {"event": "run_started", "run_id": UNIT, "workflow": "yard-test", "entry": "build", "wave_run": WAVE},
            started("implement", 1),
            {"event": "node_completed", "node_id": "build/implement", "task_id": "TASK-1", "outputs": {}},
            started("review", 1),
            {
                "event": "node_completed",
                "node_id": "build/review",
                "task_id": "TASK-1",
                "outputs": {"review.findings": [finding, finding]},
                "cost_usd": 0.5,
            },
            {
                "event": "edge_taken",
                "node_id": "build/review",
                "task_id": "TASK-1",
                "flow": "build",
                "step_id": "review",
                "edge": "on_findings",
                "target": "implement",
                "count": 1,
            },
            started("implement", 2),
            {
                "event": "node_failed",
                "node_id": "build/implement",
                "task_id": "TASK-1",
                "error": "x" * (ERROR_CHARS + 50),
            },
        ],
    )
    return tmp_path


def test_the_wave_payload_carries_lanes_without_outputs(runs: Path) -> None:
    data = wave_payload(runs)
    assert data is not None
    assert data["wave"]["run_id"] == WAVE
    assert [u["id"] for u in data["units"]] == ["TASK-1"]
    (unit,) = data["runs"]
    review = next(a for a in unit["attempts"] if a["step_id"] == "review")
    assert review["findings"] == 2
    assert review["output_keys"] == ["review.findings"]
    assert "outputs" not in review
    assert review["edge"]["target"] == "implement"
    failed = unit["attempts"][-1]
    assert failed["status"] == "failed"
    assert len(failed["error"]) == ERROR_CHARS
    assert set(data["workflow"]["flows"]) == {"wave", "build", "land"}


def test_the_wave_payload_is_none_without_a_wave(tmp_path: Path) -> None:
    assert wave_payload(tmp_path) is None


def test_the_attempt_payload_has_outputs_prompt_and_raw_log(runs: Path) -> None:
    data = attempt_payload(runs, UNIT, "build/review", 1, "TASK-1")
    assert data["attempt"]["outputs"]["review.findings"][0]["severity"] == "high"
    assert data["prompt"] == "Review TASK-1."
    assert data["log"]["lines"] == ["line one", "line two"]


def test_an_unknown_attempt_raises_lookup_error(runs: Path) -> None:
    with pytest.raises(LookupError):
        attempt_payload(runs, UNIT, "build/review", 9, "TASK-1")
    with pytest.raises(LookupError):
        attempt_payload(runs, "../etc", "build/review", 1, "TASK-1")


def test_started_at_selects_between_duplicate_attempts(tmp_path: Path) -> None:
    unit = "20261202-1000-cccc"
    _write(
        tmp_path / unit,
        [
            {"event": "run_started", "run_id": unit, "workflow": "yard-test", "entry": "wave"},
            {
                "event": "node_started",
                "node_id": "wave/wave-ui",
                "flow": "wave",
                "step_id": "wave-ui",
                "module": "wave-ui",
                "node_type": "exec",
                "attempt": 1,
            },
            {"event": "node_failed", "node_id": "wave/wave-ui", "exit_code": 1, "error": "boom"},
            {
                "event": "node_started",
                "node_id": "wave/wave-ui",
                "flow": "wave",
                "step_id": "wave-ui",
                "module": "wave-ui",
                "node_type": "exec",
                "attempt": 1,
            },
            {"event": "node_completed", "node_id": "wave/wave-ui", "exit_code": 0, "outputs": {}},
        ],
    )
    first = attempt_payload(tmp_path, unit, "wave/wave-ui", 1, None, TS.format(1))
    second = attempt_payload(tmp_path, unit, "wave/wave-ui", 1, None, TS.format(3))
    assert first["attempt"]["status"] == "failed"
    assert first["attempt"]["exit_code"] == 1
    assert second["attempt"]["status"] == "completed"
    assert second["attempt"]["exit_code"] == 0
    with pytest.raises(LookupError):
        attempt_payload(tmp_path, unit, "wave/wave-ui", 1, None, TS.format(9))


POLICY = """accounts:
  seat-a: {harness: claude}
  seat-b: {harness: claude}
experiments:
  seats:
    applies_to: task
    hypothesis: two seats land more
    min_samples_per_arm: 3
    arms:
      solo: {account: seat-a}
      pair: {account: seat-b, model: opus, flow: build}
"""


def test_the_wave_payload_carries_each_tasks_arms_and_the_policys_experiments(runs: Path, tmp_path: Path) -> None:
    policy = tmp_path / "policy.yaml"
    policy.write_text(POLICY, encoding="utf-8")
    data = wave_payload(runs, policy=policy)
    assert data is not None and data["experiments_error"] is None
    seats = data["experiments"]["seats"]
    assert (seats["min_samples_per_arm"], seats["hypothesis"], sorted(seats["arms"])) == (
        3,
        "two seats land more",
        ["pair", "solo"],
    )
    assert seats["arms"]["pair"] == {"account": "seat-b", "weight": 50, "model": "opus", "flow": "build"}
    run = data["runs"][0]
    assert run["experiments"] == {"TASK-1": {"seats": "pair"}}
    assert {(a["experiment"], a["arm"]) for a in run["attempts"]} == {("seats", "pair")}


def test_the_wave_payload_says_why_the_policys_experiments_are_missing(runs: Path, tmp_path: Path) -> None:
    policy = tmp_path / "policy.yaml"
    policy.write_text("experiments: [not, a, mapping]", encoding="utf-8")
    data = wave_payload(runs, policy=policy)
    assert data is not None and data["experiments"] == {}
    assert data["experiments_error"]
    assert (wave_payload(runs) or {})["experiments"] == {}


@pytest.fixture
def base_url(runs: Path) -> Iterator[str]:
    server = make_server(runs, port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def _get(url: str) -> tuple[int, str, bytes]:
    try:
        with urllib.request.urlopen(url, timeout=5) as resp:
            return resp.status, resp.headers.get("Content-Type", ""), resp.read()
    except urllib.error.HTTPError as err:
        return err.code, err.headers.get("Content-Type", ""), err.read()


def test_the_server_serves_the_page_assets_and_api(base_url: str) -> None:
    status, kind, body = _get(base_url + "/")
    assert status == 200 and kind.startswith("text/html") and b"dop yard" in body
    with urllib.request.urlopen(base_url + "/", timeout=5) as resp:
        csp = resp.headers.get("Content-Security-Policy", "")
    assert "default-src 'none'" in csp
    assert "script-src 'self'" in csp
    assert "unsafe-inline" not in csp.split("script-src")[1].split(";")[0]
    assert "connect-src 'self'" in csp
    assert "base-uri 'none'" in csp
    assert "frame-ancestors 'none'" in csp
    status, kind, _ = _get(base_url + "/static/app.js")
    assert status == 200 and kind.startswith("text/javascript")
    status, kind, _ = _get(base_url + "/static/fonts/barlow-semi-condensed-500-latin.woff2")
    assert status == 200 and kind == "font/woff2"
    status, _, body = _get(base_url + "/api/wave")
    assert status == 200 and json.loads(body)["wave"]["run_id"] == WAVE
    status, _, body = _get(base_url + f"/api/attempt?run={UNIT}&node=build/review&attempt=1&task=TASK-1")
    assert status == 200 and json.loads(body)["prompt"] == "Review TASK-1."


@pytest.mark.parametrize(
    "path",
    [
        "/static/../server.py",
        "/static/fonts/OFL.txt",
        "/nothing",
        "/api/wave?run=../x",
        f"/api/attempt?run={UNIT}&node=build/review&attempt=one",
        f"/api/attempt?run={UNIT}&node=build/review&attempt=7&task=TASK-1",
    ],
)
def test_the_server_answers_404_outside_its_routes(base_url: str, path: str) -> None:
    status, kind, _ = _get(base_url + path)
    assert status == 404
    assert kind.startswith("application/json")


@pytest.mark.parametrize("host", ["attacker.example", "attacker.example:8765", "127.0.0.1.attacker.example"])
def test_the_server_refuses_a_host_other_than_the_loopback(base_url: str, host: str) -> None:
    request = urllib.request.Request(base_url + "/api/wave", headers={"Host": host})
    with pytest.raises(urllib.error.HTTPError) as err:
        urllib.request.urlopen(request, timeout=5)
    assert err.value.code == 403


@pytest.mark.parametrize("host", ["localhost", "LOCALHOST:8765", "[::1]:8765"])
def test_the_server_answers_a_loopback_name(base_url: str, host: str) -> None:
    request = urllib.request.Request(base_url + "/api/wave", headers={"Host": host})
    with urllib.request.urlopen(request, timeout=5) as resp:
        assert resp.status == 200


def test_the_server_reports_an_empty_runs_dir(tmp_path: Path) -> None:
    server = make_server(tmp_path, port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        status, _, body = _get(f"http://127.0.0.1:{server.server_address[1]}/api/wave")
    finally:
        server.shutdown()
        server.server_close()
    assert status == 200
    assert json.loads(body) == {"empty": True, "runs_dir": str(tmp_path)}


def test_the_cli_prints_its_version() -> None:
    result = CliRunner().invoke(app, ["--version"])
    assert result.exit_code == 0
    assert result.stdout.startswith("dop-yard ")
