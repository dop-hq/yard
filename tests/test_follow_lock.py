"""Only one `follow` of the user reads a runs directory (ADR-0008)."""

from __future__ import annotations

import fcntl
import os
import pwd
import signal
import stat
import subprocess
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from dopflow.plugin import read_wave
from follow_waves import WAVE, Playback, journals
from typer.testing import CliRunner

from dop_yard import account, follow_lock
from dop_yard.cli import app

OTHER = """
import sys, time
from pathlib import Path
from dop_yard import account, follow, follow_lock
from dop_yard.cli import app

follow_lock.LOCKS = Path(sys.argv[1])
account.whoami = lambda: ("user_1", "someone")

def look(*_):
    print("looking", flush=True)
    time.sleep(120)

follow.follow = look
app(["follow", *sys.argv[2:]])
"""


@pytest.fixture(autouse=True)
def looks(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """What a `follow` of this process asked the yard and looked at; it asks and looks at nothing real."""
    seen: list[str] = []

    def whoami() -> tuple[str, str]:
        seen.append("whoami")
        return "user_1", "someone"

    monkeypatch.setattr(account, "whoami", whoami)
    monkeypatch.setattr("dop_yard.follow.follow", lambda *_: seen.append("looked"))
    return seen


def follow(*directories: Path | str) -> Any:
    return CliRunner().invoke(app, ["follow", *[part for d in directories for part in ("--runs-dir", str(d))]])


@contextmanager
def running(*directories: Path) -> Iterator[subprocess.Popen[str]]:
    """A `dop-yard follow` in a process of its own, once it looks at its runs directories."""
    args = [part for d in directories for part in ("--runs-dir", str(d))]
    command = [sys.executable, "-c", OTHER, str(follow_lock.folder()), *args]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as process:
        try:
            assert process.stdout is not None
            while (line := process.stdout.readline()) != "looking\n":
                assert line, process.stderr.read() if process.stderr else ""
            yield process
        finally:
            process.kill()


PAUSED = """
import os, sys

real = os.ftruncate

def ftruncate(*args):
    print("locked", flush=True)
    sys.stdin.readline()
    os.ftruncate = real
    real(*args)

os.ftruncate = ftruncate
"""

WAITING = """
import fcntl

real = fcntl.flock

def flock(fd, how):
    if how == fcntl.LOCK_EX:
        print("waiting", flush=True)
    real(fd, how)

fcntl.flock = flock
"""


def runs_dir(tmp_path: Path, name: str = "runs") -> Path:
    path = tmp_path / name
    path.mkdir()
    return path


def test_a_second_follow_ends_before_the_yard_and_names_the_running_one(tmp_path: Path, looks: list[str]) -> None:
    runs = runs_dir(tmp_path)
    with running(runs) as first:
        second = follow(runs)
    assert second.exit_code == 1
    assert looks == []
    assert str(runs) in second.stderr and f"PID {first.pid}" in second.stderr
    assert f"kill {first.pid}" in second.stderr.splitlines()
    assert second.stdout == ""


def test_one_taken_directory_ends_the_whole_command(tmp_path: Path, looks: list[str]) -> None:
    free, taken, other = (runs_dir(tmp_path, name) for name in ("free", "taken", "other"))
    with running(taken):
        both = follow(free, taken, other)
        assert both.exit_code == 1 and str(taken) in both.stderr and looks == []
        assert follow(free, other).exit_code == 0  # the refused one kept nothing
    assert looks == ["whoami", "looked"]


def test_follows_on_disjoint_directories_run_side_by_side(tmp_path: Path) -> None:
    one, two = runs_dir(tmp_path, "one"), runs_dir(tmp_path, "two")
    with running(one), running(two) as second:
        assert second.poll() is None


@pytest.mark.parametrize("spelling", ["runs/", "link", "link/", "./runs", "runs/../runs"])
def test_another_spelling_of_a_directory_is_the_same_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, spelling: str
) -> None:
    runs = runs_dir(tmp_path)
    (tmp_path / "link").symlink_to(runs)
    monkeypatch.chdir(tmp_path)
    with running(runs):
        assert follow(spelling).exit_code == 1


@pytest.mark.parametrize("end", [signal.SIGKILL, signal.SIGTERM, signal.SIGINT])
def test_the_lock_ends_with_the_process(tmp_path: Path, end: signal.Signals) -> None:
    runs = runs_dir(tmp_path)
    with running(runs) as first:
        first.send_signal(end)
        first.wait(timeout=30)
        assert follow(runs).exit_code == 0
        with running(runs) as next_one:
            assert f"kill {next_one.pid}" in follow(runs).stderr.splitlines()


def fingerprint(root: Path) -> dict[str, tuple[bytes, int]]:
    return {str(p): (p.read_bytes() if p.is_file() else b"", p.stat().st_mtime_ns) for p in [root, *root.rglob("*")]}


def test_nothing_is_written_or_locked_in_a_runs_directory(tmp_path: Path) -> None:
    runs = runs_dir(tmp_path)
    playback = Playback(runs, journals())
    playback.until(playback.times[10])
    before = fingerprint(runs)
    with running(runs):
        follow(runs)
        assert fingerprint(runs) == before
        locked = [p for p in runs.rglob("*") if p.is_file()]
        for path in [runs, *locked]:  # as a run would, without waiting
            fd = os.open(path, os.O_RDONLY)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(fd)


def lock_files(runs: Path) -> list[Path]:
    with follow_lock.held([runs]):
        pass
    return sorted(follow_lock.folder().iterdir())


@pytest.mark.parametrize("text", ["", "0\n", "-1\n", "12 34\n", "1; rm -rf ~\n", "123\nkill 1\n", "9" * 40])
def test_the_kill_line_is_printed_for_a_plain_number_only(tmp_path: Path, text: str) -> None:
    runs = runs_dir(tmp_path)
    with follow_lock.held([runs]):
        for found in follow_lock.folder().iterdir():
            found.write_text(text)
        second = follow(runs)
    assert second.exit_code == 1 and "its PID is not known" in second.stderr
    assert not any(line.startswith("kill") for line in second.stderr.splitlines())


def test_a_follow_that_starts_while_another_takes_the_lock_does_not_name_an_ended_one(tmp_path: Path) -> None:
    """The first one has its lock and has not written its PID yet; the file holds that of an ended one."""
    runs = runs_dir(tmp_path)
    ended = subprocess.Popen([sys.executable, "-c", ""])
    ended.wait(timeout=30)
    for found in lock_files(runs):
        if found.name != "gate":
            found.write_text(f"{ended.pid}\n")
    args = [str(follow_lock.folder()), "--runs-dir", str(runs)]
    pipes: dict[str, Any] = {"stdin": subprocess.PIPE, "stdout": subprocess.PIPE, "stderr": subprocess.PIPE}
    with subprocess.Popen([sys.executable, "-c", PAUSED + OTHER, *args], text=True, **pipes) as first:
        try:
            assert first.stdin is not None and first.stdout is not None
            assert first.stdout.readline() == "locked\n"
            with subprocess.Popen([sys.executable, "-c", WAITING + OTHER, *args], text=True, **pipes) as second:
                try:
                    assert second.stdout is not None
                    second.stdout.readline()  # it waits for the first one, or it has ended
                    first.stdin.write("\n")
                    first.stdin.flush()
                    _, errors = second.communicate(timeout=30)
                finally:
                    second.kill()
        finally:
            first.kill()
    assert second.returncode == 1
    assert [line for line in errors.splitlines() if line.startswith("kill")] == [f"kill {first.pid}"]


def test_the_folder_and_its_files_are_the_users_own(tmp_path: Path) -> None:
    found = lock_files(runs_dir(tmp_path))
    assert stat.S_IMODE(follow_lock.folder().stat().st_mode) == 0o700
    assert [stat.S_IMODE(one.stat().st_mode) for one in found] == [0o600] * len(found)
    follow_lock.folder().chmod(0o755)
    lock_files(tmp_path / "runs")
    assert stat.S_IMODE(follow_lock.folder().stat().st_mode) == 0o700


def test_a_folder_that_is_a_symlink_is_refused(tmp_path: Path, looks: list[str]) -> None:
    elsewhere = runs_dir(tmp_path, "elsewhere")
    follow_lock.folder().parent.mkdir(parents=True, exist_ok=True)
    follow_lock.folder().symlink_to(elsewhere)
    result = follow(runs_dir(tmp_path))
    assert result.exit_code == 1 and str(follow_lock.folder()) in result.stderr and looks == []
    assert not list(elsewhere.iterdir())


def test_a_lock_file_that_is_a_symlink_is_refused(tmp_path: Path, looks: list[str]) -> None:
    runs = runs_dir(tmp_path)
    target = tmp_path / "target"
    target.write_text("keep")
    for found in lock_files(runs):
        found.unlink()
        found.symlink_to(target)
    result = follow(runs)
    assert result.exit_code == 1 and looks == []
    assert target.read_text() == "keep"


@pytest.mark.parametrize("theirs", [stat.S_ISDIR, stat.S_ISREG])
def test_a_folder_or_file_of_somebody_else_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, looks: list[str], theirs: Any
) -> None:
    runs = runs_dir(tmp_path)
    lock_files(runs)
    real = os.fstat

    def fstat(fd: int) -> os.stat_result:
        found = real(fd)
        if not theirs(found.st_mode):
            return found
        fields = list(found)
        fields[4] = os.geteuid() + 1  # st_uid
        return os.stat_result(fields)

    monkeypatch.setattr(os, "fstat", fstat)
    result = follow(runs)
    assert result.exit_code == 1 and "somebody else" in result.stderr and looks == []


def test_the_folder_does_not_come_from_the_environment() -> None:
    """A service and a shell started by hand differ in their environment, not in their folder."""
    code = "from dop_yard import follow_lock; print(follow_lock.folder())"
    found = {
        subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, check=True).stdout
        for env in ({}, {"HOME": "/nowhere", "XDG_RUNTIME_DIR": "/nowhere", "XDG_STATE_HOME": "/nowhere"})
    }
    assert len(found) == 1


def case_insensitive(monkeypatch: pytest.MonkeyPatch, spelled: Path, real: Path) -> None:
    """`spelled` is the directory `real`, as another case of its name is on such a file system."""
    stat_of = Path.stat

    def other(path: Path, **how: Any) -> os.stat_result:
        return stat_of(real if path == spelled else path, **how)

    monkeypatch.setattr(Path, "stat", other)


def reuses(monkeypatch: pytest.MonkeyPatch, path: Path, freed: os.stat_result) -> None:
    """`path` has the device and inode of a removed directory, as ext4 gives them to the next one."""
    stat_of = Path.stat

    def reused(looked: Path, **how: Any) -> os.stat_result:
        return freed if looked == path else stat_of(looked, **how)

    monkeypatch.setattr(Path, "stat", reused)


def test_two_paths_of_one_directory_are_one_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runs = runs_dir(tmp_path)
    case_insensitive(monkeypatch, tmp_path / "RUNS", runs)
    with follow_lock.held([runs]):
        assert follow(tmp_path / "RUNS").exit_code == 1


def test_one_directory_given_twice_is_read_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runs = runs_dir(tmp_path)
    case_insensitive(monkeypatch, tmp_path / "RUNS", runs)
    result = follow(runs, tmp_path / "RUNS")
    assert result.exit_code == 0, result.output
    assert result.stdout.count("following ") == 1


@pytest.mark.parametrize("there", [True, False])
def test_a_directory_made_anew_under_a_running_follow_stays_taken(tmp_path: Path, there: bool) -> None:
    runs = tmp_path / "runs"
    if there:
        runs.mkdir()
    with running(runs):
        if there:
            runs.rename(tmp_path / "old")
        runs.mkdir()
        assert follow(runs).exit_code == 1


@pytest.mark.parametrize("spelling", ["runs", "RUNS"])
def test_a_follow_that_ends_while_its_pid_is_read_leaves_the_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, looks: list[str], spelling: str
) -> None:
    """`RUNS` is taken by the lock of the device and inode alone, `runs` by that of the path first."""
    runs = runs_dir(tmp_path)
    case_insensitive(monkeypatch, tmp_path / "RUNS", runs)
    read = os.pread
    with running(runs) as first:

        def pread(fd: int, size: int, offset: int) -> bytes:
            first.kill()
            first.wait(timeout=30)
            return read(fd, size, offset)

        monkeypatch.setattr(os, "pread", pread)
        second = follow(tmp_path / spelling)
    assert first.returncode is not None
    assert second.exit_code == 0, second.stderr
    assert "kill" not in second.stderr and looks == ["whoami", "looked"]


def test_a_refused_follow_keeps_no_lock_once_another_may_take_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    free, taken = runs_dir(tmp_path, "free"), runs_dir(tmp_path, "taken")
    close = os.close
    others: list[Any] = []

    def closing(fd: int) -> None:
        gate = os.readlink(f"/proc/self/fd/{fd}") == str(follow_lock.folder() / "gate")
        close(fd)
        if gate:  # the next follow takes its locks from here on
            monkeypatch.setattr(os, "close", close)
            others.append(follow(free))

    with running(taken):
        monkeypatch.setattr(os, "close", closing)
        refused = follow(free, taken)
    assert refused.exit_code == 1 and str(taken) in refused.stderr
    assert [other.exit_code for other in others] == [0], others[0].stderr


def test_each_of_several_directories_is_taken_under_its_other_paths(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    one, two = runs_dir(tmp_path, "one"), runs_dir(tmp_path, "two")
    case_insensitive(monkeypatch, tmp_path / "ONE", one)
    case_insensitive(monkeypatch, tmp_path / "TWO", two)
    with follow_lock.held([one, two]):
        assert follow(tmp_path / "ONE").exit_code == 1
        assert follow(tmp_path / "TWO").exit_code == 1


def waves_read(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Path, str]]:
    """Each runs directory that a `follow` of this process reads, with the wave it finds there."""
    read: list[tuple[Path, str]] = []

    def look(follower: Any, *_: Any) -> None:
        for source in follower.sources:
            wave = read_wave(source.runs_dir)
            assert wave is not None
            read.append((source.runs_dir, wave.wave.run_id))

    monkeypatch.setattr("dop_yard.follow.follow", look)
    return read


@pytest.mark.parametrize("made_anew", [False, True])
def test_a_moved_runs_directory_is_followed_at_its_new_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, made_anew: bool
) -> None:
    old, new = runs_dir(tmp_path, "old"), tmp_path / "new"
    stays = runs_dir(tmp_path, "stays")
    playback = Playback(old, journals())
    playback.until(playback.times[10])
    with running(stays, old) as first:
        old.rename(new)
        if made_anew:
            old.mkdir()
        before = fingerprint(new)
        read = waves_read(monkeypatch)
        second = follow(new)
        assert second.exit_code == 0, second.output
        assert read == [(new, WAVE)]
        assert fingerprint(new) == before
        with running(new) as next_one:
            third = follow(new)
            assert third.exit_code == 1 and f"kill {next_one.pid}" in third.stderr.splitlines()
        assert first.poll() is None
        assert f"kill {first.pid}" in follow(stays).stderr.splitlines()


def test_a_new_directory_with_the_inode_of_a_removed_one_is_followed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old, new = runs_dir(tmp_path, "old"), runs_dir(tmp_path, "new")
    freed = old.stat()
    with running(old) as first:
        old.rmdir()
        reuses(monkeypatch, new, freed)
        second = follow(new)
        assert second.exit_code == 0, second.output
        assert first.poll() is None


def test_a_directory_moved_and_linked_back_stays_taken(tmp_path: Path) -> None:
    old, new = runs_dir(tmp_path, "old"), tmp_path / "new"
    with running(old) as first:
        old.rename(new)
        old.symlink_to(new)
        second = follow(new)
    assert second.exit_code == 1 and f"kill {first.pid}" in second.stderr.splitlines()


@pytest.mark.parametrize("record", ["123", "123\n", "123\n/gone", "123\n\0", "123\ngone\0", "", "123\nkill 1\n"])
def test_a_directory_stays_taken_when_no_path_can_be_read_from_the_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, looks: list[str], record: str
) -> None:
    """As a `follow` of an earlier version writes it, or one whose write was cut short."""
    runs = runs_dir(tmp_path)
    case_insensitive(monkeypatch, tmp_path / "RUNS", runs)
    with follow_lock.held([runs]):
        for found in follow_lock.folder().iterdir():
            found.write_text(record)
        second = follow(tmp_path / "RUNS")
    assert second.exit_code == 1 and looks == []
    kills = [line for line in second.stderr.splitlines() if line.startswith("kill")]
    assert kills == (["kill 123"] if record in ("123", "123\n") else [])


def test_a_directory_stays_taken_when_the_recorded_path_cannot_be_looked_at(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, looks: list[str]
) -> None:
    runs = runs_dir(tmp_path)
    case_insensitive(monkeypatch, tmp_path / "RUNS", runs)
    stat_of = Path.stat

    def denied(path: Path, **how: Any) -> os.stat_result:
        if path == runs:
            raise PermissionError(13, "Permission denied")
        return stat_of(path, **how)

    with follow_lock.held([runs]):
        monkeypatch.setattr(Path, "stat", denied)
        second = follow(tmp_path / "RUNS")
    assert second.exit_code == 1 and looks == []


def test_the_recorded_path_adds_nothing_to_the_message(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runs = runs_dir(tmp_path, "runs\nkill 1")
    case_insensitive(monkeypatch, tmp_path / "RUNS", runs)
    with follow_lock.held([runs]):
        second = follow(tmp_path / "RUNS")
    assert second.exit_code == 1
    assert second.stderr.splitlines() == [
        f"dop-yard: another follow reads {tmp_path / 'RUNS'} already, PID {os.getpid()}; end it with:",
        f"kill {os.getpid()}",
    ]


def test_no_follow_reads_a_lock_file_while_another_writes_it(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Between its lock and its write, a file still holds the path of the last holder."""
    runs = runs_dir(tmp_path)
    write = os.pwrite
    guarded: list[bool] = []

    def pwrite(fd: int, data: bytes, offset: int) -> int:
        with (follow_lock.folder() / "gate").open("rb") as gate:
            try:
                fcntl.flock(gate, fcntl.LOCK_EX | fcntl.LOCK_NB)
                guarded.append(False)
            except BlockingIOError:
                guarded.append(True)
        return write(fd, data, offset)

    monkeypatch.setattr(os, "pwrite", pwrite)
    with follow_lock.held([runs]):
        assert guarded == [True, True]
        with (follow_lock.folder() / "gate").open("rb") as gate:
            fcntl.flock(gate, fcntl.LOCK_EX | fcntl.LOCK_NB)  # free again while the follow runs


def test_follow_reads_the_directory_it_locked_when_a_symlink_moves(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second = runs_dir(tmp_path, "a"), runs_dir(tmp_path, "b")
    link = tmp_path / "link"
    link.symlink_to(first)
    read: list[Path] = []

    def look(follower: Any, *_: Any) -> None:
        link.unlink()
        link.symlink_to(second)
        read.extend(source.runs_dir for source in follower.sources)

    monkeypatch.setattr("dop_yard.follow.follow", look)
    assert follow(link).exit_code == 0
    assert read == [first]


def test_a_user_without_a_passwd_entry_is_refused_by_follow_alone() -> None:
    code = """
import pwd

def unknown(uid):
    raise KeyError(uid)

pwd.getpwuid = unknown
from dop_yard.cli import app

try:
    app(["--version"])
except SystemExit as end:
    assert not end.code
from dop_yard import follow_lock

try:
    with follow_lock.held([]):
        pass
except follow_lock.LockError as exc:
    print("refused:", exc)
"""
    found = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    assert found.returncode == 0, found.stderr
    assert "refused: " in found.stdout


def test_follow_names_a_missing_home_on_one_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, looks: list[str]
) -> None:
    def unknown(uid: int) -> None:
        raise KeyError(uid)

    monkeypatch.setattr(follow_lock, "LOCKS", None)
    monkeypatch.setattr(pwd, "getpwuid", unknown)
    result = follow(runs_dir(tmp_path))
    assert result.exit_code == 1 and result.stderr.startswith("dop-yard: ") and looks == []
