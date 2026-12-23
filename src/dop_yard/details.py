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
from ipaddress import ip_address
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
_IPV6 = re.compile(r"(?<![\w:.])(?=[0-9A-Fa-f]{0,4}:[0-9A-Fa-f]{0,4}:)[0-9A-Fa-f:]{3,}(?:\d*\.\d+){0,3}(?![\w:])")
_CREDENTIAL = (
    r"(?:passw(?:or)?d|passphrase|pwd|secret|token|credential|dsn|signature"
    r"|[a-z][_-]key|(?:api|access|private|account)key)"
)
_COUNTER = re.compile(r"(?i)[\w-]{0,60}tokens")  # `total_tokens: 1234567` counts and opens nothing
_CREDENTIAL_NAME = re.compile(rf"(?i){_CREDENTIAL}")
# the name of a credential and its sign; `_value_end` reads the value behind it
_ASSIGNED = re.compile(
    rf"(?i)\b(?!{_COUNTER.pattern[4:]}[\\\"']*\s*[=:]\s*[\\\"']*\d+(?:[\s,;)}}\]\\\"']|$))"
    rf"[\w-]{{0,40}}{_CREDENTIAL}[\w-]{{0,40}}[\\\"']*\s*[=:]\s*"
)
_OPENING = re.compile(r"(\\*[\"'])\1*")
_QUOTE = re.compile(r"(?<!\\)(\\*)([\"'])")
_BARE = re.compile(r"(?:[^\s\"',}]|[,}](?=[^\s\"']))+")
# what stands right behind a closing quote and carries the value on, as in a shell: another quote or
# plain text; a quote before a separator closes a text around the value instead
_GOES_ON = re.compile(r"(?:\\*[\"'])(?=[^\s;,:)}\]|&<>`\\]|\\+')|(?=[^\s;,:)}\]|&<>`\\\"'])")
_LITERAL_QUOTE = re.compile(r"\\+'(?=')")
_PIECES = 200
_KEYS = (
    re.compile(r"-----BEGIN [A-Z ]*KEY-----.*?(?:-----END [A-Z ]*KEY-----|\Z)", re.DOTALL),
    re.compile(r"\b(?:sk|pk|rk|ghp|gho|ghs|ghu|glpat|xox[a-z]|AKIA|AIza|eyJ|github_pat)[-_\w.]{8,}"),
    re.compile(r"\b[0-9a-fA-F]{32,}\b|(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{32,}"),
    re.compile(r"(?<![\w/+-])(?=[\w/+-]*\d)(?=[\w/+-]*[a-z])(?=[\w/+-]*[A-Z])[\w/+-]{40,}={0,2}"),  # base64
    re.compile(r"(?i)\bbearer\s+[\w.~+/=-]{8,}"),
    re.compile(r"(?i)(?<=authorization)[\\\"']*\s*[:=]\s*[\\\"']*\w+\s+[\w.~+/=-]{6,}"),
    re.compile(r"(?i)(?<=://)[^\s/:@]*:[^\s/@]+(?=@)"),  # user and password in a URL
)
# an escaped line break in quoted code or JSON, which would glue its letter to the next word; while
# the patterns run, a control character that counts as white space stands for it
_ESCAPES = {"\\n": "\x1c", "\\t": "\x1d", "\\r": "\x1e"}


def _quoted_end(text: str, at: int, quote: str, wide: int) -> tuple[int, int]:
    """Where the content of a quoted text that begins at `at` ends, and where the text behind its closing
    quotes begins; both are the same when nothing closes it.

    A quote closes when it is escaped as deep as the opening one; an even number of further escapes are
    backslashes of the content. JSON doubles backslashes but leaves a single quote as it is, so an
    escaped one may or may not close: then the content is read on, up to the last quote if no plain
    one follows.
    """
    depth, end = len(quote) - 1, len(text)
    for found in _QUOTE.finditer(text, at):
        escapes, mark = len(found.group(1)), found.group(2)
        if mark != quote[-1]:
            continue
        if escapes < depth:  # closes a text around this one
            return found.start(), found.start()
        if quote == "'" and escapes:
            end = found.start()
            continue
        close = found.end() - len(quote)
        further, odd = divmod(escapes - depth, depth + 1)
        if not odd and further % 2 == 0 and text.startswith(quote * wide, close):
            return close, close + wide * len(quote)
    return end, end


def _bare_end(text: str, at: int) -> int:
    bare = _BARE.match(text, at)
    if bare is None:
        return at
    # backslashes before a quote belong to the quote
    closed = text[bare.end() : bare.end() + 1] in ('"', "'")
    return at + len(bare.group().rstrip("\\")) if closed else bare.end()


def _value_end(text: str, at: int) -> int | None:
    """Where the value of a credential that begins at `at` ends, or None when there is none.

    A value may stand bare, in one quote or in three, and its quotes may be escaped, once or more
    often, when the text is code or JSON inside another text. A shell joins pieces without a space
    between them to one value.
    """
    opening = _OPENING.match(text, at)
    if opening is None:
        end = behind = _bare_end(text, at)
        least = at + 6
    else:
        quote = opening.group(1)
        times = len(opening.group()) // len(quote)
        wide = 3 if 3 <= times < 6 else 1
        if times in (2, 6):  # an empty text, unless something goes on right behind it
            on = _GOES_ON.match(text, opening.end())
            if on is None and _LITERAL_QUOTE.match(text, opening.end()) is None:
                return None
            if times == 2 and on is not None and not on.group():
                wide = 2
        begin = at + wide * len(quote)
        end, behind = _quoted_end(text, begin, quote, wide)
        least = begin + 4
    for _ in range(_PIECES):
        if opening is not None and behind == end:  # nothing closed the last piece
            break
        # a shell writes a quote inside quotes as '\\'' or '"'"': behind it a quote always opens
        literal = _LITERAL_QUOTE.match(text, behind)
        if literal:
            behind = literal.end()
        if literal or text[end - 1] == "'" and text[behind : behind + 1] == "'" != text[behind - 1]:
            on = _QUOTE.match(text, behind)
        else:
            on = _GOES_ON.match(text, behind)
        if on is None:
            break
        opening = on if on.group() else None
        if opening is None:
            end = behind = _bare_end(text, behind)
        else:
            end, behind = _quoted_end(text, on.end(), on.group(), 1)
    return end if end >= least else None


class Scrubber:
    """Replaces what may not be public in a text and counts it by kind in `counts`.

    A name of up to three letters is replaced as a whole word only, a longer one wherever it stands.
    """

    def __init__(self, names: Iterable[str]) -> None:
        self.counts: Counter[str] = Counter()
        words = sorted({name.strip() for name in names} - {""}, key=len, reverse=True)
        parts = [re.escape(w) if len(w) > 3 else rf"(?<![^\W_]){re.escape(w)}(?![^\W_])" for w in words]
        self._names = re.compile("|".join(parts), re.IGNORECASE) if parts else None

    def _sub(self, kind: str, pattern: re.Pattern[str], to: str | Callable[[re.Match[str]], str], text: str) -> str:
        text, n = pattern.subn(to, text)
        self.counts[kind] += n
        return text

    def _host(self, found: re.Match[str]) -> str:
        try:
            address = ip_address(found.group())
        except ValueError:
            return found.group()
        if address.is_loopback or address.is_unspecified:
            return found.group()
        self.counts["addresses"] += 1
        return "[host]"

    def named(self, text: str) -> str | None:
        """The first name in `text` that may not go out."""
        found = self._names.search(text) if self._names is not None else None
        return found.group() if found else None

    def names(self, text: str) -> str:
        """`text` with the names replaced and nothing else."""
        return self._sub("names", self._names, "[name]", text) if self._names is not None else text

    def _keys(self, text: str) -> str:
        # all are looked for in the text as it stands, so that no find hides the name another needs
        spans = [found.span() for pattern in _KEYS for found in pattern.finditer(text)]
        for found in _ASSIGNED.finditer(text):
            if (end := _value_end(text, found.end())) is not None:
                spans.append((found.start(), end))
        out, done = [], 0
        for start, end in sorted(spans):
            if start >= done:
                out += [text[done:start], "[key]"]
                self.counts["keys"] += 1
            done = max(done, end)
        return "".join([*out, text[done:]])

    def __call__(self, text: str) -> str:
        text = "".join(c for c in _ANSI.sub("", text) if c in "\n\t" or c.isprintable())
        text = self._sub("paths", _WINDOWS, "[path]", text)
        for escape, stand_in in _ESCAPES.items():
            text = text.replace(escape, stand_in)
        text = self._sub("paths", _PATH, _shorten, text)
        text = self._sub("paths", _SLUG, "[path]", text)
        text = self._keys(text)
        text = self._sub("addresses", _ADDRESS, "[address]", text)
        text = self._sub("addresses", _IP, "[host]", text)
        text = _IPV6.sub(self._host, text)
        text = self.names(text)
        for escape, stand_in in _ESCAPES.items():
            text = text.replace(stand_in, escape)
        # a backslash before n, t or r may also be a plain part of the text: look again as it stands
        return self.names(self._keys(text))

    def _entry(self, key: str, item: Any) -> Any:
        """An entry of a mapping: nothing of it when its key names a credential."""
        counts = _COUNTER.fullmatch(key) and isinstance(item, int | float)
        if _CREDENTIAL_NAME.search(key) and not counts and item not in (None, "", [], {}):
            self.counts["keys"] += 1
            return "[key]"
        return self.value(item)

    def value(self, value: Any) -> Any:
        """`value` with every text in it replaced, keys of mappings included."""
        if isinstance(value, str):
            return self(value)
        if isinstance(value, dict):
            return {self(str(key)): self._entry(str(key), item) for key, item in value.items()}
        return [self.value(item) for item in value] if isinstance(value, list | tuple) else value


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
        "outputs": [{"key": scrub(k), "text": _cut(scrub(_value(k, scrub.value(v))))} for k, v in outputs[:OUTPUTS]],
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
