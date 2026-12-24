"""The credential names and key formats both exports know, and where they stand in a text.

The recording withholds a park reason that holds one (`dop_yard.recording`), and the content export
replaces each with `[key]` (`dop_yard.details`). The patterns know forms, not meaning, so a
credential in another form passes.
"""

from __future__ import annotations

import re

# `pass` counts only at the end of a name: `DB_PASS` and `PGPASS`, not `passed`
_NAMES = (
    r"passw(?:or)?d|passphrase|pwd|secret|token|credential|dsn|signature"
    r"|[a-z][_-]key|(?:api|access|private|account)key|api[ _-]key"
)
_CREDENTIAL = rf"(?:{_NAMES}|pass(?![\w-]))"
COUNTER = re.compile(r"(?i)[\w-]{0,60}tokens")  # `total_tokens: 1234567` counts and opens nothing
CREDENTIAL_NAME = re.compile(rf"(?i){_CREDENTIAL}")
# a name a sentence speaks of; `pass` alone is a word there, so it needs the joint of a name
_SPOKEN = re.compile(rf"(?i)(?:{_NAMES}|(?<=[_-])pass)s?(?![a-z])")

# prefixes of keys whose rest may hold anything a key holds
KEY_PREFIX = re.compile(
    r"\b(?:(?:sk|pk|rk|ghp|gho|ghs|ghu|ghr|glpat|xox[a-z])[-_]|AKIA|AIza|eyJ|github_pat_)[-_\w.]{7,}"
)
# formats with a long unbroken rest, so that a name such as `npm_install_step` is none
KEY_FORMAT = re.compile(
    r"\b(?:(?:hf|npm|shpat|lin_api|sntryu)_[A-Za-z0-9]{16,}|sntrys_[A-Za-z0-9+/=_]{16,}|whsec_[A-Za-z0-9+/=]{16,}"
    r"|dop_v1_[0-9a-f]{32,}|ASIA[0-9A-Z]{16}|AGE-SECRET-KEY-1[0-9A-Z]{20,}|SG\.[\w-]{16,}\.[\w-]{16,}"
    r"|ya29\.[\w-]{16,}|1//0[\w-]{20,}|(?:GOCSPX-|glrt-|pypi-AgEI)[\w-]{16,}|xapp-[\w-]{10,})"
)
_KEYS = (
    re.compile(
        r"-----BEGIN [A-Z ]*KEY(?: BLOCK)?-----.*?(?:-----END [A-Z ]*KEY(?: BLOCK)?-----|\Z)",
        re.DOTALL,
    ),
    KEY_PREFIX,
    KEY_FORMAT,
    re.compile(r"\b[0-9a-fA-F]{32,}\b|(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{32,}"),
    re.compile(r"(?<![\w/+-])(?=[\w/+-]*\d)(?=[\w/+-]*[a-z])(?=[\w/+-]*[A-Z])[\w/+-]{40,}={0,2}"),  # base64
    re.compile(r"(?i)\bbearer\s+[\w.~+/=-]{8,}"),
    re.compile(r"(?i)(?<=authorization)[\\\"']*\s*[:=]\s*[\\\"']*\w+\s+[\w.~+/=-]{6,}"),
    re.compile(r"(?i)(?<=://)[^\s/:@]*:[^\s/@]+(?=@)"),  # user and password in a URL
)

# a name, the quote and bracket that close it in a subscript, and its sign
_CLOSED = r"[\\\"']*(?:\][\\\"']*){0,3}"
_SIGN = r"\s*(?::=|=>|[=:])\s*"
# `: str`, `: Optional[str]`, `: &str` or `: string | null` between a name and its `=`
_TYPE = r"&?(?:'\w+\s)?[A-Za-z_][\w.]{0,60}(?:\[[\w\[\]., |]{0,60}\]|<[\w<>\[\]., |]{0,60}>)?\??"
_ANNOTATION = rf"\s*:\s*{_TYPE}(?:\s*\|\s*{_TYPE}){{0,4}}(?=\s*=(?![=>]))"


def _assigned(annotation: str) -> re.Pattern[str]:
    """The name of a credential and its sign; `_value_end` reads the value behind it."""
    return re.compile(
        rf"(?i)\b(?!{COUNTER.pattern[4:]}{_CLOSED}(?:{_ANNOTATION})?{_SIGN}[\\\"']*\d+(?:[\s,;)}}\]\\\"']|$))"
        rf"[\w-]{{0,40}}{_CREDENTIAL}[\w-]{{0,40}}{_CLOSED}{annotation}{_SIGN}"
    )


# both are searched, so that a value that merely looks like a type annotation still goes
_ASSIGNED = (_assigned(""), _assigned(_ANNOTATION))
_OPENING = re.compile(r"(\\*[\"'])\1*")
_QUOTE = re.compile(r"(?<!\\)(\\*)([\"'])")
_BARE = re.compile(r"(?:[^\s\"',}]|[,}](?=[^\s\"']))+")
# what stands right behind a closing quote and carries the value on, as in a shell: another quote or
# plain text; a quote before a separator closes a text around the value instead
_GOES_ON = re.compile(r"(?:\\*[\"'])(?=[^\s;,:)}\]|&<>`\\]|\\+')|(?=[^\s;,:)}\]|&<>`\\\"'])")
_LITERAL_QUOTE = re.compile(r"\\+'(?=')")
_PIECES = 200
# a line break, or what stands for an escaped one while `dop_yard.details` searches
_BREAK = "\n\x1c"
# the head of a YAML block scalar, whose value is the more indented lines below; in a text quoted
# more than once, backslashes of the outer quoting stand before each break
_BLOCK = re.compile(rf"[|>][+\-0-9]{{0,3}}[ \t\x1e\\]*(?:#[^{_BREAK}]*)?(?=[{_BREAK}])")
# `\x1d` stands for an escaped tab
_LINE = re.compile(rf"[{_BREAK}]([ \t\x1d]*)([^{_BREAK}]*)")
_INDENT = re.compile(r"[ \t\x1d]*(?:- )*")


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


def _block_end(text: str, name: int, head: int) -> int | None:
    """Where the block scalar whose head ends at `head` ends, for the name that begins at `name`."""
    start = max(text.rfind(mark, 0, name) for mark in _BREAK) + 1
    if text[head] == "\x1c" and start == text.rfind("\n", 0, name) + 1:
        # the first line of a quoted text: its indent begins behind the quote, not at the outer line
        start = max(start, *(text.rfind(quote, start, name) + 1 for quote in "\"'"))
    indent = _INDENT.match(text, start)
    width = len(indent.group()) if indent else 0
    end = None
    for line in _LINE.finditer(text, head):
        if not line.group(2).strip():
            continue
        if len(line.group(1)) <= width:
            break
        end = line.end()
    return end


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


def spans(text: str) -> list[tuple[int, int]]:
    """Where a key or an assigned credential stands in `text`, sorted; the spans may overlap."""
    # all are looked for in the text as it stands, so that no find hides the name another needs
    found = [match.span() for pattern in _KEYS for match in pattern.finditer(text)]
    for pattern in _ASSIGNED:
        for match in pattern.finditer(text):
            at = match.end()
            block = _BLOCK.match(text, at)
            end = _block_end(text, match.start(), block.end()) if block else _value_end(text, at)
            if end is not None:
                found.append((match.start(), end))
    return sorted(found)


def holds_credential(text: str) -> bool:
    """Whether `text` speaks of a credential by its name or holds one."""
    return bool(_SPOKEN.search(text) or spans(text))
