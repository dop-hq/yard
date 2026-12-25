"""`dop-yard post add`: what goes to the yard, and what never does."""

from __future__ import annotations

from typing import Any

import pytest
from typer.testing import CliRunner

from dop_yard import account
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
    assert "approve it at https://yard.example/" in done.output


def test_local_sends_nothing(drafts: list[dict[str, Any]]) -> None:
    done = run(app, ["post", "add", "--local"], input="see https://github.com/dop-hq/flow")
    assert done.output == "see https://github.com/dop-hq/flow\n"
    assert not drafts


@pytest.mark.parametrize(
    "text", ["it failed in /home/somebody/repo", "mail me@example.org", "token ghp_abcdefgh123456"]
)
def test_private_text_is_refused(drafts: list[dict[str, Any]], text: str) -> None:
    assert run(app, ["post", "add"], input=text).exit_code == 2
    assert not drafts
