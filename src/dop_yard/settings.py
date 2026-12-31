"""The defaults of `follow` and `push` in a local file the operator writes; dop-yard only reads it.

    runs = ["~/projects/toy/.dopflow/runs"]   # the runs directories to read
    details = ["~/projects/toy"]              # whose waves go with their content; or true, or false
    hide = ["acme"]                           # names that never leave the machine

An option of the command line wins over it, and `--hide` adds to `hide`.
"""

from __future__ import annotations

import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SETTINGS = Path.home() / ".config" / "dop" / "yard.toml"
_KEYS = ("runs", "details", "hide")


@dataclass(frozen=True)
class Settings:
    runs: tuple[Path, ...] = ()
    details: bool | tuple[Path, ...] = False
    hide: tuple[str, ...] = ()

    def content(self, runs_dir: Path) -> bool:
        """Whether the waves of `runs_dir` go with the content of their attempts. A named directory,
        such as a repository, stands for the runs directories inside it and for no other."""
        if isinstance(self.details, bool):
            return self.details
        inside = runs_dir.resolve()
        return any(inside.is_relative_to(named.resolve()) for named in self.details)


def _words(key: str, value: Any) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(item, str) and item.strip() for item in value):
        raise ValueError(f"`{key}` is no list of texts")
    return tuple(value)


def _paths(key: str, value: Any) -> tuple[Path, ...]:
    paths = tuple(Path(item).expanduser() for item in _words(key, value))
    if relative := next((path for path in paths if not path.is_absolute()), None):
        raise ValueError(f"`{key}` names {relative}, which is no absolute path")
    return paths


def load(path: Path | None = None) -> Settings:
    """The settings in `path`, by default `SETTINGS`; none of them without the file.

    Raises:
        ValueError: the file cannot be read, is no TOML, or holds a key or value it may not. A typing
            error in `hide` or `details` must not send what was meant to stay.
    """
    path = SETTINGS if path is None else path
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return Settings()
    except (OSError, ValueError) as exc:
        raise ValueError(f"{path}: {exc}") from exc
    try:
        if unknown := sorted(set(data) - set(_KEYS)):
            raise ValueError(f"unknown key `{unknown[0]}`; it may hold {', '.join(f'`{key}`' for key in _KEYS)}")
        details = data.get("details", False)
        return Settings(
            runs=_paths("runs", data.get("runs", [])),
            details=details if isinstance(details, bool) else _paths("details", details),
            hide=_words("hide", data.get("hide", [])),
        )
    except ValueError as exc:
        raise ValueError(f"{path}: {exc}") from exc
