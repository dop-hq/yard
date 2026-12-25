"""What a post to X may hold (ADR-0004). A post is public, so a draft with something private is refused."""

from __future__ import annotations

import re
from collections.abc import Iterable
from enum import StrEnum

from dop_yard.details import Scrubber

_URL = re.compile(r"https://\S+")


class Kind(StrEnum):
    WAVE = "wave"
    LEARNING = "learning"
    FEATURE = "feature"


def private(text: str, names: Iterable[str]) -> str | None:
    """What in `text` may not be public, such as `paths`; None when the patterns find nothing.

    Web addresses are left to the operator: a post links to them on purpose."""
    scrub = Scrubber(names)
    scrub(_URL.sub("", text))
    return ", ".join(sorted(kind for kind, count in scrub.counts.items() if count)) or None
