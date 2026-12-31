"""No test takes a lock beside the user's `follow`, wherever its file lies (ADR-0008).

pytest loads this plugin by its entry point, so it holds for a test file outside `tests/` or outside
the repository too, where pytest reads neither a `conftest.py` nor the settings of `pyproject.toml`.
"""

from __future__ import annotations

import tempfile
from pathlib import Path

import pytest

from dop_yard import follow_lock


def pytest_configure(config: pytest.Config) -> None:
    """A temporary folder before any test file is imported, and for fixtures of a wider scope."""
    folder = tempfile.TemporaryDirectory(prefix="dop-yard-locks-")
    patch = pytest.MonkeyPatch()
    patch.setattr(follow_lock, "LOCKS", Path(folder.name).resolve() / "follow")
    config.add_cleanup(folder.cleanup)
    config.add_cleanup(patch.undo)


@pytest.fixture(autouse=True)
def own_locks(monkeypatch: pytest.MonkeyPatch, tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A folder of its own for each test."""
    path = tmp_path_factory.mktemp("state") / "follow"
    monkeypatch.setattr(follow_lock, "LOCKS", path)
    return path
