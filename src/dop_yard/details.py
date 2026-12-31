"""The content of a wave's attempts for a public demo: prompts, outputs and sessions (ADR-0002, H7).

Unlike the recording's metadata this is free text, so no allowlist can vouch for it. `details` takes
out what a pattern recognises (paths, addresses, keys, the names it is told) and counts it; whether
the rest may be public is for the operator to read and decide.
"""

from __future__ import annotations

import json
import re
import unicodedata
from bisect import bisect_right
from collections import Counter
from collections.abc import Callable, Iterable
from functools import cache
from ipaddress import ip_address
from itertools import accumulate
from pathlib import Path
from typing import Any

from dopflow.plugin import AttemptRead, WaveRead, read_attempt_log, read_attempt_prompt

from dop_yard.credentials import COUNTER, CREDENTIAL_NAME, spans

INPUT_CHARS = 12_000
TEXT_CHARS = 4_000
OUTPUTS = 12
ATTEMPT_BYTES = 90_000
WAVE_BYTES = 6_000_000
NAME = "[name]"  # what stands for a hidden name

_ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)")
_PART = r"[^/\s\"'`<>|;,()\[\]{}:\\]+"
_WORD = r"[^\W_][\w.'-]*"
# a user or volume name that may hold spaces: up to three further words before a separator, or capitalised ones
_SPACED = rf"{_PART}(?:(?: {_WORD}){{1,3}}(?=[/\\])|(?: [A-Z][\w.-]*){{0,3}})"
_USERS = r"(?:/mnt/[A-Za-z]/(?i:users)|/Users|/Volumes)"
_TILDE_USER = r"(?<![\w~])~[A-Za-z_][\w.-]*"
_HOME = re.compile(rf"{_USERS}/{_SPACED}|(?:/home|/media|/run/media)/{_PART}|(?<!\w)/root(?=/|\b)|{_TILDE_USER}")
_PATH = re.compile(
    rf"(?:(?:{_USERS}/{_SPACED}|{_TILDE_USER})(?:/{_PART})*"
    rf"|(?:(?<!\w)~|/home|(?<![\w.])/(?:root|mnt|media|run/media|run/user|tmp|var|private|opt|srv))(?:/{_PART})+)/?"
)
_SEGMENT = r"[^\s\"'`<>|;,()\\]+"
# behind a `\Users`, the user's name may hold spaces
_BELOW = rf"(?:\\{{1,2}}(?:(?i:users)\\{{1,2}}{_SPACED}|{_SEGMENT}))+"
# an escaped line break or tab ends a word, although its letter looks like a part of one
_AFTER_ESCAPE = r"(?<=\\[ntr])"
_WINDOWS = re.compile(rf"(?:\b|{_AFTER_ESCAPE})[A-Za-z]:{_BELOW}")
_UNC = re.compile(rf"(?:(?<![\\\w])|{_AFTER_ESCAPE})\\\\(?:\\\\)?[\w-][\w.$-]+{_BELOW}")
_SLUG = re.compile(r"-(?:home|Users)-[\w.-]+")  # a path as a harness writes it into a folder name
_ADDRESS = re.compile(r"(?<![\w.+-])[\w.+-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+")
_IP = re.compile(r"\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b)\d{1,3}(?:\.\d{1,3}){3}\b")
_IPV6 = re.compile(r"(?<![\w:.])(?=[0-9A-Fa-f]{0,4}:[0-9A-Fa-f]{0,4}:)[0-9A-Fa-f:]{3,}(?:\d*\.\d+){0,3}(?![\w:])")
# an escaped line break in quoted code or JSON, which would glue its letter to the next word; while
# the patterns run, a control character that counts as white space stands for it
_ESCAPES = {"\\n": "\x1c", "\\t": "\x1d", "\\r": "\x1e"}
# what `dopflow` puts in front of a text it cut to its end, as the error of a failed step; the white
# space or combining marks that may follow it belong to no rest of a name
_CUT_BY_DOPFLOW = re.compile(
    r"\[\.\.\. truncated: first \d+ characters omitted, showing the last \d+ \.\.\.\](?:\s|\\[ntr]|[\u0300-\u036f])*"
)


def _words(names: Iterable[str]) -> list[str]:
    """`names` in one Unicode form, with one space between their words; the longest first."""
    words = {" ".join(unicodedata.normalize("NFC", name).split()) for name in names}
    return sorted(words - {""}, key=len, reverse=True)


def _spelled(word: str) -> str:
    """The pattern of `word` with any run of white space between its words, and `ß` as `ss`, its capitals."""
    return r"\s+".join(re.sub("ß|ẞ|ss", "(?:ß|ss)", re.escape(part), flags=re.IGNORECASE) for part in word.split(" "))


def _any_of(words: list[str]) -> re.Pattern[str] | None:
    """A pattern that matches empty before each of `words`, with the longest one there as its group, so
    one that begins within another is found too."""
    parts = [_spelled(w) if len(w) > 3 else rf"(?<![^\W_]){_spelled(w)}(?![^\W_])" for w in words]
    return re.compile(rf"(?=({'|'.join(parts)}))", re.IGNORECASE) if parts else None


def _composed(text: str) -> tuple[str, Callable[[int, int], tuple[int, int]]]:
    """`text` in the Unicode form NFC, and what gives a span of that the span of `text` it stands for."""
    if unicodedata.is_normalized("NFC", text):
        return text, lambda start, end: (start, end)
    # the parts that compose on their own: where each begins in `text`
    begins: list[int] = [0]
    for at, char in enumerate(text[1:], start=1):
        if unicodedata.combining(unicodedata.normalize("NFD", char)[0]):
            continue
        before = text[begins[-1] : at]
        apart = unicodedata.normalize("NFC", before) + unicodedata.normalize("NFC", char)
        if unicodedata.normalize("NFC", before + char) == apart:  # else they grow together, as Hangul does
            begins.append(at)
    ends = [*begins[1:], len(text)]
    parts = [unicodedata.normalize("NFC", text[start:end]) for start, end in zip(begins, ends, strict=True)]
    starts = list(accumulate(map(len, parts), initial=0))

    def original(start: int, end: int) -> tuple[int, int]:
        return begins[bisect_right(starts, start) - 1], ends[bisect_right(starts, end - 1) - 1]

    return "".join(parts), original


def _find(pattern: re.Pattern[str] | None, text: str) -> list[tuple[int, int]]:
    """The spans of `text` that the names of `pattern` take, those that overlap as one."""
    if pattern is None:
        return []
    composed, original = _composed(text)
    return _joined(original(*match.span(1)) for match in pattern.finditer(composed))


class Scrubber:
    """Replaces what may not be public in a text and counts it by kind in `counts`.

    It replaces the `names` it is given and the `user`'s name alike; `given` searches for the first
    alone. A name of up to three letters is replaced as a whole word only, a longer one wherever it
    stands. A name is found in either Unicode form and with any white space between its words, and
    names that overlap are replaced as one. Where `dopflow` cut a text to its end, the rest of a name
    that the cut runs through is replaced too.
    """

    def __init__(self, names: Iterable[str], user: str = "") -> None:
        self.counts: Counter[str] = Counter()
        given = list(names)
        self._given = _any_of(_words(given))
        words = _words([*given, user])
        self._names = _any_of(words)
        # each end a cut can leave of a name, the longest first
        rests = sorted({word[at:].lstrip() for word in words for at in range(1, len(word))}, key=len, reverse=True)
        self._rests = re.compile("|".join(map(_spelled, rests)), re.IGNORECASE) if rests else None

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
        return next((text[start:end] for start, end in _find(self._names, text)), None)

    def given(self, text: str) -> str | None:
        """The first name in `text` that was given to hide, the user's own name aside."""
        return next((text[start:end] for start, end in _find(self._given, text)), None)

    def found(self, text: str, line: str | None = None) -> list[tuple[int, int]]:
        """The spans of `text` that `names` replaces. `text` may be `line` cut short, with one
        character that marks the cut: then what stands before it of a name found in `line` counts too,
        in one span with what it overlaps."""
        spans = _joined(_find(self._names, text) + self._cut_off(text))
        if line is None or line == text:
            return spans
        kept = len(text) - 1
        cut = _find(self._names, line)
        return _joined(spans + [(start, min(end, kept)) for start, end in cut if start < kept])

    def _cut_off(self, text: str) -> list[tuple[int, int]]:
        """The spans of `text` that hold the rest of a name whose beginning `dopflow` cut off."""
        if self._rests is None:
            return []
        composed, original = _composed(text)
        marks = _CUT_BY_DOPFLOW.finditer(composed)
        rests = (self._rests.match(composed, mark.end()) for mark in marks)
        return [original(*rest.span()) for rest in rests if rest]

    def names(self, text: str, line: str | None = None) -> str:
        """`text` with the names replaced and nothing else; `line` as for `found`."""
        spans = self.found(text, line)
        self.counts["names"] += len(spans)
        return _replaced(text, spans)

    def _keys(self, text: str) -> str:
        out, done = [], 0
        for start, end in spans(text):
            if start >= done:
                out += [text[done:start], "[key]"]
                self.counts["keys"] += 1
            done = max(done, end)
        return "".join([*out, text[done:]])

    def __call__(self, text: str) -> str:
        text = "".join(map(_printable, _ANSI.sub("", text).replace("\r\n", "\n")))
        text = self._sub("paths", _WINDOWS, "[path]", text)
        text = self._sub("paths", _UNC, "[path]", text)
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
        counts = isinstance(item, bool) or (COUNTER.fullmatch(key) and isinstance(item, int | float))
        if CREDENTIAL_NAME.search(key) and not counts and item not in (None, "", [], {}):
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


def _joined(spans: Iterable[tuple[int, int]]) -> list[tuple[int, int]]:
    """`spans` in their order, those that overlap as one."""
    parts: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if parts and start < parts[-1][1]:
            parts[-1] = (parts[-1][0], max(parts[-1][1], end))
        else:
            parts.append((start, end))
    return parts


def _replaced(text: str, parts: list[tuple[int, int]]) -> str:
    """`text` with `NAME` for each of `parts`, which are in order and do not overlap."""
    out, done = [], 0
    for start, end in parts:
        out += [text[done:start], NAME]
        done = end
    return "".join([*out, text[done:]])


def united(one: str, other: str) -> str | None:
    """The text of `one` and `other`, two replacements of one text, with every name replaced that
    either replaces; None when they differ by more than names replaced by `NAME`."""
    a, b = (re.findall(rf"{re.escape(NAME)}|.", text, re.DOTALL) for text in (one, other))

    @cache
    def rest(i: int, j: int) -> tuple[str, ...] | None:
        if i == len(a) or j == len(b):
            return () if (i, j) == (len(a), len(b)) else None
        if a[i] == b[j] and (found := rest(i + 1, j + 1)) is not None:
            return (a[i], *found)
        if a[i] == NAME:  # it stands for some of `b` from `j` on
            for end in range(j + 1, len(b) + 1):
                if (found := rest(i + 1, end)) is not None:
                    return (NAME, *found)
        if b[j] == NAME:
            for end in range(i + 1, len(a) + 1):
                if (found := rest(end, j + 1)) is not None:
                    return (NAME, *found)
        return None

    found = rest(0, 0)
    return None if found is None else "".join(found)


def _fit(held: str, plain: str, known: list[tuple[int, int]]) -> list[tuple[int, int]] | None:
    """The span of `plain` that each `NAME` of `held` stands for; None when `held` is no replacement
    of `plain`. Where it fits in more than one way, the fit whose spans take in the most of `known`,
    and of those the one that splits the fewest of them."""
    # up to each place in `plain`: the characters `known` spans, and the spans that began and ended
    spanned = {at for start, end in known for at in range(start, end)}
    chars = list(accumulate((at in spanned for at in range(len(plain))), initial=0))
    began = [sum(start < at for start, _ in known) for at in range(len(plain) + 1)]
    ended = [sum(end <= at for _, end in known) for at in range(len(plain) + 1)]
    # by how far into `plain` the tokens so far reach: the best score and the spans that gave it
    reached: dict[int, tuple[tuple[int, int], list[tuple[int, int]]]] = {0: ((0, 0), [])}
    for token in re.findall(rf"{re.escape(NAME)}|.", held, re.DOTALL):
        if token != NAME:
            reached = {at + 1: found for at, found in reached.items() if plain[at : at + 1] == token}
            continue
        further: dict[int, tuple[tuple[int, int], list[tuple[int, int]]]] = {}
        for start, ((inside, whole), taken) in reached.items():
            for end in range(start + 1, len(plain) + 1):
                # below zero is one span that begins before and ends behind, and none lies between
                score = (inside + chars[end] - chars[start], whole + max(0, ended[end] - began[start]))
                if end not in further or score > further[end][0]:
                    further[end] = (score, [*taken, (start, end)])
        reached = further
    return reached[len(plain)][1] if len(plain) in reached else None


def united_in(plain: str, held: str, known: list[tuple[int, int]]) -> str | None:
    """`plain` with every part replaced by `NAME` that `held`, a replacement of it, replaces or that
    `known` spans, one `NAME` for parts that overlap; None when `held` is no replacement of `plain`.

    However `held` fits `plain`, the result shows nothing that `held` does not show. So where it fits
    in more than one way, one fit is enough: one that leaves `held` as it is, if there is such a one."""
    fit = _fit(held, plain, known)
    return None if fit is None else _replaced(plain, _joined(fit + known))


def _printable(char: str) -> str:
    """`char` as the patterns see it: white space that does not print is a space, so that no two words
    grow together, and any other character that does not print is gone."""
    if char in "\n\t" or char.isprintable():
        return char
    return " " if char.isspace() else ""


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


def share(before: int) -> int:
    """The bytes an attempt's content may take in a wave that still grows, when `before` of them came
    ahead of it: less the more there are, so all of them together stay within `WAVE_BYTES`."""
    return WAVE_BYTES * 100 // (100 + before) ** 2


def _within(build: Callable[[int], dict[str, Any]], limit: int) -> dict[str, Any]:
    """`build` with the longest texts, up to `INPUT_CHARS`, that takes at most `limit` bytes; with none
    of them when even that takes more."""
    full = build(INPUT_CHARS)
    if _size(full) <= limit:
        return full
    low, high = 0, INPUT_CHARS - 1
    while low < high:
        middle = (low + high + 1) // 2
        if _size(build(middle)) <= limit:
            low = middle
        else:
            high = middle - 1
    return build(low)


def detail_of(runs_dir: Path, attempt: AttemptRead, scrub: Scrubber, limit: int) -> dict[str, Any]:
    """The input, outputs and session of `attempt`, passed through `scrub`, in at most `limit` bytes.

    Half the bytes are for the first steps of the session: the input, error and outputs get what the
    steps that fit there leave, cut to one length so the short ones stay whole, and further steps follow
    while there is room.
    """
    prompt = read_attempt_prompt(runs_dir, attempt.run_id, attempt.node_id, attempt.attempt, attempt.task_id)
    text = prompt if prompt is not None else attempt.cmd
    text = scrub(text) if text else None
    error = scrub(attempt.error) if attempt.error else None
    items = list(attempt.outputs.items())[:OUTPUTS]
    outputs = [(scrub(k), scrub(_value(k, scrub.value(v)))) for k, v in items]

    def build(length: int) -> dict[str, Any]:
        short = min(length, TEXT_CHARS)
        return {
            "lane": attempt.run_id,
            "flow": attempt.flow,
            "step_id": attempt.step_id,
            "started_at": attempt.started_at,
            "input_kind": "prompt" if prompt is not None else "command",
            "input": None if text is None else _cut(text, length),
            "error": None if error is None else _cut(error, short),
            "exit_code": attempt.exit_code,
            "outputs": [{"key": key, "text": _cut(output, short)} for key, output in outputs],
            "session": [],
            "left_out": 0,
        }

    steps = _session(runs_dir, attempt, scrub)
    sizes = [_size(step) + 2 for step in steps]
    fitting = max((total for total in accumulate(sizes) if total <= limit // 2), default=0)
    detail = _within(build, limit - fitting)
    size = _size(detail)
    for at, step in enumerate(steps):
        size += sizes[at]
        if size > limit:
            detail["left_out"] = len(steps) - at
            break
        detail["session"].append(step)
    return detail


def details(runs_dir: Path, wave: WaveRead, scrub: Scrubber) -> list[dict[str, Any]]:
    """The input, outputs and session of every attempt of `wave`, passed through `scrub`.

    Long texts are cut, and all of an attempt's content keeps to its share of `WAVE_BYTES`, at most
    `ATTEMPT_BYTES`; `left_out` counts the session steps that found no room.
    """
    attempts = [attempt for run in (wave.wave, *wave.runs) for attempt in run.attempts]
    limit = min(ATTEMPT_BYTES, WAVE_BYTES // max(1, len(attempts)))
    return [detail_of(runs_dir, attempt, scrub, limit) for attempt in attempts]
