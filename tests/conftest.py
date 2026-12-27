"""No test reads the settings of the machine's user, or takes a lock beside the user's `follow`."""

from __future__ import annotations

from pathlib import Path

import pytest

from dop_yard import follow_lock, settings


@pytest.fixture(autouse=True)
def no_settings(monkeypatch: pytest.MonkeyPatch, tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("config") / "yard.toml"
    monkeypatch.setattr(settings, "SETTINGS", path)
    return path


@pytest.fixture(autouse=True)
def own_locks(monkeypatch: pytest.MonkeyPatch, tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("state") / "follow"
    monkeypatch.setattr(follow_lock, "LOCKS", path)
    return path
