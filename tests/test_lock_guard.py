"""Every test that pytest runs from this repository takes its `follow` locks in a temporary folder."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[1]

# it only asks where the folder is, so it touches nothing when the safeguard is missing
STRAY = """
import tempfile
from pathlib import Path

from dop_yard import follow_lock

at_import = follow_lock.folder()

def test_the_folder_is_temporary():
    for folder in (at_import, follow_lock.folder()):
        assert folder.is_relative_to(Path(tempfile.gettempdir()).resolve()), folder
        assert ".local" not in folder.parts, folder
"""


@pytest.mark.parametrize("config", [[], ["-c", "pyproject.toml", "--rootdir=."]])
def test_a_test_file_outside_tests_gets_a_temporary_lock_folder(tmp_path: Path, config: list[str]) -> None:
    stray = tmp_path / "test_stray.py"
    stray.write_text(STRAY)
    command = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", *config, str(stray)]
    found = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=60)
    assert found.returncode == 0, found.stdout + found.stderr
    assert "1 passed" in found.stdout
