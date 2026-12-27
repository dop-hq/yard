"""Only one `follow` of the user reads a runs directory (ADR-0008).

Each runs directory has a file for its resolved path and, once it exists, one for its device and
inode in `folder()`, a folder of the user's own. A `follow` holds an exclusive `flock` on them as long
as it lives, so the lock ends with the process however it ends.
The file holds the PID of the last holder, a hint to name it: the lock alone says whether one runs.
Nothing is opened or written in a runs directory, so no run sees the lock.
"""

from __future__ import annotations

import fcntl
import hashlib
import os
import pwd
import re
import stat
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

LOCKS: Path | None = None  # in the place of the folder in the user's home
_PID = re.compile(rb"([1-9][0-9]{0,9})\n?")


class LockError(Exception):
    """No lock: another `follow` holds it, or the folder or a file in it cannot be trusted."""


def _shown(path: Path) -> str:
    """`path` on one line, without what would steer the terminal."""
    text = str(path)
    return text if text.isprintable() else repr(text)


def folder() -> Path:
    """Where the locks lie. The home comes from the password database, not from HOME or XDG_*, since a
    service and a shell must find the same folder. It is looked up here, so only `follow` needs it."""
    if LOCKS is not None:
        return LOCKS
    try:
        home = pwd.getpwuid(os.geteuid()).pw_dir
    except KeyError:
        raise LockError(f"no home for uid {os.geteuid()} in the user database; follow takes no lock") from None
    return Path(home) / ".local" / "state" / "dop-yard" / "follow"


def identity(runs_dir: Path) -> tuple[int, int] | Path:
    """What tells one directory from another: its device and inode, which every spelling of it shares
    also on a case-insensitive file system, else, while it does not exist or cannot be looked at, its resolved path."""
    try:
        found = runs_dir.stat()
    except OSError:  # not there, or not to be looked at
        return runs_dir.resolve()
    return found.st_dev, found.st_ino


def _names(runs_dir: Path) -> list[str]:
    """The files that lock `runs_dir`: one for its path, which holds when it is made anew or does not
    exist yet, and one for the directory that is there, which holds under another path of it."""
    keys = [os.fsencode(runs_dir.resolve())]
    if isinstance(found := identity(runs_dir), tuple):
        keys.append(f"inode {found[0]} {found[1]}".encode())
    return [hashlib.sha256(key).hexdigest() for key in keys]


def _own(fd: int, path: Path) -> None:
    if os.fstat(fd).st_uid != os.geteuid():
        raise LockError(f"{_shown(path)} belongs to somebody else; follow takes no lock there")


def _open(locks: Path) -> int:
    """The folder of the locks, open: a directory of the user's own with mode 0700, and no symlink."""
    locks.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(locks, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        _own(fd, locks)
        os.fchmod(fd, 0o700)
    except BaseException:
        os.close(fd)
        raise
    return fd


def _taken(runs_dir: Path, fd: int) -> LockError:
    found = _PID.fullmatch(os.pread(fd, 32, 0))
    if found is None:
        return LockError(f"another follow reads {_shown(runs_dir)} already; its PID is not known")
    pid = found[1].decode()
    return LockError(f"another follow reads {_shown(runs_dir)} already, PID {pid}; end it with:\nkill {pid}")


def _lock(locks: Path, parent: int, name: str, runs_dir: Path) -> int:
    """The file `name` of the folder, open and locked, with the PID of this process in it."""
    # O_NONBLOCK: a FIFO in the place of the file is refused below, not waited for
    flags = os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(name, flags, 0o600, dir_fd=parent)
    try:
        _own(fd, locks / name)
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise LockError(f"{_shown(locks / name)} is no file; follow takes no lock there")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise _taken(runs_dir, fd) from None
        os.ftruncate(fd, 0)
        os.pwrite(fd, f"{os.getpid()}\n".encode(), 0)
    except BaseException:
        os.close(fd)
        raise
    return fd


@contextmanager
def held(runs_dirs: list[Path]) -> Iterator[None]:
    """Hold the locks of all of `runs_dirs`, or of none.

    Raises:
        LockError: another process holds one of them, or a lock cannot be taken safely.
    """
    locks = folder()
    locked: list[int] = []
    try:
        try:
            # one order for all, so of two that start at once on the same directories one gets them
            names = sorted({name: d for d in runs_dirs for name in _names(d)}.items())
            parent = _open(locks)
            try:
                for name, runs_dir in names:
                    locked.append(_lock(locks, parent, name, runs_dir))
            finally:
                os.close(parent)
        except OSError as exc:
            raise LockError(f"no lock in {_shown(locks)}: {exc}") from exc
        yield
    finally:
        for fd in locked:
            os.close(fd)
