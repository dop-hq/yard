"""`dop-yard post add`: what goes to the yard, and what never does."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import pytest
from dopflow.plugin import RoundEnded
from typer.testing import CliRunner

from dop_yard import account, cli, notifier
from dop_yard.cli import app

run = CliRunner().invoke


@pytest.fixture
def drafts(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    monkeypatch.setattr(account, "signed_in", lambda: ("https://yard.example", "token"))

    def call(yard: str, kind: str, path: str, args: dict[str, Any], token: str) -> dict[str, Any]:
        kept.append(args)
        return {"state": "draft", "changed": True}

    monkeypatch.setattr(account, "call", call)
    return kept


def test_a_draft_goes_to_the_yard_with_its_key(drafts: list[dict[str, Any]]) -> None:
    done = run(app, ["post", "add", "--kind", "wave", "--key", "wave:1"], input="3 tasks landed\n")
    assert done.exit_code == 0, done.output
    assert drafts == [{"key": "wave:1", "kind": "wave", "text": "3 tasks landed"}]
    assert "see it at https://yard.example/?view=posts" in done.output


def test_local_sends_nothing(drafts: list[dict[str, Any]]) -> None:
    done = run(app, ["post", "add", "--local"], input="see https://github.com/dop-hq/flow")
    assert done.output == "see https://github.com/dop-hq/flow\n"
    assert not drafts


@pytest.mark.parametrize(
    "text",
    [
        "it failed in /home/somebody/repo",
        "mail me@example.org",
        "token ghp_abcdefgh123456",
        "https://x.example/?k=ghp_abcdefgh123456",
        "https://somebody:hunter2@x.example/",
        "https://x.example/cb?access_token=abc",
        "http://192.168.1.20/admin",
    ],
)
def test_private_text_is_refused(drafts: list[dict[str, Any]], text: str) -> None:
    assert run(app, ["post", "add"], input=text).exit_code == 2
    assert not drafts


def test_of_an_evaluation_only_named_figures_leave(drafts: list[dict[str, Any]], tmp_path: Path) -> None:
    file = tmp_path / "2026-12-22-wave-19.json"
    summary = {"tasks": 3, "review_rounds_histogram": {"1": 2, "2": 1}, "workflows": ["x"], "cost_total_usd": 1}
    file.write_text(json.dumps({"summary": summary, "pushes": ["/home/somebody/repo"]}))
    done = run(app, ["post", "evaluation", str(file)], input="check the push first")
    assert done.exit_code == 0, done.output
    figures = {"tasks": 3, "review_rounds": 4}
    assert drafts == [{"name": file.stem, "figures": figures, "learnings": "check the push first"}]


class Process:
    """Stands in for the started command and keeps what it was given."""

    started: list[tuple[list[str], io.BytesIO]] = []

    def __init__(self, command: list[str], **_: Any) -> None:
        self.stdin = io.BytesIO()
        self.stdin.close = lambda: None  # type: ignore[method-assign]
        Process.started.append((command, self.stdin))


@pytest.mark.parametrize(("landed", "started"), [(True, 1), (False, 0)])
def test_only_a_landed_wave_leaves_a_draft(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, landed: bool, started: int
) -> None:
    Process.started = []
    monkeypatch.setattr("subprocess.Popen", Process)
    monkeypatch.setattr(notifier, "LOG", tmp_path / "post.log")
    report = {
        "duration_ms": 600_000,
        "unit_runs": [{"tasks": [{"outcome": "completed"}]}, {"tasks": [{"outcome": "failed"}]}],
        "sum": {"tasks": 2, "duration_ms": 1_100_000, "review_rounds": 2, "cost_usd_estimated": 1.5},
    }
    notifier.PostNotifier().notify(RoundEnded(round_id="r1", ok=True, landed=landed, report=report))
    assert len(Process.started) == started
    for command, stdin in Process.started:
        assert command[1] == "-P" and command[-1] == "wave:r1"
        assert stdin.getvalue() == b"A dopflow wave landed: 1 task, 10 minutes, 2 review rounds, ~$1.50 estimated."


def test_a_name_of_the_list_is_refused(
    drafts: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    (tmp_path / "hide").write_text("Nightjar\n")
    monkeypatch.setattr(cli, "HIDDEN", tmp_path / "hide")
    assert run(app, ["post", "add"], input="the nightjar build failed").exit_code == 2
    assert run(app, ["post", "add", "--hide", "heron"], input="Heron landed").exit_code == 2
    assert not drafts
