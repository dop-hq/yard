"""`dop-yard follow`: send a running wave to the account as it changes (ADR-0005, ADR-0007).

It reads the runs directories through `dopflow.plugin` as the view does and writes and locks nothing
there, so no run waits for it or fails by it; `dop_yard.follow_lock` lets only one `follow` of the
user read each. Each look sends the lanes and attempts that the
yard does not hold as they are, and the content of an attempt once it ended. What the yard holds is
asked of the yard: after a lost call, and by a `follow` that starts again, so what arrived is not sent
twice. A `dop resume` can finish an ended wave between two looks or while no `follow` runs, so an ended
wave is looked at again once its journals were written, and by a `follow` that starts, when the yard
holds it as interrupted or failed. A running wave that sent nothing for a while, and whose scheduler
is alive, sends a sign of life, so a long step does not read as a `follow` that stopped.
A runs directory that a symlink replaces, or one of the folders above it, is not read any more: what a
look read there does not go.
Of the waves that ended before it started, it sends those that the account holds with the same start,
since a yard can name any.
It sends to the yard it started at alone: once the session is for another one, `account.Moved` ends
it, before anything goes there (ADR-0009).
`dop_yard.account` does all of the network.
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

from dopflow.plugin import AttemptRead, RunRead, WaveRead, read_wave

from dop_yard import account
from dop_yard.details import Scrubber, detail_of, share, united, united_in
from dop_yard.recording import park_reason, park_spans, snapshot
from dop_yard.stopped import settle

POLL_S = 15.0
SIGN_S = 60.0  # how long nothing went for a running wave before it gets a sign of life
PART_ITEMS = 100  # rows of one call, so one transaction of the yard takes it
RETRY_POLLS = 8  # the most looks between two tries of a wave that failed
RESUMABLE = ("interrupted", "failed")  # the ends of a wave that `dop resume` continues
# what the yard says when a wave, a month's allowance or the yard itself has no room for a call
# (`hosted/convex/recordings.ts`, `accounts.ts`)
LIMITS = ("larger than", "has sent its", "is full at the moment")
_TOTALS = ("tokens", "cost_usd", "cost_usd_estimated")
_LISTS = ("lanes", "gone", "attempts", "details")

Key = tuple[str, str, str, str]  # lane, flow, step, start: what names an attempt and its content
Mark = tuple[int, int] | None  # when a journal was last written and its size; None without one


class Yard(Protocol):
    """What `follow` asks of the account at the yard; `dop_yard.account.AccountAt` is one."""

    def whoami(self) -> tuple[str, str]: ...
    def held(self, run_id: str) -> dict[str, Any] | None: ...
    def unfinished(self) -> list[str]: ...
    def listed(self) -> list[dict[str, Any]]: ...
    def change(self, part: dict[str, Any]) -> list[str]: ...
    def alive(self, run_id: str) -> None: ...
    def wave_url(self, run_id: str) -> str: ...


class _Swapped(Exception):
    """A symlink stands on the way to the runs directory now."""


@dataclass(frozen=True)
class Source:
    """A runs directory, as the path without symlinks that it had when `follow` started, and whether
    its waves go with the content of their attempts."""

    runs_dir: Path
    content: bool = False


def _key(row: dict[str, Any]) -> Key:
    return (row["lane"], row["flow"], row["step_id"], row["started_at"])


def _mark(runs_dir: Path, run_id: str) -> Mark:
    """What tells that the journal of a run was written, without reading it."""
    try:
        found = (runs_dir / run_id / "events.jsonl").stat()
    except OSError:
        return None
    return found.st_mtime_ns, found.st_size


def _news(row: dict[str, Any], held: dict[str, Any] | None, end: str) -> bool:
    """Whether a yard that holds `held` does not know `row`. The tokens and cost of what still runs
    change with every look, so they alone are no news; they go once it ended, which `end` says."""
    if held is None or row[end] is not None:
        return row != held
    return any(value != held.get(name) for name, value in row.items() if name not in _TOTALS)


@dataclass
class Held:
    """What the yard holds of a wave."""

    wave: dict[str, Any]
    head: dict[str, Any]  # its source and workflow
    lanes: dict[str, dict[str, Any]] = field(default_factory=dict)
    attempts: dict[Key, dict[str, Any]] = field(default_factory=dict)
    content: set[Key] = field(default_factory=set)

    @classmethod
    def of(cls, answer: dict[str, Any]) -> Held:
        return cls(
            wave=answer["wave"],
            head={"source": answer["source"], "workflow": answer["workflow"]},
            lanes={lane["key"]: lane for lane in answer["lanes"]},
            attempts={_key(attempt): attempt for attempt in answer["attempts"]},
            content={_key(attempt) for attempt in answer["content"]},
        )

    def took(self, call: dict[str, Any]) -> None:
        """Note that `call` arrived."""
        self.wave = call.get("wave", self.wave)
        self.head = call.get("head", self.head)
        for key in call["gone"]:
            self.lanes.pop(key, None)
        self.lanes |= {lane["key"]: lane for lane in call["lanes"]}
        for attempt in call["attempts"]:
            self.attempts[_key(attempt)] = attempt
            if attempt["ended_at"] is None:
                self.content.discard(_key(attempt))
        self.content |= {_key(detail) for detail in call["details"]}


def _call(run_id: str) -> dict[str, Any]:
    return {"run_id": run_id, **{name: [] for name in _LISTS}}


def _calls(run_id: str, groups: list[list[tuple[str, Any]]]) -> list[dict[str, Any]]:
    """The calls of `recordings:change` that carry `groups`, each about `account.PART_BYTES`; what one
    group holds, such as an attempt and its content, goes in one call."""
    calls: list[dict[str, Any]] = []
    room = items = 0
    for group in groups:
        size = sum(len(json.dumps(item, ensure_ascii=False).encode()) for _, item in group)
        if not calls or size > room or items + len(group) > PART_ITEMS:
            calls.append(_call(run_id))
            room, items = account.PART_BYTES, 0
        for name, item in group:
            calls[-1][name].append(item)
        room -= size
        items += len(group)
    return calls


def changes(
    data: dict[str, Any], held: Held, content: Callable[[Key, int], dict[str, Any] | None] | None
) -> list[dict[str, Any]]:
    """The calls that bring a yard that holds `held` to the recording `data`; none when it is there.

    `content` returns what the attempt of a key read and wrote, given how many contents came before it.
    """
    run_id = data["wave"]["run_id"]
    keys = {lane["key"] for lane in data["lanes"]}
    # the lanes that went come first, so no call takes the wave over the yard's number of lanes
    groups: list[list[tuple[str, Any]]] = [[("gone", key)] for key in held.lanes if key not in keys]
    groups += [[("lanes", lane)] for lane in data["lanes"] if _news(lane, held.lanes.get(lane["key"]), "finished_at")]
    contents = len(held.content)
    for attempt in data["attempts"]:
        key = _key(attempt)
        group: list[tuple[str, Any]] = []
        row = held.attempts.get(key)
        news = _news(attempt, row, "ended_at")
        if news:
            group.append(("attempts", attempt))
        # one held with another end ran again between two looks, so its content is another
        again = row is not None and row["ended_at"] not in (None, attempt["ended_at"])
        if content is not None and attempt["ended_at"] is not None and (again or key not in held.content):
            if (detail := content(key, contents)) is not None:
                group.append(("details", detail))
                contents += key not in held.content
        if group:
            groups.append(group)
    calls = _calls(run_id, groups)
    head = {"source": data["source"], "workflow": data["workflow"]}
    if head != held.head:
        calls = calls or [_call(run_id)]
        calls[0]["head"] = head
    if _news(data["wave"], held.wave, "finished_at"):
        calls = calls or [_call(run_id)]
        calls[-1]["wave"] = data["wave"]  # last, so the wave ends once all of it is there
    return calls


def _same_reason(run: RunRead, row: dict[str, Any], held: Held) -> bool:
    """Whether `run` is parked with the text it was parked with when the yard got its lane `row`: by
    then it had the attempts that ended no later than the lane did, or than the last attempt the yard
    holds of a lane without an end."""
    ends = (a["ended_at"] for a in held.attempts.values() if a["lane"] == row["key"] and a["ended_at"])
    until = row["finished_at"] or max(ends, default=None)
    if until is None:
        return False
    then = [attempt for attempt in run.attempts if attempt.ended_at and attempt.ended_at <= until]
    return park_reason(then) == park_reason(run.attempts)


def _keep_hidden(data: dict[str, Any], held: Held, wave: WaveRead, revisit: bool, names: Scrubber | None) -> None:
    """Keep in the park reasons of `data` what the yard holds replaced, which this `follow` may not
    hide: a lane of `wave` that is parked with the same text as the yard got takes the replacements of
    both, those of this `follow` where `names`, which made those of `data`, finds them. With
    `revisit`, a lane that has no other news keeps the held reason, so it does not go."""
    runs = {run.run_id: run for run in wave.runs}
    for lane in data["lanes"]:
        row = held.lanes.get(lane["key"])
        park = lane["park"]
        if row is None or not park or not park["reason"] or not (row["park"] or {}).get("reason"):
            continue
        old = row["park"]["reason"]
        run = runs[lane["key"]]
        if not _same_reason(run, row, held):
            continue
        # the held one is laid over the plain text, so the words between two hidden names stay; the
        # yard may hold what is no replacement of that text, and then the two are compared as they are
        plain, known = park_spans(run.attempts, names)
        both = united_in(plain, old, known)
        if (both := both or united(old, park["reason"])) is None:
            continue
        alone = revisit and not _news({**lane, "park": {**park, "reason": old}}, row, "finished_at")
        lane["park"] = {**park, "reason": old if alone else both}


@dataclass
class _Followed:
    source: Source
    run_id: str
    held: Held | None = None  # None until the yard said, and again after a call that failed
    on_yard: bool = False  # the yard held it once
    revisit: bool = False  # sent as ended before; it goes only when it differs from what the yard holds
    dead: bool = False  # no scheduler ran it at the last look
    offered: bool = False  # only the yard named this wave, which ended before `follow` started
    content: bool = True  # False once the yard took no more of its content
    unread: set[Key] = field(default_factory=set)  # attempts whose content does not read
    failures: int = 0
    skip: int = 0
    sent: float = 0  # when a change or a sign of life last went, or was tried
    unsigned: bool = False  # the last sign of life did not arrive


class Follower:
    """The waves of `sources` on their way to the account; `poll` looks once."""

    def __init__(
        self,
        sources: list[Source],
        *,
        say: Callable[[str], None],
        warn: Callable[[str], None],
        yard: Yard,
        names: Scrubber | None = None,
        scrub: Scrubber | None = None,
        since: datetime | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """`scrub` passes over the content and, for a source with content, over the hidden names in its
        metadata; `names` does that for a source without."""
        self.sources, self.names, self.scrub, self.yard = sources, names, scrub, yard
        self.say, self.warn = say, warn
        self.since = since or datetime.now(UTC)
        self.clock = clock
        self.waves: dict[tuple[Path, str], _Followed] = {}
        self.done: set[tuple[Path, str]] = set()  # ended waves the yard has whole
        # of those this process saw: their source and the marks of their journals when they were sent
        self.watched: dict[tuple[Path, str], tuple[Source, dict[str, Mark]]] = {}
        self.left_out: set[tuple[Path, str]] = set()  # waves an account removed, whichever signs in next
        self.had: set[tuple[tuple[str, str] | None, Path, str]] = set()  # which account held which wave
        self.swapped: set[Path] = set()  # runs directories that are not read
        self.who: tuple[str, str] | None = None
        self.asked = False  # whether this account told the waves it holds that may have changed
        self.told: set[str] = set()

    def _trouble(self, text: str) -> None:
        if text not in self.told:  # once, not at every look
            self.told.add(text)
            self.warn(text)

    def _there(self, source: Source) -> bool:
        """Whether the path of the runs directory of `source` still leads through no symlink."""
        runs_dir = source.runs_dir
        if os.path.realpath(runs_dir) == str(runs_dir):
            if runs_dir in self.swapped:  # back: what the yard holds of it is asked again
                self.swapped.remove(runs_dir)
                self.asked = False
            return True
        if runs_dir not in self.swapped:
            self.swapped.add(runs_dir)
            self.warn(f"{runs_dir}: a symlink stands in this path now; follow reads and sends nothing of it")
        return False

    def _follow(self, source: Source, run_id: str, revisit: bool = False, offered: bool = False) -> None:
        """Follow the wave `run_id`, unless it is followed already; `revisit` says that the yard holds it,
        `offered` that only the yard names it."""
        key = (source.runs_dir, run_id)
        if key not in self.left_out:
            followed = _Followed(source, run_id, on_yard=revisit, revisit=revisit, offered=offered, sent=self.clock())
            self.waves.setdefault(key, followed)

    def _new(self, wave: WaveRead) -> bool:
        """Whether `wave` started after `follow` did, so it was not there to be followed."""
        started = wave.wave.started_at
        return started is not None and datetime.fromisoformat(started) >= self.since

    def _discover(self) -> dict[tuple[Path, str], WaveRead]:
        """Follow the running wave of each runs directory, and one that started and ended between two looks."""
        read: dict[tuple[Path, str], WaveRead] = {}
        for source in self.sources:
            if not self._there(source):
                continue
            try:
                wave = read_wave(source.runs_dir)
            except Exception as exc:  # a journal of any shape must not end `follow`
                self._trouble(f"{source.runs_dir}: {exc}")
                continue
            if wave is None or not self._there(source):
                continue
            key = (source.runs_dir, wave.wave.run_id)
            read[key] = wave
            if wave.live or (key not in self.done and self._new(wave)):
                self._follow(source, wave.wave.run_id)
        return read

    def _ask(self) -> None:
        """Follow the waves the yard holds as running, which may have ended while no `follow` ran, and
        those it holds as ended without completing, which a resume may have taken further."""
        self.asked = True  # first: a runs directory that comes back during the look is asked about again
        running = [(run_id, False) for run_id in self.yard.unfinished()]
        stopped = [(str(row["run_id"]), True) for row in self.yard.listed() if row["status"] in RESUMABLE]
        for run_id, revisit in running + stopped:
            for source in self.sources:
                if not self._there(source):
                    continue
                try:
                    wave = read_wave(source.runs_dir, run_id)
                except LookupError:  # not in this directory
                    continue
                except Exception:  # here, but not to be read now: each look tries again and says why
                    self._follow(source, run_id, revisit, offered=True)
                    break
                if wave is not None and wave.wave.run_id == run_id:
                    self._follow(source, run_id, revisit, offered=not wave.live and not self._new(wave))
                    break

    def _written(self) -> None:
        """Follow again the ended waves whose journals were written since they were sent: a resume can
        start and end between two looks. It reads no journal, so a look stays cheap."""
        for key, (source, marks) in list(self.watched.items()):
            if any(_mark(source.runs_dir, run_id) != mark for run_id, mark in marks.items()):
                del self.watched[key]
                self._follow(source, key[1], revisit=True)

    def poll(self) -> None:
        """Look at the runs directories once and send what changed.

        Raises:
            account.Moved: the session is for another yard now, which gets nothing of any look.
        """
        read = self._discover()
        try:
            who = self.yard.whoami()
            if who != self.who:  # another account holds other things
                self.who, self.asked = who, False
                self.watched.clear()  # they are the other account's
                self.waves = {key: wave for key, wave in self.waves.items() if not (wave.revisit or wave.offered)}
                for wave in self.waves.values():
                    wave.held, wave.on_yard, wave.skip = None, False, 0
            if not self.asked:
                try:
                    self._ask()
                except BaseException:
                    self.asked = False
                    raise
            self._written()
        except account.Moved:
            raise  # no look tries again: a new `follow` is what approves the other yard
        except Exception as exc:  # no session or no yard; the next look tries again
            self._trouble(f"{exc}; trying again")
            return
        for key, followed in list(self.waves.items()):
            if followed.skip:
                followed.skip -= 1
                continue
            try:
                self._send(key, followed, read.get(key))
                followed.failures = 0
            except account.Moved:
                raise
            except _Swapped:
                pass  # `_there` said so
            except Exception as exc:  # the next look tries again
                if isinstance(exc, account.AccountError):
                    followed.held = None  # what of the call arrived, the yard says
                followed.failures += 1
                followed.skip = min(2 ** (followed.failures - 1), RETRY_POLLS) - 1
                self._trouble(f"wave {followed.run_id}: {exc}; trying again")

    def _drop(self, key: tuple[Path, str]) -> None:
        del self.waves[key]
        self.done.add(key)

    def _content(self, followed: _Followed, wave: WaveRead) -> Callable[[Key, int], dict[str, Any] | None] | None:
        scrub = self.scrub
        if scrub is None or not followed.source.content or not followed.content:
            return None
        attempts: dict[Key, AttemptRead] = {
            (a.run_id, a.flow, a.step_id, a.started_at): a for run in (wave.wave, *wave.runs) for a in run.attempts
        }

        def read(key: Key, before: int) -> dict[str, Any] | None:
            attempt = attempts.get(key)
            if attempt is None or key in followed.unread:
                return None
            try:
                return detail_of(followed.source.runs_dir, attempt, scrub, share(before))
            except Exception as exc:  # the wave goes on without this content
                followed.unread.add(key)
                self._trouble(f"wave {followed.run_id}: no content of {attempt.ref}: {exc}")
                return None

        return read

    def _sign(self, followed: _Followed) -> None:
        """Say that the running wave is followed still, though nothing of it changed. A sign that does
        not arrive changes nothing the yard holds, so what it holds is not asked again."""
        followed.sent = self.clock()  # whether it arrives or not, the next one is a while away
        try:
            self.yard.alive(followed.run_id)
        except account.Moved:
            raise
        except account.AccountError as exc:
            if not followed.unsigned:  # once, until a sign arrives again
                self.warn(f"wave {followed.run_id}: {exc}; no sign of life arrived, so the page may read Quiet")
            followed.unsigned = True
        else:
            followed.unsigned = False

    def _change(self, source: Source, call: dict[str, Any]) -> list[str]:
        """Send `call`, unless a symlink came into the path of its runs directory since the look read it."""
        if not self._there(source):
            raise _Swapped
        return self.yard.change(call)

    def _send(self, key: tuple[Path, str], followed: _Followed, wave: WaveRead | None) -> None:
        if not self._there(followed.source):
            return
        runs_dir = followed.source.runs_dir
        mark = _mark(runs_dir, followed.run_id)  # before an ended wave is read, so a later write shows
        if wave is None or not wave.live:
            try:
                wave = read_wave(runs_dir, followed.run_id)
            except LookupError:
                wave = None
        if wave is None:
            if not self._there(followed.source):
                return
            self._drop(key)
            return
        ended = not wave.live
        # a wave without an end that no scheduler runs may be between two: look once more
        if ended and wave.wave.finished_at is None and not followed.dead:
            followed.dead = True
            return
        followed.dead = ended
        followed.offered = followed.offered and ended  # one that runs is seen running
        # as `push` does: with content, also the user's name is replaced in the metadata
        names = self.scrub if followed.source.content else self.names
        data = snapshot(wave, names)
        held = followed.held
        if held is None:
            answer = self.yard.held(followed.run_id)
            if answer is None and (followed.on_yard or (self.who, *key) in self.had):
                self.warn(f"wave {followed.run_id} is no longer in your account; follow leaves it out")
                self.left_out.add(key)
                self._drop(key)
                return
            # a yard may name any wave, but knows when one started only if it held it
            if followed.offered and ended:
                start = data["wave"]["started_at"]  # without one there is nothing the yard could know
                if answer is None or start is None or answer["wave"]["started_at"] != start:
                    self.warn(
                        f"wave {followed.run_id} ended before follow started and your account does not hold it; "
                        "follow leaves it out"
                    )
                    self._drop(key)
                    return
            if answer is None:
                head = {"source": data["source"], "workflow": data["workflow"]}
                running = {**data["wave"], "status": "running", "finished_at": None}
                self._change(followed.source, {**_call(followed.run_id), "head": head, "wave": running})
                followed.sent = self.clock()
                held = Held(wave=running, head=head)
                self.say(f"wave {followed.run_id}: following it, {self.yard.wave_url(followed.run_id)}")
            else:
                held = Held.of(answer)
            followed.held, followed.on_yard = held, True
            self.had.add((self.who, *key))
        marks = {run.run_id: _mark(runs_dir, run.run_id) for run in wave.runs} | {followed.run_id: mark}
        settled = settle(wave)
        _keep_hidden(data, held, settled, followed.revisit, names)
        if followed.revisit:
            if ended and not changes(data, held, None):  # as the yard has it; content alone does not go
                self._drop(key)
                self.watched[key] = (followed.source, marks)
                return
            followed.revisit = False
        for call in changes(data, held, self._content(followed, settled)):
            try:
                dropped = self._change(followed.source, call)
            except account.Refused as exc:
                # without content the rows, and the end of the wave, may still fit
                if call["details"] and any(limit in str(exc) for limit in LIMITS):
                    followed.content = False
                    self.warn(f"wave {followed.run_id}: {exc}; sending it without further content")
                    followed.held = None
                    return
                raise
            held.took(call)
            followed.sent = self.clock()
            self.told.clear()
            if dropped:
                self.say(f"removed from the yard to make room: {', '.join(map(account.printable, dropped))}")
        if ended:
            self.say(f"wave {followed.run_id}: ended and sent, {self.yard.wave_url(followed.run_id)}")
            self._drop(key)
            self.watched[key] = (followed.source, marks)
        elif self.clock() - followed.sent >= SIGN_S:  # not ended: this look saw its scheduler alive
            self._sign(followed)


def follow(follower: Follower, every: float = POLL_S, sleep: Callable[[float], None] | None = None) -> None:
    """Look every `every` seconds until the process is stopped, or the session is for another yard."""
    while True:
        follower.poll()
        (sleep or time.sleep)(every)
