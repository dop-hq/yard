"""Only one `follow` of the user reads a runs directory (ADR-0008).

Each runs directory has a file for its resolved path and, once it exists, one for its device and
inode in `folder()`, a folder of the user's own. A `follow` holds an exclusive `flock` on them as long
as it lives, so the lock ends with the process however it ends.
The file holds the PID of the last holder, a hint to name it: the lock alone says whether one runs.
The file for a device and inode also holds the path that the holder reads: when that path is not the
directory any more, moved or removed with its inode used again, the holder does not read it.
The file `gate` is locked while a `follow` takes its locks, so none reads a file that another writes.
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
# the PID, then in the file of a device and inode the path its holder reads, whole only with its NUL
_RECORD = re.compile(rb"([1-9][0-9]{0,9})(?:\n(?:(/[^\0]*)\0)?)?")
_READ = 8192  # bytes of a file: the PID and the longest path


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


def _name(key: bytes) -> str:
    return hashlib.sha256(key).hexdigest()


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


def _file(locks: Path, parent: int, name: str) -> int:
    """The file `name` of the folder, open: a regular file of the user's own, and no symlink."""
    # O_NONBLOCK: a FIFO in the place of the file is refused below, not waited for
    flags = os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(name, flags, 0o600, dir_fd=parent)
    try:
        _own(fd, locks / name)
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise LockError(f"{_shown(locks / name)} is no file; follow takes no lock there")
    except BaseException:
        os.close(fd)
        raise
    return fd


def _taken(runs_dir: Path, pid: bytes | None) -> LockError:
    if pid is None:
        return LockError(f"another follow reads {_shown(runs_dir)} already; its PID is not known")
    number = pid.decode()
    return LockError(f"another follow reads {_shown(runs_dir)} already, PID {number}; end it with:\nkill {number}")


def _left(recorded: bytes | None, there: tuple[int, int]) -> bool:
    """Whether the path that a holder reads is known not to be the directory `there`."""
    if recorded is None:
        return False
    try:
        found = Path(os.fsdecode(recorded)).stat()
    except (FileNotFoundError, NotADirectoryError):
        return True
    except OSError:  # it may still be the directory
        return False
    return (found.st_dev, found.st_ino) != there


def _free(fd: int) -> bool:
    """Lock the file `fd` unless another process holds it."""
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def _lock(locks: Path, parent: int, name: str, runs_dir: Path, there: tuple[int, int] | None = None) -> int | None:
    """The file `name` of the folder, open and locked, with the PID of this process in it.

    `there` is the device and inode that the file stands for, if it does; the file then holds the path
    of `runs_dir` too. None when the holder of such a lock reads another directory, so not this one.
    """
    fd = _file(locks, parent, name)
    try:
        if not _free(fd):
            found = _RECORD.fullmatch(os.pread(fd, _READ, 0))
            left = there is not None and found is not None and _left(found[2], there)
            if not _free(fd):  # else its holder ended meanwhile, and no `kill` line is left to print
                if left:
                    os.close(fd)
                    return None
                raise _taken(runs_dir, found and found[1])
        record = f"{os.getpid()}\n".encode()
        if there is not None:
            record += os.fsencode(runs_dir.resolve()) + b"\0"
        os.ftruncate(fd, 0)
        os.pwrite(fd, record, 0)
    except BaseException:
        os.close(fd)
        raise
    return fd


@contextmanager
def held(runs_dirs: list[Path]) -> Iterator[None]:
    """Hold the locks of all of `runs_dirs`, or of none.

    Each directory has a lock for its path, which holds when it is made anew or does not exist yet, and
    one for the directory that is there, which holds under another path of it. The second is left out
    when its holder reads another directory.

    Raises:
        LockError: another process holds one of them, or a lock cannot be taken safely.
    """
    locks = folder()
    locked: list[int] = []
    try:
        try:
            paths = {_name(os.fsencode(d.resolve())): d for d in runs_dirs}
            inodes = {
                _name(f"inode {there[0]} {there[1]}".encode()): (d, there)
                for d in runs_dirs
                if isinstance(there := identity(d), tuple)
            }
            parent = _open(locks)
            try:
                gate = _file(locks, parent, "gate")
                try:
                    fcntl.flock(gate, fcntl.LOCK_EX)  # one follow at a time takes its locks
                    wanted: list[tuple[str, Path, tuple[int, int] | None]] = [(n, d, None) for n, d in paths.items()]
                    wanted += [(n, d, found) for n, (d, found) in inodes.items()]
                    for name, runs_dir, inode in wanted:
                        if (fd := _lock(locks, parent, name, runs_dir, inode)) is not None:
                            locked.append(fd)
                except BaseException:
                    while locked:  # before the gate opens, so the next follow finds them free
                        os.close(locked.pop())
                    raise
                finally:
                    os.close(gate)
            finally:
                os.close(parent)
        except OSError as exc:
            raise LockError(f"no lock in {_shown(locks)}: {exc}") from exc
        yield
    finally:
        for fd in locked:
            os.close(fd)
