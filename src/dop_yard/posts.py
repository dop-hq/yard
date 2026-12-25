"""What a post to X may hold (ADR-0004). A post is public, so a draft with something private is refused."""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from datetime import datetime
from enum import StrEnum
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from dop_yard.credentials import CREDENTIAL_NAME
from dop_yard.details import Scrubber

_URL = re.compile(r"https?://\S+")
# what of an evaluation's `summary` may leave the machine; `figureFields` of the yard names the same
FIGURES = (
    "runs",
    "tasks",
    "run_seconds_sum",
    "tokens_total",
    "tokens_cache_share",
    "criteria_checked_total",
    "findings_left_open_at_end",
    "resumes",
    "denials",
    "limit_waits",
)


class Kind(StrEnum):
    WAVE = "wave"
    LEARNING = "learning"
    FEATURE = "feature"


def hidden_names(path: Path) -> list[str]:
    """The names of the operator's list, one a line: what a post may never name."""
    try:
        return path.read_text(encoding="utf-8").split("\n")
    except FileNotFoundError:
        return []


def private(text: str, names: Iterable[str]) -> str | None:
    """What in `text` may not be public, such as `paths`; None when the patterns find nothing.

    A web address counts like any text, except that its path is not taken for one of this machine."""
    words = list(names)
    whole, outside = Scrubber(words), Scrubber(words)
    whole(text)
    outside(_URL.sub(" ", text))
    found = {kind for kind, count in whole.counts.items() if count and kind != "paths"}
    if outside.counts["paths"]:
        found.add("paths")
    if any(_signs_in(url) for url in _URL.findall(text)):
        found.add("keys")
    return ", ".join(sorted(found)) or None


def _signs_in(url: str) -> bool:
    """Whether a web address carries what opens something: a user, or a parameter named like a credential."""
    try:
        parts = urlsplit(url)
        return "@" in parts.netloc or bool(CREDENTIAL_NAME.search(f"{parts.query}#{parts.fragment}"))
    except ValueError:
        return True  # an address nobody can read is not vouched for


def figures(evaluation: Mapping[str, Any]) -> dict[str, float]:
    """The named figures of an evaluation's `summary`; every other field stays behind."""
    summary = evaluation.get("summary")
    if not isinstance(summary, Mapping):
        raise ValueError("the file holds no `summary`")
    found = {name: summary[name] for name in FIGURES if isinstance(summary.get(name), int | float)}
    # `run_seconds_sum` adds up runs that overlap; the time that passed is between start and end
    try:
        start, end = (datetime.fromisoformat(summary[key]) for key in ("first_start", "last_end"))
        found["wall_seconds"] = (end - start).total_seconds()
    except (KeyError, TypeError, ValueError):
        pass
    rounds = summary.get("review_rounds_histogram")
    if isinstance(rounds, Mapping):
        found["review_rounds"] = sum(int(many) * count for many, count in rounds.items())
    return found


def _many(count: int, what: str) -> str:
    return f"{count} {what}{'' if count == 1 else 's'}"


def wave_text(report: Mapping[str, Any]) -> str | None:
    """The draft for a landed wave, from the figures of its `dop report` data; None for one without tasks."""
    # `sum` adds the wave run to its unit runs, so the wave's own duration is the one that passed
    total = report.get("sum") or {}
    done = sum(t.get("outcome") == "completed" for unit in report.get("unit_runs", []) for t in unit.get("tasks", []))
    if not done:
        return None
    facts = [_many(done, "task"), f"{round(report.get('duration_ms', 0) / 60_000)} minutes"]
    facts.append(_many(total.get("review_rounds", 0), "review round"))
    if total.get("cost_usd_estimated"):
        facts.append(f"~${total['cost_usd_estimated']:.2f} estimated")
    return f"A dopflow wave landed: {', '.join(facts)}."
