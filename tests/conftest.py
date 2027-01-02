"""No test reads the settings of the machine's user; `lock_guard` keeps its locks from the user's `follow`."""

from __future__ import annotations

from pathlib import Path

import pytest

from dop_yard import settings


@pytest.fixture(autouse=True)
def no_settings(monkeypatch: pytest.MonkeyPatch, tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("config") / "yard.toml"
    monkeypatch.setattr(settings, "SETTINGS", path)
    monkeypatch.setenv("NO_COLOR", "1")
    monkeypatch.setenv("TERM", "dumb")
    monkeypatch.delenv("FORCE_COLOR", raising=False)
    return path
