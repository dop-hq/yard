"""The workflow view against the sample workflow: its payload, its routes and the CLI option."""

from __future__ import annotations

import json
import shutil
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from typer.testing import CliRunner

from dop_yard.cli import app
from dop_yard.model import workflow_payload
from dop_yard.server import make_server

SAMPLE = Path(__file__).parent / "fixtures" / "sample"
RUN = "20261201-1000-aaaa"


@pytest.fixture
def sample(tmp_path: Path) -> Path:
    """A copy of the sample workflow, its prompts and policy."""
    shutil.copytree(SAMPLE, tmp_path / "sample")
    return tmp_path / "sample"


@pytest.fixture
def runs(tmp_path: Path, sample: Path) -> Path:
    """A runs directory whose one run journaled the sample workflow."""
    run_dir = tmp_path / "runs" / RUN
    (run_dir / "artifacts").mkdir(parents=True)
    shutil.copy(sample / "workflow.yaml", run_dir / "artifacts" / "workflow-1.yaml")
    start = {
        "ts": "2026-12-01T10:00:00.000000Z",
        "event": "run_started",
        "run_id": RUN,
        "workflow": "atlas-build",
        "entry": "wave",
        "workflow_file": {
            "path": str(sample / "workflow.yaml"),
            "sha256": "0",
            "copy_path": "artifacts/workflow-1.yaml",
        },
    }
    (run_dir / "events.jsonl").write_text(json.dumps(start) + "\n", encoding="utf-8")
    return tmp_path / "runs"


def test_the_workflow_payload_reads_prompts_findings_routing_and_board(sample: Path, runs: Path) -> None:
    data = workflow_payload(sample / "workflow.yaml", runs, policy=sample / "policy.yaml")
    assert data["valid"] and data["workflow"]["name"] == "atlas-build" and data["now"]
    assert data["flow_order"] == ["wave", "unit", "land", "resolve", "repair", "careful-unit"]
    assert data["unreached"] == ["careful-unit"]
    assert data["workflow"]["flow_descriptions"]["unit"].startswith("One task of a unit")
    assert data["modules"]["plan"]["prompt_text"].startswith("# Plan {{task.id}}")
    places = {(i["severity"], i["flow"], i["step"], i["module"]) for i in data["issues"]}
    assert ("error", "careful-unit", "second-review", None) in places
    assert ("warning", None, None, "gate") in places
    assert sorted(o["key"] for o in data["outputs"] if o["unread"]) == ["gate.findings", "wave-review.summary"]
    high = next(t for t in data["routes"]["implement"]["tiers"] if t["tier"] == "high")
    assert [a["account"] for a in high["accounts"]] == ["seat-a", "metered"] and high["experiments"] == ["careful"]
    assert data["experiments"]["careful"]["arms"]["careful"]["flow"] == "careful-unit"
    board = data["board"]
    assert (board["provider"], board["units_by"], board["units_label_prefix"]) == ("yaml", "label", "unit:")
    assert board["intake_labels"] == ["build"]
    assert [(t["event"], t["to"]) for t in board["transitions"]] == [
        ("start", "in_progress"),
        ("success", "in_review"),
        ("landed", "done"),
        ("failure", "todo"),
        ("parked", "todo"),
    ]


def test_the_workflow_payload_of_a_run_reads_the_copy_it_journaled(runs: Path, sample: Path) -> None:
    data = workflow_payload(None, runs, RUN)
    assert data["run_id"] == RUN and data["source_path"] == str(sample / "workflow.yaml")
    assert data["source_changed"] is False and data["routes"] == {}
    (sample / "workflow.yaml").write_text("name: changed\n", encoding="utf-8")
    assert workflow_payload(None, runs, RUN)["source_changed"] is True


@pytest.mark.parametrize(
    ("workflow", "run"), [(None, None), (None, "20261201-9999-zzzz"), (Path("/no/such.yaml"), None)]
)
def test_the_workflow_payload_raises_lookup_error_without_a_workflow(
    runs: Path, workflow: Path | None, run: str | None
) -> None:
    with pytest.raises(LookupError):
        workflow_payload(workflow, runs, run)


@pytest.mark.parametrize("text", ["- a list, no mapping\n", "name: [unclosed\n"])
def test_the_workflow_payload_raises_value_error_for_a_file_that_is_no_workflow(
    runs: Path, tmp_path: Path, text: str
) -> None:
    path = tmp_path / "broken.yaml"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(ValueError, match="broken.yaml"):
        workflow_payload(path, runs)


def _serve(runs: Path, **kwargs: Any) -> Iterator[str]:
    server = make_server(runs, port=0, **kwargs)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def served(runs: Path, sample: Path) -> Iterator[str]:
    yield from _serve(runs, workflow=sample / "workflow.yaml", policy=sample / "policy.yaml")


@pytest.fixture
def served_without_workflow(runs: Path) -> Iterator[str]:
    yield from _serve(runs)


def _get(url: str) -> tuple[int, str, bytes]:
    try:
        with urllib.request.urlopen(url, timeout=10) as resp:
            return resp.status, resp.headers.get("Content-Type", ""), resp.read()
    except urllib.error.HTTPError as err:
        return err.code, err.headers.get("Content-Type", ""), err.read()


def test_the_server_serves_the_workflow_page_its_assets_and_the_workflow(served: str) -> None:
    status, kind, body = _get(served + "/workflow")
    assert status == 200 and kind.startswith("text/html") and b"/static/workflow.js" in body
    for asset, kind_prefix in (("workflow.js", "text/javascript"), ("workflow.css", "text/css")):
        status, kind, _ = _get(f"{served}/static/{asset}")
        assert status == 200 and kind.startswith(kind_prefix)
    status, _, body = _get(served + "/api/workflow")
    assert status == 200 and json.loads(body)["workflow"]["name"] == "atlas-build"
    status, _, body = _get(f"{served}/api/workflow?run={RUN}")
    assert status == 200 and json.loads(body)["run_id"] == RUN
    # a path is never a parameter: the server reads only the file the command named
    status, _, body = _get(served + "/api/workflow?path=/etc/passwd")
    assert status == 200 and json.loads(body)["workflow"]["name"] == "atlas-build"


@pytest.mark.parametrize("query", ["", "?run=../x", "?run=20261201-9999-zzzz"])
def test_the_workflow_api_answers_404_without_a_workflow(served_without_workflow: str, query: str) -> None:
    status, kind, body = _get(served_without_workflow + "/api/workflow" + query)
    assert status == 404 and kind.startswith("application/json") and json.loads(body)["error"]


def test_the_cli_refuses_a_workflow_file_that_does_not_exist(tmp_path: Path) -> None:
    result = CliRunner().invoke(app, ["--runs-dir", str(tmp_path), "--workflow", str(tmp_path / "none.yaml")])
    assert result.exit_code != 0
    assert "no workflow file" in result.output


def test_the_workflow_payload_carries_switch_fields_and_case_flows(tmp_path: Path) -> None:
    wf_path = tmp_path / "workflow.yaml"
    wf_path.write_text(
        """\
version: 1
name: switch-demo
entry: unit
tasks:
  provider: yaml
modules:
  pick:
    type: exec
    cmd: "true"
    outputs: [{name: build.path, enum: [as-written, reviewed, one-agent]}]
  plan: {type: exec, cmd: "true"}
  one: {type: exec, cmd: "true"}
  commit: {type: exec, cmd: "true"}
flows:
  unit:
    - use: pick
    - id: build
      type: switch
      by: build.path
      cases:
        one-agent: build-one
      default: build-planned
    - use: commit
  build-planned:
    - use: plan
  build-one:
    - use: one
""",
        encoding="utf-8",
    )
    data = workflow_payload(wf_path, tmp_path / "runs")
    assert data["valid"] is True
    assert data["flow_order"] == ["unit", "build-one", "build-planned"]
    assert data["unreached"] == []
    sw = next(s for s in data["workflow"]["flows"]["unit"] if s["step_id"] == "build")
    assert sw["type"] == "switch"
    assert sw["by"] == "build.path"
    assert sw["cases"] == {"one-agent": "build-one"}
    assert sw["default"] == "build-planned"
    assert "runs_for" not in sw
