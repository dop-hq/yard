"""The content of a wave's attempts for a public demo: prompts, outputs and sessions (ADR-0002, H7).

Unlike the recording's metadata this is free text, so no allowlist can vouch for it. `details` takes
out what a pattern recognises (paths, addresses, keys, the names it is told) and counts it; whether
the rest may be public is for the operator to read and decide.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

from dopflow.plugin import AttemptRead, WaveRead, read_attempt_log, read_attempt_prompt

INPUT_CHARS = 12_000
TEXT_CHARS = 4_000
OUTPUTS = 12
ATTEMPT_BYTES = 90_000
WAVE_BYTES = 6_000_000

_ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)")
_PART = r"[^/\s\"'`<>|;,()\[\]{}:\\]+"
_HOME = re.compile(rf"/(?:home|Users)/{_PART}|(?<!\w)/root(?=/|\b)")
_PATH = re.compile(rf"(?:(?<!\w)~|/(?:home|Users)|(?<![\w.])/(?:root|mnt|tmp|var|private|opt|srv))(?:/{_PART})+/?")
_WINDOWS = re.compile(r"\b[A-Za-z]:(?:\\{1,2}[^\s\"'`<>|;,()\\]+)+")
_SLUG = re.compile(r"-(?:home|Users)-[\w.-]+")  # a path as a harness writes it into a folder name
_ADDRESS = re.compile(r"(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_IP = re.compile(r"\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b)\d{1,3}(?:\.\d{1,3}){3}\b")
_KEYS = (
    re.compile(r"-----BEGIN [A-Z ]*KEY-----.*?(?:-----END [A-Z ]*KEY-----|\Z)", re.DOTALL),
    re.compile(r"\b(?:sk|pk|rk|ghp|gho|ghs|ghu|glpat|xox[a-z]|AKIA|AIza|eyJ|github_pat)[-_\w.]{8,}"),
    re.compile(r"\b[0-9a-fA-F]{32,}\b|\b(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{32,}\b"),
    re.compile(r"(?i)\bbearer\s+[\w.~+/=-]{8,}"),
    re.compile(r"(?i)(?<=://)[^\s/:@]+:[^\s/@]+(?=@)"),  # user and password in a URL
    re.compile(
        r"(?i)\b[\w-]{0,40}(?:password|passwd|secret|token|api[_-]?key|dsn)\b[\"']?\s*[=:]\s*[\"']?[^\s\"',}]{6,}"
    ),
)


class Scrubber:
    """Replaces what may not be public in a text and counts it by kind in `counts`."""

    def __init__(self, names: Iterable[str]) -> None:
        self.counts: Counter[str] = Counter()
        words = sorted({name for name in names if len(name) >= 3}, key=len, reverse=True)
        self._names = re.compile("|".join(map(re.escape, words)), re.IGNORECASE) if words else None

    def _sub(self, kind: str, pattern: re.Pattern[str], to: str | Callable[[re.Match[str]], str], text: str) -> str:
        text, n = pattern.subn(to, text)
        self.counts[kind] += n
        return text

    def __call__(self, text: str) -> str:
        text = "".join(c for c in _ANSI.sub("", text) if c in "\n\t" or c.isprintable())
        text = self._sub("paths", _PATH, _shorten, text)
        text = self._sub("paths", _WINDOWS, "[path]", text)
        text = self._sub("paths", _SLUG, "[path]", text)
        for pattern in _KEYS:
            text = self._sub("keys", pattern, "[key]", text)
        text = self._sub("addresses", _ADDRESS, "[address]", text)
        text = self._sub("addresses", _IP, "[host]", text)
        if self._names is not None:
            text = self._sub("names", self._names, "[name]", text)
        return text


def _shorten(path: re.Match[str]) -> str:
    """The last part of a path; nothing of one that ends at a home directory."""
    text = path.group().rstrip("/")
    return "~" if _HOME.fullmatch(text) else f"…/{text.rsplit('/', 1)[-1]}"


def _cut(text: str, limit: int = TEXT_CHARS, tail: bool = False) -> str:
    if len(text) <= limit:
        return text
    left = f"[{len(text) - limit} characters left out]"
    return f"{left}\n{text[-limit:]}" if tail else f"{text[:limit]}\n{left}"


def _finding(finding: Any) -> str:
    if not isinstance(finding, dict):
        return str(finding)
    place = ":".join(str(finding[key]) for key in ("file", "line") if finding.get(key) not in (None, ""))
    head = " · ".join(str(part) for part in (finding.get("severity"), place, finding.get("title")) if part)
    body = finding.get("body") or finding.get("text") or finding.get("summary") or ""
    return f"{head}\n{body}".strip()


def _value(key: str, value: Any) -> str:
    if key.endswith(".findings") and isinstance(value, list):
        return "\n\n".join(_finding(finding) for finding in value) or "No findings."
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2)


def _session(runs_dir: Path, attempt: AttemptRead, scrub: Scrubber) -> list[dict[str, Any]]:
    log = read_attempt_log(runs_dir, attempt.run_id, attempt.node_id, attempt.attempt, attempt.task_id)
    if log is None:
        return []
    if log.steps is None:
        if log.harness is not None:  # a harness log no reader understands may hold anything
            return []
        text = _cut(scrub("\n".join(log.lines or [])), tail=True)
        return [{"kind": "raw", "title": "", "text": text, "output": "", "failed": False}] if text else []
    return [
        {
            "kind": step.kind,
            "title": _cut(scrub(step.title), 200),
            "text": _cut(scrub(step.text)),
            "output": _cut(scrub(step.output)),
            "failed": step.failed,
        }
        for step in log.steps
    ]


def _size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False).encode())


def _detail(runs_dir: Path, attempt: AttemptRead, scrub: Scrubber, limit: int) -> dict[str, Any]:
    prompt = read_attempt_prompt(runs_dir, attempt.run_id, attempt.node_id, attempt.attempt, attempt.task_id)
    text = prompt if prompt is not None else attempt.cmd
    outputs = list(attempt.outputs.items())
    detail: dict[str, Any] = {
        "lane": attempt.run_id,
        "flow": attempt.flow,
        "step_id": attempt.step_id,
        "started_at": attempt.started_at,
        "input_kind": "prompt" if prompt is not None else "command",
        "input": _cut(scrub(text), INPUT_CHARS) if text else None,
        "error": _cut(scrub(attempt.error)) if attempt.error else None,
        "exit_code": attempt.exit_code,
        "outputs": [{"key": scrub(k), "text": _cut(scrub(_value(k, v)))} for k, v in outputs[:OUTPUTS]],
        "session": [],
        "left_out": 0,
    }
    size = _size(detail)
    steps = _session(runs_dir, attempt, scrub)
    for at, step in enumerate(steps):
        size += _size(step) + 2
        if size > limit:
            detail["left_out"] = len(steps) - at
            break
        detail["session"].append(step)
    return detail


def details(runs_dir: Path, wave: WaveRead, scrub: Scrubber) -> list[dict[str, Any]]:
    """The input, outputs and session of every attempt of `wave`, passed through `scrub`.

    Long texts are cut, and a session keeps its first steps up to the attempt's share of
    `WAVE_BYTES`, at most `ATTEMPT_BYTES`; `left_out` counts the steps after them.
    """
    attempts = [attempt for run in (wave.wave, *wave.runs) for attempt in run.attempts]
    limit = min(ATTEMPT_BYTES, WAVE_BYTES // max(1, len(attempts)))
    return [_detail(runs_dir, attempt, scrub, limit) for attempt in attempts]
