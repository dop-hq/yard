"""`dop-yard follow`: what of a running wave goes to the account, and when."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from itertools import combinations, product
from pathlib import Path
from typing import Any

import pytest
from dopflow.plugin import WaveRead, read_wave
from follow_waves import MAX_LANES, NEXT, SINCE, WAVE, Playback, Yard, journals, key, resumed_after_failing, ts
from hosted_waves import FIXTURES, followed

from dop_yard import account
from dop_yard.details import Scrubber, united, united_in
from dop_yard.follow import Follower, Held, Source, _calls, changes, follow
from dop_yard.recording import recording


def follower(runs: Path, yard: Yard, content: bool = False, **more: Any) -> tuple[Follower, list[str]]:
    said: list[str] = []
    scrub = Scrubber(["someone", "acme"]) if content else None
    made = Follower(
        [Source(runs, content)], say=said.append, warn=said.append, scrub=scrub, yard=yard, since=SINCE, **more
    )
    return made, said


def play(playback: Playback, watch: Follower, start: int = 0, stop: int | None = None) -> None:
    """Look once after every event time of the wave from `start` to `stop`."""
    for at in playback.times[start:stop]:
        playback.until(at)
        watch.poll()


def stored(yard: Yard, run_id: str = WAVE) -> dict[str, Any]:
    """What the yard holds, as a recording with its rows in a fixed order."""
    wave = yard.waves[run_id]
    lanes = sorted(wave["lanes"].values(), key=lambda lane: (lane["order"], lane["key"]))
    attempts = sorted(wave["attempts"].values(), key=key)
    return {"wave": wave["wave"], "workflow": wave["workflow"], "lanes": lanes, "attempts": attempts}


def exported(runs: Path, run_id: str = WAVE) -> dict[str, Any]:
    data = recording(runs, run_id)
    lanes = sorted(data["lanes"], key=lambda lane: (lane["order"], lane["key"]))
    attempts = sorted(data["attempts"], key=key)
    return {"wave": data["wave"], "workflow": data["workflow"], "lanes": lanes, "attempts": attempts}


def test_a_running_wave_is_found_sent_and_ended_and_the_next_one_follows(tmp_path: Path) -> None:
    yard = Yard()
    watch, said = follower(tmp_path, yard)
    watch.poll()  # nothing there yet
    first = Playback(tmp_path, journals())
    play(first, watch, stop=8)
    assert yard.waves[WAVE]["wave"] == {**yard.waves[WAVE]["wave"], "status": "running", "finished_at": None}
    assert [a["status"] for a in yard.waves[WAVE]["attempts"].values()].count("running") > 0
    assert "following it, https://yard.example/?wave=" + WAVE in said[0]
    play(first, watch, start=8)
    assert stored(yard) == exported(tmp_path)
    assert yard.waves[WAVE]["wave"]["status"] == "completed"
    assert said[-1] == f"wave {WAVE}: ended and sent, https://yard.example/?wave={WAVE}"
    calls = len(yard.calls)
    watch.poll()
    assert len(yard.calls) == calls and not watch.waves
    play(Playback(tmp_path, journals(wave=NEXT, later=36_000)), watch)
    assert stored(yard, NEXT) == exported(tmp_path, NEXT)


def test_only_what_changed_is_sent(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    playback = Playback(tmp_path, journals(units=1))
    play(playback, watch, stop=4)
    before = len(yard.calls)
    watch.poll()
    assert len(yard.calls) == before  # nothing happened
    play(playback, watch, start=4, stop=5)  # the first attempt ends
    (part,) = yard.calls[before:]
    assert [(a["step_id"], a["status"]) for a in part["attempts"]] == [("plan", "completed")]
    assert not part["lanes"] and not part["gone"] and "wave" not in part and "head" not in part
    play(playback, watch, start=5)
    sends = Counter(key(a) for a in yard.sent("attempts"))
    assert set(sends.values()) == {2}  # once running, once ended
    queued = "unit:wave/lanes:T-1"  # the unit before it started its run
    assert Counter(lane["key"] for lane in yard.sent("lanes")) == {queued: 1, f"{WAVE[:13]}-u000": 2}
    assert yard.sent("gone") == [queued]


def test_a_wave_that_ran_and_ended_between_two_looks_is_sent_and_an_older_one_is_not(tmp_path: Path) -> None:
    Playback(tmp_path, journals(wave="20261130-1000-0000", later=-90_000)).all()
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    watch.poll()
    assert not yard.waves and "held" not in yard.asked
    Playback(tmp_path, journals()).all()
    watch.poll()
    assert stored(yard) == exported(tmp_path)


def test_a_wave_that_no_scheduler_runs_is_ended_at_the_second_look(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=10)
    playback.scheduler(False)  # `dop` stopped
    watch.poll()
    assert yard.waves[WAVE]["wave"]["finished_at"] is None
    watch.poll()
    assert yard.waves[WAVE]["wave"]["status"] == "interrupted"
    assert stored(yard) == exported(tmp_path)
    playback.scheduler(True)  # and a resume takes it up again
    watch.poll()
    assert yard.waves[WAVE]["wave"]["status"] == "running"


LATER = datetime(2027, 1, 1, tzinfo=UTC)  # a `follow` that starts after every wave here


def ended(runs: Path, yard: Yard, status: str = "interrupted", content: bool = False) -> tuple[Playback, Follower]:
    """A wave that a running `follow` sent as ended with `status`, and that a resume can finish."""
    watch, _ = follower(runs, yard, content)
    failing = status == "failed"
    events = resumed_after_failing(journals(wave_steps=2)) if failing else journals()
    wave = Playback(runs, events)
    stop = len(wave.times) - 2
    if failing:
        failed = next(e["ts"] for e in events[WAVE] if e["event"] == "run_completed" and not e["ok"])
        stop = wave.times.index(failed) + 1
    play(wave, watch, stop=stop)
    wave.scheduler(False)
    watch.poll()
    watch.poll()
    assert yard.waves[WAVE]["wave"]["status"] == status and yard.waves[WAVE]["wave"]["finished_at"]
    return wave, watch


def later(runs: Path, yard: Yard, content: bool = False) -> tuple[Follower, list[str]]:
    watch, said = follower(runs, yard, content)
    watch.since = LATER
    return watch, said


def sent_once(yard: Yard) -> None:
    """Each attempt went once as it ended, and its content with it; one that the stop interrupted and
    the resume finished ended twice."""
    ends = Counter((key(a), a["status"]) for a in yard.sent("attempts") if a["ended_at"])
    assert set(ends.values()) == {1}
    assert Counter(key(d) for d in yard.sent("details")) == Counter(row for row, _ in ends)


@pytest.mark.parametrize("status", ["interrupted", "failed"])
def test_a_resume_that_finishes_between_two_looks_is_sent(tmp_path: Path, status: str) -> None:
    yard = Yard()
    wave, watch = ended(tmp_path, yard, status, content=True)
    wave.all()  # resumed and finished: no look sees it run
    watch.poll()
    watch.poll()
    assert stored(yard) == exported(tmp_path)
    assert yard.waves[WAVE]["wave"]["status"] == "completed"
    pushed = recording(tmp_path, WAVE, Scrubber(["someone", "acme"]))["details"]
    assert sorted(yard.waves[WAVE]["details"].values(), key=key) == sorted(pushed, key=key)
    sent_once(yard)
    calls, asked = len(yard.calls), len(yard.asked)
    for _ in range(4):
        watch.poll()
    assert len(yard.calls) == calls and yard.asked[asked:] == []  # nothing is asked while nothing is written
    os.utime(tmp_path / WAVE / "events.jsonl", ns=(1, 1))  # written again, and no news in it
    watch.poll()
    watch.poll()
    assert len(yard.calls) == calls and yard.asked[asked:] == ["held"]
    os.utime(tmp_path / f"{WAVE[:13]}-u000" / "events.jsonl", ns=(1, 1))  # so is the journal of a unit run
    watch.poll()
    watch.poll()
    assert len(yard.calls) == calls and yard.asked[asked:] == ["held", "held"]


@pytest.mark.parametrize("status", ["interrupted", "failed"])
def test_a_resume_that_finished_while_no_follow_ran_is_sent_by_the_next_one(tmp_path: Path, status: str) -> None:
    yard = Yard()
    wave, _ = ended(tmp_path, yard, status, content=True)
    wave.all()
    again, said = later(tmp_path, yard, content=True)
    again.poll()
    again.poll()
    assert stored(yard) == exported(tmp_path)
    assert yard.waves[WAVE]["wave"]["status"] == "completed"
    assert said == [f"wave {WAVE}: ended and sent, https://yard.example/?wave={WAVE}"]
    sent_once(yard)


@pytest.mark.parametrize("status", ["interrupted", "failed"])
def test_an_ended_wave_that_did_not_change_is_compared_once_and_not_written(tmp_path: Path, status: str) -> None:
    yard = Yard()
    wave, _ = ended(tmp_path, yard, status)
    calls, asked = len(yard.calls), len(yard.asked)
    again, said = later(tmp_path, yard, content=True)  # with details now, which alone writes nothing
    for _ in range(6):
        again.poll()
    assert len(yard.calls) == calls and said == []
    assert yard.asked[asked:] == ["unfinished", "listed", "held"]
    wave.all()  # and a resume finishes it between two looks of this `follow`
    again.poll()
    assert stored(yard) == exported(tmp_path)


def test_an_interrupted_wave_that_runs_again_when_follow_starts_is_followed(tmp_path: Path) -> None:
    yard = Yard()
    wave, _ = ended(tmp_path, yard)
    wave.scheduler(True)
    again, _ = later(tmp_path, yard)
    again.poll()
    assert yard.waves[WAVE]["wave"]["status"] == "running"
    wave.all()
    again.poll()
    assert stored(yard) == exported(tmp_path)


def test_a_resumed_wave_that_was_removed_is_not_sent_again(tmp_path: Path) -> None:
    yard = Yard()
    wave, watch = ended(tmp_path, yard)
    del yard.waves[WAVE]
    wave.all()
    watch.poll()
    watch.poll()
    assert WAVE not in yard.waves


def test_another_account_gets_no_wave_that_ended_under_the_last_one(tmp_path: Path) -> None:
    yard = Yard()
    watch, said = follower(tmp_path, yard)
    wave = Playback(tmp_path, journals())
    play(wave, watch, stop=len(wave.times) - 2)
    wave.scheduler(False)
    watch.poll()
    watch.poll()
    yard.user, yard.waves = "user_2", {}  # `login` as somebody else
    watch.poll()
    wave.all()
    watch.poll()
    assert not yard.waves and not any("no longer" in line for line in said)


def test_another_account_gets_no_wave_that_was_to_be_looked_at_again_for_the_last_one(tmp_path: Path) -> None:
    yard = Yard()
    wave, watch = ended(tmp_path, yard)
    wave.all()  # resumed and finished between two looks
    yard.down = "yard.example cannot be reached"
    watch.poll()  # the look at it again fails
    yard.down = None
    yard.user, yard.waves = "user_2", {}  # `login` as somebody else
    for _ in range(3):
        watch.poll()
    assert not yard.waves


class Time:
    """A clock the test moves on; a look every `15` s, as `follow` does."""

    def __init__(self) -> None:
        self.at = 1_000.0

    def __call__(self) -> float:
        return self.at

    def look(self, watch: Follower, seconds: float) -> None:
        for _ in range(int(seconds / 15)):
            self.at += 15
            watch.poll()


def test_a_long_step_that_changes_nothing_gets_a_sign_of_life_about_once_a_minute(tmp_path: Path) -> None:
    yard, time = Yard(), Time()
    watch, _ = follower(tmp_path, yard, clock=time)
    play(Playback(tmp_path, journals()), watch, stop=4)
    calls = len(yard.calls)
    time.look(watch, 45)
    assert yard.signs == []  # something went less than a minute ago
    time.look(watch, 15)
    assert yard.signs == [WAVE]
    time.look(watch, 29 * 60)
    assert yard.signs == [WAVE] * 30 and len(yard.calls) == calls  # not at every look, and no change


def test_no_sign_of_life_goes_while_changes_do(tmp_path: Path) -> None:
    yard, time = Yard(), Time()
    watch, _ = follower(tmp_path, yard, clock=time)
    playback = Playback(tmp_path, journals())
    for at in playback.times[:-1]:  # a look that sends something at least every 30 s
        playback.until(at)
        time.look(watch, 15)
    assert yard.signs == []


def test_a_scheduler_that_died_gets_no_further_sign_of_life(tmp_path: Path) -> None:
    yard, time = Yard(), Time()
    watch, _ = follower(tmp_path, yard, clock=time)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=10)
    time.look(watch, 120)
    assert yard.signs == [WAVE] * 2
    playback.scheduler(False)
    time.at += 120
    watch.poll()  # the first look without it: nothing says it is alive
    assert yard.signs == [WAVE] * 2
    time.look(watch, 600)
    assert yard.signs == [WAVE] * 2
    assert yard.waves[WAVE]["wave"]["status"] == "interrupted"


def test_a_lost_sign_of_life_is_named_once_and_the_next_one_waits_a_minute(tmp_path: Path) -> None:
    yard, time = Yard(), Time()
    watch, said = follower(tmp_path, yard, clock=time)
    play(Playback(tmp_path, journals()), watch, stop=10)
    asked = len(yard.asked)
    yard.down = "yard.example cannot be reached"
    time.look(watch, 600)
    assert yard.signs == [] and yard.tries == 10  # once a minute, though none arrives
    assert len([line for line in said if "no sign of life" in line]) == 1
    yard.down = None
    time.look(watch, 60)
    assert yard.signs == [WAVE]
    assert yard.asked[asked:] == ["alive"]  # a lost sign changes nothing the yard holds, so it is not asked
    yard.down = "gone again"
    time.look(watch, 60)
    assert len([line for line in said if "no sign of life" in line]) == 2


def test_a_yard_that_takes_no_sign_of_life_still_gets_the_changes(tmp_path: Path) -> None:
    yard, time = Yard(), Time()
    yard.unsigned = "the yard refused: Could not find public function for 'recordings:alive'"
    watch, said = follower(tmp_path, yard, clock=time)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=10)
    time.look(watch, 600)
    play(playback, watch, start=10, stop=14)
    time.look(watch, 600)
    assert len([line for line in said if "no sign of life" in line]) == 1
    play(playback, watch, start=14)
    assert stored(yard) == exported(tmp_path)


def test_a_follow_that_starts_again_sends_nothing_twice(tmp_path: Path) -> None:
    yard = Yard()
    playback = Playback(tmp_path, journals())
    watch, _ = follower(tmp_path, yard, content=True)
    play(playback, watch, stop=12)
    again, _ = follower(tmp_path, yard, content=True)
    before = len(yard.calls)
    again.poll()
    assert len(yard.calls) == before
    playback.all()  # it ends while no `follow` runs
    last, said = follower(tmp_path, yard, content=True)
    last.poll()
    assert stored(yard) == exported(tmp_path)
    assert "ended and sent" in said[-1]
    ended = Counter(key(a) for a in yard.sent("attempts") if a["ended_at"])
    assert set(ended.values()) == {1}
    assert set(Counter(key(d) for d in yard.sent("details")).values()) == {1}


@pytest.mark.parametrize("trouble", ["down", "deaf"])
def test_follow_goes_on_after_a_lost_network_without_sending_twice(tmp_path: Path, trouble: str) -> None:
    yard = Yard()
    watch, said = follower(tmp_path, yard, content=True)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=6)
    yard.down, yard.deaf = ("yard.example cannot be reached", False) if trouble == "down" else (None, True)
    play(playback, watch, start=6, stop=7 if trouble == "deaf" else 14)
    yard.down, yard.deaf = None, False
    for _ in range(8):  # the looks between two tries
        watch.poll()
    play(playback, watch, start=7 if trouble == "deaf" else 14)
    for _ in range(8):
        watch.poll()
    assert stored(yard) == exported(tmp_path)
    assert len([line for line in said if "trying again" in line]) == 1
    assert set(Counter(key(a) for a in yard.sent("attempts") if a["ended_at"]).values()) == {1}
    assert set(Counter(key(d) for d in yard.sent("details")).values()) == {1}


def test_a_failing_wave_is_tried_less_often(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    playback = Playback(tmp_path, journals())
    playback.until(playback.times[5])
    watch.poll()
    yard.down = "no network"
    playback.until(playback.times[9])
    tries = []
    for look in range(40):
        before = watch.waves[tmp_path, WAVE].failures
        watch.poll()
        if watch.waves[tmp_path, WAVE].failures != before:
            tries.append(look)
    assert tries == [0, 1, 3, 7, 15, 23, 31, 39]


def test_without_details_no_content_is_sent(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    play(Playback(tmp_path, journals()), watch)
    assert yard.sent("details") == []
    assert "someone" not in json.dumps(yard.calls) and "acme" not in json.dumps(yard.calls)


def test_with_details_each_ended_attempt_sends_its_content_once_as_push_would(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard, content=True)
    play(Playback(tmp_path, journals()), watch)
    for call in yard.calls:  # the content of an attempt comes with its end
        ended = {key(a) for a in call["attempts"] if a["ended_at"]}
        assert {key(d) for d in call["details"]} == ended
    sent = sorted(yard.sent("details"), key=key)
    assert sent == sorted(recording(tmp_path, WAVE, Scrubber(["someone", "acme"]))["details"], key=key)
    assert "/home/" not in json.dumps(sent) and "someone@" not in json.dumps(sent)
    assert "[name]: ok" in json.dumps(sent)


@pytest.mark.parametrize("takes", [0, 5])
def test_a_refused_content_leaves_the_wave_followed_to_its_end(tmp_path: Path, takes: int) -> None:
    yard = Yard()
    yard.refuses = "the yard refused: this wave is larger than the 8 MB one may take here with its content"
    yard.takes = takes
    watch, said = follower(tmp_path, yard, content=True)
    play(Playback(tmp_path, journals()), watch)
    for _ in range(3):
        watch.poll()
    assert stored(yard) == exported(tmp_path)
    assert yard.waves[WAVE]["wave"]["status"] == "completed" and yard.waves[WAVE]["wave"]["finished_at"]
    assert len(yard.sent("details")) <= takes and bool(yard.sent("details")) == bool(takes)
    assert len([line for line in said if "without further content" in line]) == 1


@pytest.mark.parametrize(
    "refusal", ["your account has sent its 15 MB for this month", "this yard is full at the moment; your earlier waves"]
)
def test_a_wave_ends_on_the_yard_when_only_its_content_finds_no_room(tmp_path: Path, refusal: str) -> None:
    yard = Yard()
    yard.refuses, yard.takes = f"the yard refused: {refusal}", 3
    watch, said = follower(tmp_path, yard, content=True)
    play(Playback(tmp_path, journals()), watch)
    for _ in range(3):
        watch.poll()
    assert stored(yard) == exported(tmp_path) and yard.waves[WAVE]["wave"]["status"] == "completed"
    assert len([line for line in said if refusal in line]) == 1


def test_an_edge_noted_after_the_end_of_an_attempt_does_not_send_its_content_again(tmp_path: Path) -> None:
    events = journals(units=1)
    for walk in events.values():
        for event in walk:
            if event["event"] == "edge_taken":  # half a second after the end, so a look falls between them
                event["ts"] = event["ts"][:-7] + "500000Z"
    yard = Yard()
    watch, _ = follower(tmp_path, yard, content=True)
    play(Playback(tmp_path, events), watch)
    assert stored(yard) == exported(tmp_path)
    assert set(Counter(key(d) for d in yard.sent("details")).values()) == {1}


@pytest.mark.parametrize("fails", [1, 3])
def test_a_wave_of_the_yard_that_cannot_be_read_at_the_start_is_read_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fails: int
) -> None:
    yard = Yard()
    wave = Playback(tmp_path, journals())
    play(wave, follower(tmp_path, yard)[0], stop=8)
    wave.all()  # it ends while no `follow` runs, and a newer wave is the latest one
    Playback(tmp_path, journals(units=1, wave=NEXT, later=36000)).all()
    left = [fails]

    def flaky(runs_dir: Path, run_id: str | None = None) -> WaveRead | None:
        if run_id == WAVE and left[0]:
            left[0] -= 1
            raise OSError("Too many open files")
        return read_wave(runs_dir, run_id)

    monkeypatch.setattr("dop_yard.follow.read_wave", flaky)
    watch, said = later(tmp_path, yard)
    for _ in range(10):
        watch.poll()
    assert stored(yard) == exported(tmp_path) and yard.waves[WAVE]["wave"]["status"] == "completed"
    assert any("Too many open files" in line for line in said) is (fails > 1)


def test_a_wave_removed_from_the_account_is_not_sent_again(tmp_path: Path) -> None:
    yard = Yard()
    watch, said = follower(tmp_path, yard)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=6)
    del yard.waves[WAVE]
    play(playback, watch, start=6)
    assert WAVE not in yard.waves
    assert len([line for line in said if "no longer in your account" in line]) == 1


def test_another_account_gets_the_whole_wave(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=12)
    yard.user, yard.waves = "user_2", {}  # `login` as somebody else
    play(playback, watch, start=12)
    assert stored(yard) == exported(tmp_path)


def test_a_hidden_name_in_a_task_keeps_the_wave_and_follow_runs_on(tmp_path: Path) -> None:
    yard = Yard()
    watch, said = follower(tmp_path, yard, names=Scrubber(["T-1"]))
    play(Playback(tmp_path, journals()), watch, stop=8)
    assert "T-1" not in json.dumps(yard.calls) and any("'T-1'" in line for line in said)


def test_a_broken_journal_does_not_end_follow(tmp_path: Path) -> None:
    yard = Yard()
    watch, said = follower(tmp_path, yard)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=6)
    journal = tmp_path / WAVE / "events.jsonl"
    good = journal.read_text(encoding="utf-8")
    journal.write_text("{ broken\n" + good, encoding="utf-8")
    watch.poll()
    assert said[-1]
    journal.write_text(good, encoding="utf-8")
    play(playback, watch, start=6)
    for _ in range(8):
        watch.poll()
    assert stored(yard) == exported(tmp_path)


@contextmanager
def read_only(root: Path) -> Iterator[None]:
    paths = [root, *root.rglob("*")]
    modes = [path.stat().st_mode for path in paths]
    for path, mode in zip(paths, modes, strict=True):
        path.chmod(mode & ~(stat.S_IWUSR | stat.S_IWGRP | stat.S_IWOTH))
    try:
        yield
    finally:
        for path, mode in zip(paths, modes, strict=True):
            path.chmod(mode)


def fingerprint(root: Path) -> dict[str, tuple[str, int]]:
    return {
        str(path.relative_to(root)): (hashlib.sha256(path.read_bytes()).hexdigest(), path.stat().st_mtime_ns)
        if path.is_file()
        else ("", path.stat().st_mtime_ns)
        for path in [root, *root.rglob("*")]
    }


def test_follow_reads_the_runs_directory_and_writes_nothing_there(tmp_path: Path) -> None:
    yard = Yard()
    runs = tmp_path / "runs"
    playback = Playback(runs, journals())
    watch, _ = follower(runs, yard, content=True)
    for count, at in enumerate(playback.times):
        playback.until(at)
        if count % 9:
            continue
        before = fingerprint(runs)
        with read_only(runs):
            watch.poll()
        assert fingerprint(runs) == before
    watch.poll()
    assert stored(yard) == exported(runs)


def test_follow_looks_until_it_is_stopped(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    waits: list[float] = []

    def sleep(seconds: float) -> None:
        waits.append(seconds)
        if len(waits) == 3:
            raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        follow(watch, 7, sleep)
    assert waits == [7, 7, 7]


def test_large_changes_go_in_parts_and_an_attempt_keeps_its_content() -> None:
    groups: list[list[tuple[str, Any]]] = [
        [("attempts", {"n": n}), ("details", {"n": n, "text": "x" * 90_000})] for n in range(30)
    ]
    calls = _calls("w", [[("lanes", {"key": "a"})], *groups])
    assert len(calls) > 2
    assert all(len(json.dumps(call)) <= account.PART_BYTES + 1_000 for call in calls)
    assert [[a["n"] for a in c["attempts"]] for c in calls] == [[d["n"] for d in c["details"]] for c in calls]
    assert [a["n"] for c in calls for a in c["attempts"]] == list(range(30))
    assert all(len(c["attempts"]) <= 100 for c in _calls("w", [[("attempts", {})] for _ in range(250)]))


def test_the_fixture_of_the_stores_test_is_what_follow_sends_of_214_attempts() -> None:
    """`hosted/tests/follow.test.ts` counts these calls against one push of the ended wave."""
    sent = followed()
    assert len(sent["pushed"]["attempts"]) == 214
    assert json.loads((FIXTURES / "follow.json").read_text(encoding="utf-8")) == sent


def test_a_park_reason_is_replaced_as_push_replaces_it(tmp_path: Path) -> None:
    events = journals()
    run = next(run_id for run_id in events if run_id != WAVE)
    end = next(event for event in events[run] if event["event"] == "node_completed")
    end["outputs"] = {"task.park": {"kind": "question", "reason": "Does someone want acme?"}}
    unit = next(e for e in events[WAVE] if e["event"] == "unit_run_ended" and e["run_id"] == run)
    unit |= {"status": "parked", "landed": False}
    yard = Yard()
    watch, _ = follower(tmp_path, yard, content=True)
    play(Playback(tmp_path, events), watch)
    assert yard.waves[WAVE]["lanes"][run]["park"]["reason"] == "Does [name] want [name]?"
    pushed = recording(tmp_path, WAVE, Scrubber(["someone", "acme"]))
    assert stored(yard)["lanes"] == sorted(pushed["lanes"], key=lambda lane: (lane["order"], lane["key"]))


PARKED = f"{WAVE[:13]}-u000"  # the unit run of `parked` that is held with a question
REASON = "Waiting for alice on zephyr?"


def parked(runs: Path, status: str, reason: str = REASON, again: str | None = None) -> Playback:
    """A wave that ended with `status` and a lane parked with `reason`; with `again`, a resume ran
    that lane once more, and it parked with `again`."""
    events = journals(units=2)
    walk, own = events[PARKED], events[WAVE]
    end = next(e for e in reversed(walk) if e["event"] == "node_completed")
    end["outputs"] = {"task.park": {"kind": "question", "reason": reason}}
    unit = next(e for e in own if e["event"] == "unit_run_ended" and e["run_id"] == PARKED)
    unit |= {"status": "parked", "landed": False}
    last = next(e for e in own if e["event"] == "run_completed")
    if status == "failed":
        last["ok"] = False
    else:
        own.remove(last)
    if again is not None:
        node = [e for e in walk if str(e.get("node_id")) == "unit/merge"]
        start, done = ({**e, "attempt": 2} for e in node)
        done["outputs"] = {"task.park": {"kind": "question", "reason": again}}
        over = next(e for e in walk if e["event"] == "run_completed")
        walk += [
            {**walk[0], "ts": ts(5002)},
            {**start, "ts": ts(5003)},
            {**done, "ts": ts(5063)},
            {**over, "ts": ts(5064)},
        ]
        began = next(e for e in own if e["event"] == "unit_run_started" and e["run_id"] == PARKED)
        own += [{**own[0], "ts": ts(5000)}, {**began, "ts": ts(5001)}, {**unit, "ts": ts(5065)}]
        own += [{**last, "ts": ts(5070)}] if status == "failed" else []
    wave = Playback(runs, events)
    wave.all()
    wave.scheduler(False)
    return wave


# how a `follow` runs: with content, the words it hides, and the reason it makes of `REASON`
RUNS = {
    "plain": (False, [], REASON),
    "word": (False, ["zephyr"], "Waiting for alice on [name]?"),
    "user": (True, [], "Waiting for [name] on zephyr?"),
    "both": (True, ["zephyr"], "Waiting for [name] on [name]?"),
}


def sent(runs: Path, scrub: Scrubber | None = None, names: Scrubber | None = None) -> Yard:
    """A yard that holds the wave in `runs` as `push` sends it with `scrub` or `names`."""
    data = recording(runs, WAVE, scrub, names)
    yard = Yard()
    yard.waves[WAVE] = {
        **{name: data[name] for name in ("wave", "source", "workflow")},
        "lanes": {lane["key"]: lane for lane in data["lanes"]},
        "attempts": {key(a): a for a in data["attempts"]},
        "details": {key(a): a for a in data.get("details", [])},
    }
    return yard


def pushed(runs: Path, how: str) -> Yard:
    """`sent` the way `how` says, of the parked wave."""
    content, hidden, reason = RUNS[how]
    scrub = Scrubber(hidden, user="alice") if content else None
    yard = sent(runs, scrub, Scrubber(hidden) if hidden and not content else None)
    assert yard.waves[WAVE]["lanes"][PARKED]["park"]["reason"] == reason
    return yard


def starting(runs: Path, yard: Yard, how: str) -> Follower:
    content, hidden, _ = RUNS[how]
    return Follower(
        [Source(runs, content)],
        say=print,
        warn=print,
        names=Scrubber(hidden) if hidden else None,
        scrub=Scrubber(hidden, user="alice") if content else None,
        yard=yard,
        since=LATER,
    )


@pytest.mark.parametrize("status", ["interrupted", "failed"])
@pytest.mark.parametrize("then", RUNS)
@pytest.mark.parametrize("before", RUNS)
def test_a_park_reason_replaced_another_way_is_no_news_when_follow_starts(
    tmp_path: Path, status: str, before: str, then: str
) -> None:
    parked(tmp_path, status)
    yard = pushed(tmp_path, before)
    assert yard.waves[WAVE]["wave"]["status"] == status
    watch = starting(tmp_path, yard, then)
    for _ in range(3):
        watch.poll()
    assert yard.calls == [] and not watch.waves and "held" in yard.asked


@pytest.mark.parametrize(
    ("before", "then", "goes"),
    [
        ("both", "plain", RUNS["both"][2]),  # the yard's hides more, and stays
        ("plain", "both", RUNS["both"][2]),  # the running follow's hides more, and goes
        ("word", "user", RUNS["both"][2]),  # each hides another name, and neither shows again
    ],
)
def test_a_park_reason_that_goes_with_other_news_shows_no_name_the_yard_hides(
    tmp_path: Path, before: str, then: str, goes: str
) -> None:
    parked(tmp_path, "failed")
    yard = pushed(tmp_path, before)
    yard.waves[WAVE]["lanes"][PARKED]["tokens"] += 1  # the lane is news besides its reason
    starting(tmp_path, yard, then).poll()
    assert [lane["park"]["reason"] for lane in yard.sent("lanes")] == [goes]


def test_news_elsewhere_sends_no_lane_for_its_park_reason_alone(tmp_path: Path) -> None:
    parked(tmp_path, "failed")
    yard = pushed(tmp_path, "plain")
    yard.waves[WAVE]["wave"]["tokens"] += 1
    starting(tmp_path, yard, "both").poll()
    assert yard.calls and yard.sent("lanes") == []
    assert yard.waves[WAVE]["lanes"][PARKED]["park"]["reason"] == REASON


@pytest.mark.parametrize("status", ["interrupted", "failed"])
@pytest.mark.parametrize(
    ("first", "again"),
    [
        ("Deploy to zephyr?", "Deploy to production without a backup?"),
        ("May I ask zephyr?", "May I ask to drop the table?"),
    ],
)
def test_another_question_of_a_lane_that_parked_again_goes(tmp_path: Path, status: str, first: str, again: str) -> None:
    parked(tmp_path, status, first)
    yard = sent(tmp_path, names=Scrubber(["zephyr"]))
    parked(tmp_path, status, first, again)
    watch = starting(tmp_path, yard, "word")
    for _ in range(3):
        watch.poll()
    assert yard.waves[WAVE]["lanes"][PARKED]["park"]["reason"] == again


@pytest.mark.parametrize("status", ["interrupted", "failed"])
def test_a_lane_that_parked_again_with_the_same_question_keeps_the_name_hidden(tmp_path: Path, status: str) -> None:
    parked(tmp_path, status)
    yard = pushed(tmp_path, "both")
    parked(tmp_path, status, again=REASON)
    watch = starting(tmp_path, yard, "plain")
    for _ in range(3):
        watch.poll()
    assert [lane["park"]["reason"] for lane in yard.sent("lanes") if lane["key"] == PARKED] == [RUNS["both"][2]]


def test_a_running_wave_gets_the_park_reason_that_hides_more_when_follow_starts(tmp_path: Path) -> None:
    wave = parked(tmp_path, "interrupted")
    yard = pushed(tmp_path, "plain")
    wave.scheduler(True)  # it runs again
    starting(tmp_path, yard, "both").poll()
    assert yard.waves[WAVE]["wave"]["status"] == "running"
    assert yard.waves[WAVE]["lanes"][PARKED]["park"]["reason"] == RUNS["both"][2]


def test_a_hidden_name_of_many_words_stays_hidden(tmp_path: Path) -> None:
    name = "Project Zephyr Phase Two Rollout"
    parked(tmp_path, "failed", f"Is {name} approved?")
    yard = sent(tmp_path, names=Scrubber([name]))
    starting(tmp_path, yard, "plain").poll()
    assert yard.calls == []
    assert yard.waves[WAVE]["lanes"][PARKED]["park"]["reason"] == "Is [name] approved?"


@pytest.mark.parametrize(
    ("one", "other", "both"),
    [
        ("Ask [name] now", "Ask alice now", "Ask [name] now"),
        ("[name][name] left", "alice[name] left", "[name][name] left"),
        ("Ask [name] now", "Ask Alice van Zephyr now", "Ask [name] now"),
        ("Ask [name] on zephyr", "Ask alice on [name]", "Ask [name] on [name]"),
        ("Ask [name] now", "Ask alice later", None),
        ("Is [name] ok?", "Is Project Zephyr Phase Two Rollout ok?", "Is [name] ok?"),
        ("Ship it?", "Drop it?", None),
    ],
)
def test_two_replacements_of_one_text_are_united(one: str, other: str, both: str | None) -> None:
    assert united(one, other) == both and united(other, one) == both


QUESTION = "May anna smith drop and recreate the zephyr table?"
HIDDEN = "May [name] drop and recreate the [name] table?"


@pytest.mark.parametrize("status", ["interrupted", "failed"])
def test_the_words_between_two_hidden_names_stay(tmp_path: Path, status: str) -> None:
    parked(tmp_path, status, QUESTION)
    yard = sent(tmp_path, names=Scrubber(["anna"]))
    names = Scrubber(["anna smith", "zephyr"])
    untouched = Follower([Source(tmp_path)], say=print, warn=print, names=names, yard=yard, since=LATER)
    for _ in range(3):
        untouched.poll()
    assert yard.calls == []
    yard.waves[WAVE]["lanes"][PARKED]["tokens"] += 1  # the lane is news besides its reason
    watch = Follower([Source(tmp_path)], say=print, warn=print, names=names, yard=yard, since=LATER)
    for _ in range(3):
        watch.poll()
    assert [lane["park"]["reason"] for lane in yard.sent("lanes")] == [HIDDEN]


SENTENCES = [
    (QUESTION, ["anna", "smith", "anna smith", "smith drop", "zephyr", "the zephyr table", "a", "drop", "May"]),
    (
        "Should Research and Development and Sales approve the drop?",
        ["Research and Development", "Research", "Development and Sales", "Sales", "and Sales", "drop", "Should"],
    ),
]


def _replaced(question: str, names: tuple[str, str]) -> set[tuple[int, int]]:
    """Where `question` holds what a side that hides `names` replaces, also where the two overlap."""
    return {
        found.span(1)
        for name in names
        for found in re.finditer(
            rf"(?=((?<![^\W_]){name}(?![^\W_])))" if len(name) <= 3 else rf"(?=({name}))", question, re.IGNORECASE
        )
    }


def _words(text: str) -> list[str]:
    return re.findall(r"\w+", text.replace("[name]", " "))


def _within(words: list[str], of: list[str]) -> bool:
    """Whether `words` stand in `of` in this order."""
    left = iter(of)
    return all(word in left for word in words)


@pytest.mark.parametrize(("question", "names"), SENTENCES)
def test_every_word_that_neither_side_hides_stays(question: str, names: list[str]) -> None:
    for one, other in product(combinations(names, 2), repeat=2):
        held, ours = Scrubber(one).names(question), Scrubber(other)
        both = united_in(question, held, ours.found(question))
        assert both is not None
        hidden = _replaced(question, one) | _replaced(question, other)
        rest = "".join(" " if any(a <= at < b for a, b in hidden) else char for at, char in enumerate(question))
        neither = _words(rest)
        assert _within(neither, _words(both)), (one, other, both)
        assert _within(_words(both), _words(held)), (one, other, both)  # nothing the held one hides
        assert ours.given(both.replace("[name]", " ")) is None, (one, other, both)
        assert united_in(question, both, ours.found(question)) == both, (one, other)  # a second look


@pytest.mark.parametrize(
    ("plain", "held", "names", "both"),
    [
        ("ask anna smith jones now", "ask [name] jones now", ["smith jones"], "ask [name] now"),
        ("annasmith left", "[name]smith left", ["smith"], "[name][name] left"),
        ("annasmith left", "[name][name] left", ["smith"], "[name][name] left"),
        ("annasmith left", "[name][name] left", ["annasmith"], "[name] left"),
        # the held text fits in more than one way and nothing tells which: it stays as it is
        ("to a x b x c y", "to [name] x [name] y", [], "to [name] x [name] y"),
        ("ask anna now", "ask [name] later", [], None),
    ],
)
def test_a_held_park_reason_takes_the_names_of_the_running_follow(
    plain: str, held: str, names: list[str], both: str | None
) -> None:
    assert united_in(plain, held, Scrubber(names).found(plain)) == both


# hidden names that hold what stands between two of them, so their replacement fits in several ways
BETWEEN = [
    ("Should Research and Development and Sales approve the drop?", "Research and Development", "Sales"),
    ("Ask Jean or Marie or Paul?", "Jean or Marie", "Paul"),
    ("May anna smith zephyr drop the table?", "anna smith", "zephyr"),
    ("May annasmith drop the table?", "anna", "smith"),
]


@pytest.mark.parametrize(("question", "first", "second"), BETWEEN)
def test_a_running_wave_gets_a_park_reason_once(tmp_path: Path, question: str, first: str, second: str) -> None:
    parked(tmp_path, "interrupted", question)
    Playback(tmp_path, {WAVE: []}).scheduler(True)  # the wave runs on, the lane is parked
    yard = Yard()
    names = Scrubber([first, second])
    watch = Follower([Source(tmp_path)], say=print, warn=print, names=names, yard=yard, since=SINCE)
    for _ in range(4):
        watch.poll()
    reasons = [lane["park"]["reason"] for lane in yard.sent("lanes") if lane["key"] == PARKED]
    assert reasons == [names.names(question)]


@pytest.mark.parametrize(("question", "first", "second"), BETWEEN)
@pytest.mark.parametrize("held", [0, 1, 2])
def test_the_words_between_names_that_hold_them_stay(
    tmp_path: Path, question: str, first: str, second: str, held: int
) -> None:
    parked(tmp_path, "failed", question)
    yard = sent(tmp_path, names=Scrubber([[first], [second], [first, second]][held]))
    yard.waves[WAVE]["lanes"][PARKED]["tokens"] += 1  # the lane is news besides its reason
    names = Scrubber([first, second])
    watch = Follower([Source(tmp_path)], say=print, warn=print, names=names, yard=yard, since=LATER)
    for _ in range(3):
        watch.poll()
    assert [lane["park"]["reason"] for lane in yard.sent("lanes")] == [names.names(question)]


def test_content_that_does_not_read_holds_no_metadata_back(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*args: object) -> None:
        raise ValueError("no log of this shape")

    monkeypatch.setattr("dop_yard.follow.detail_of", broken)
    yard = Yard()
    watch, said = follower(tmp_path, yard, content=True)
    play(Playback(tmp_path, journals()), watch)
    assert stored(yard) == exported(tmp_path) and not watch.waves
    assert any("no log of this shape" in line for line in said)


def test_many_lanes_that_get_their_runs_at_once_stay_within_the_yards_lanes() -> None:
    """As after a long loss of the network: the queued lanes go before those of their runs come."""
    tasks = [f"T-{n}" for n in range(150)]

    def lane(name: str) -> dict[str, Any]:
        return {"key": name, "finished_at": None}

    wave = {"run_id": WAVE, "finished_at": None}
    head = {"source": "recorded", "workflow": {}}
    queued = {f"unit:wave/lanes:{task}": lane(f"unit:wave/lanes:{task}") for task in tasks}
    held = Held(wave=wave, head=head, lanes=dict(queued))
    data = {**head, "wave": wave, "lanes": [lane(f"run-{task}") for task in tasks], "attempts": []}
    yard = Yard()
    yard.waves[WAVE] = {"lanes": queued, "attempts": {}, "details": {}}
    calls = changes(data, held, None)
    assert len(calls) > 1
    for call in calls:
        yard.change(call)
    assert list(yard.waves[WAVE]["lanes"]) == [f"run-{task}" for task in tasks]
    assert len(tasks) <= MAX_LANES < 2 * len(tasks)


def _through_the_cut(start: int) -> str:
    """A reason with `Northwind Distributors` from `start` on."""
    return f"{('go ' * 100)[: start - 2]}o Northwind Distributors and then some more words"


@pytest.mark.parametrize("status", ["interrupted", "failed"])
@pytest.mark.parametrize("start", [138, 150, 157, 158])
def test_a_follow_without_the_name_sends_no_part_of_it_at_the_cut(tmp_path: Path, status: str, start: int) -> None:
    parked(tmp_path, status, _through_the_cut(start))
    yard = sent(tmp_path, names=Scrubber(["Northwind Distributors"]))
    held = yard.waves[WAVE]["lanes"][PARKED]["park"]["reason"]
    assert held.endswith("[name]…")
    untouched = starting(tmp_path, yard, "plain")
    for _ in range(3):
        untouched.poll()
    assert yard.calls == []
    yard.waves[WAVE]["lanes"][PARKED]["tokens"] += 1  # the lane is news besides its reason
    watch = starting(tmp_path, yard, "plain")
    for _ in range(3):
        watch.poll()
    assert [lane["park"]["reason"] for lane in yard.sent("lanes")] == [held]


def test_a_follow_with_the_name_hides_what_the_yard_holds_of_it_at_the_cut(tmp_path: Path) -> None:
    parked(tmp_path, "failed", _through_the_cut(150))
    yard = sent(tmp_path)  # the yard holds the first part of the name
    yard.waves[WAVE]["lanes"][PARKED]["tokens"] += 1
    names = Scrubber(["Northwind Distributors"])
    Follower([Source(tmp_path)], say=print, warn=print, names=names, yard=yard, since=LATER).poll()
    (reason,) = [lane["park"]["reason"] for lane in yard.sent("lanes")]
    assert reason.endswith("o [name]…") and "Nord" not in reason


@pytest.mark.parametrize("level", ["runs", "parent"])
@pytest.mark.parametrize("seen", [False, True])
def test_a_swapped_runs_directory_sends_nothing(tmp_path: Path, level: str, seen: bool) -> None:
    runs, private = tmp_path / "toy" / ".dopflow" / "runs", tmp_path / "private" / ".dopflow" / "runs"
    runs.mkdir(parents=True)
    yard = Yard()
    watch, said = follower(runs, yard, content=True)
    other = Playback(private, journals(units=1))
    other.until(other.times[5])
    if seen:  # `follow` sends the wave of its own directory, and then the other one shows the same run
        own = Playback(runs, journals(units=1))
        own.until(own.times[3])
        watch.poll()
    calls = len(yard.calls)
    swapped = runs if level == "runs" else runs.parent
    swapped.rename(tmp_path / "aside")
    swapped.symlink_to(private if level == "runs" else private.parent)
    watch.poll()
    other.all()
    for _ in range(3):
        watch.poll()
    assert len(yard.calls) == calls and yard.signs == []
    assert len([line for line in said if "symlink" in line]) == 1
    swapped.unlink()
    (tmp_path / "aside").rename(swapped)
    Playback(runs, journals(units=1)).all() if not seen else own.all()
    for _ in range(3):
        watch.poll()
    assert stored(yard) == exported(runs)


def test_a_runs_directory_swapped_during_a_look_sends_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runs, private = tmp_path / "toy", tmp_path / "private"
    yard = Yard()
    watch, _ = follower(runs, yard, content=True)
    own = Playback(runs, journals(units=1))
    own.until(own.times[3])
    watch.poll()
    Playback(private, journals(units=1)).all()
    own.until(own.times[8])
    calls = len(yard.calls)
    held = yard.held

    def swap(run_id: str) -> dict[str, Any] | None:  # between the look at the path and the send
        runs.rename(tmp_path / "aside")
        runs.symlink_to(private)
        return held(run_id)

    monkeypatch.setattr(yard, "held", swap)
    watch.waves[runs, WAVE].held = None
    watch.poll()
    assert len(yard.calls) == calls


OLD = "20261130-1000-0000"


def stub(status: str, finished: str | None = None, started: str = ts(0)) -> dict[str, Any]:
    """What a yard can make up of a wave it never held."""
    wave: dict[str, Any] = {"run_id": OLD, "status": status, "started_at": started, "finished_at": finished}
    wave |= {"tokens": 0, "cost_usd": None, "cost_usd_estimated": None}
    workflow: dict[str, Any] = {"name": "x", "entry": "x", "land": None, "flows": []}
    return {"wave": wave, "source": "recorded", "workflow": workflow, "lanes": {}, "attempts": {}, "details": {}}


@pytest.mark.parametrize("status", ["running", "interrupted", "failed"])
def test_a_wave_the_account_never_held_is_not_sent_for_being_named(tmp_path: Path, status: str) -> None:
    Playback(tmp_path, journals(wave=OLD, later=-90_000)).all()
    yard = Yard()
    yard.waves[OLD] = stub(status, None if status == "running" else ts(5))
    watch, said = follower(tmp_path, yard, content=True)
    for _ in range(4):
        watch.poll()
    assert yard.calls == []
    assert len([line for line in said if "leaves it out" in line]) == 1


def test_a_wave_named_for_one_account_does_not_go_to_the_next(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    Playback(tmp_path, journals(wave=OLD, later=-90_000)).all()
    yard = Yard()
    yard.waves[OLD] = stub("running", started=recording(tmp_path, OLD)["wave"]["started_at"])
    watch, _ = follower(tmp_path, yard)

    def lost(part: dict[str, Any]) -> list[str]:
        raise account.AccountError("the call was lost")

    with monkeypatch.context() as broken:
        broken.setattr(yard, "change", lost)
        watch.poll()
        watch.poll()
    yard.user, yard.waves = "user_2", {}  # `login` as somebody else
    for _ in range(4):
        watch.poll()
    assert not yard.waves


def test_a_removed_wave_stays_away_after_another_login(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=6)
    mine = yard.waves
    del mine[WAVE]
    play(playback, watch, start=6, stop=10)
    yard.user, yard.waves = "user_2", {}
    play(playback, watch, start=10, stop=12)
    yard.user, yard.waves = "user_1", mine
    play(playback, watch, start=12)
    for _ in range(3):
        watch.poll()
    assert WAVE not in yard.waves


def test_a_wave_removed_unnoticed_stays_away_after_another_login(tmp_path: Path) -> None:
    yard = Yard()
    watch, _ = follower(tmp_path, yard)
    playback = Playback(tmp_path, journals())
    play(playback, watch, stop=6)
    mine = yard.waves
    del mine[WAVE]  # no look notices: the login comes first
    yard.user, yard.waves = "user_2", {}
    watch.poll()
    yard.user, yard.waves = "user_1", mine
    play(playback, watch, start=6)
    assert WAVE not in yard.waves


@pytest.mark.parametrize("status", ["running", "interrupted", "failed"])
def test_a_wave_without_a_start_is_not_sent_for_being_named(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    Playback(tmp_path, journals(wave=OLD, later=-90_000)).all()

    def startless(runs_dir: Path, run_id: str | None = None) -> WaveRead | None:
        """As the read model allows it: a wave whose journal tells no start."""
        read = read_wave(runs_dir, run_id)
        assert read is not None
        return read.model_copy(update={"wave": read.wave.model_copy(update={"started_at": None})})

    monkeypatch.setattr("dop_yard.follow.read_wave", startless)
    yard = Yard()
    yard.waves[OLD] = stub(status, None if status == "running" else ts(5))
    yard.waves[OLD]["wave"]["started_at"] = None
    row = {"run_id": OLD, "status": status, "started_at": None}
    monkeypatch.setattr(yard, "listed", lambda: [row])
    watch, said = follower(tmp_path, yard, content=True)
    for _ in range(4):
        watch.poll()
    assert yard.calls == []
    assert len([line for line in said if "leaves it out" in line]) == 1


def _more_tokens(run: Path, step: str, number: int) -> None:
    """One more message in the log of a running step, as the harness writes it."""
    log = run / "logs" / f"{step}-1.log"
    log.parent.mkdir(exist_ok=True)
    usage = {"input_tokens": 1000, "output_tokens": 100}
    message = {"id": f"m{number}", "model": "claude-sonnet-4-5", "content": [], "usage": usage}
    with log.open("a", encoding="utf-8") as lines:
        lines.write(json.dumps({"type": "assistant", "message": message}) + "\n")


@pytest.mark.parametrize("resumed", ["lane", "wave"])
def test_a_resumed_run_of_which_only_the_tokens_move_sends_no_change(tmp_path: Path, resumed: str) -> None:
    events, yard = journals(units=1, wave_steps=2), Yard()
    if resumed == "wave":
        run, step, events = WAVE, "check-2", resumed_after_failing(events)
        start = next(e for e in events[run] if e.get("node_id") == "wave/check-2" and e["event"] == "node_started")
        start.update(harness="claude", model="sonnet", node_type="agent")
    else:
        run, step = next(name for name in events if name != WAVE), "implement"
        walk = events[run]
        at = next(n for n, e in enumerate(walk) if e.get("node_id") == "unit/implement")
        start, reason = walk[at], {"kind": "question", "reason": "which one"}
        parked = {"ts": walk[at - 1]["ts"], "event": "run_completed", "run_id": run, "ok": False, "park": reason}
        events[run] = [*walk[:at], parked, {**walk[0], "ts": start["ts"]}, *walk[at:]]
    playback = Playback(tmp_path, events)
    watch, _ = follower(tmp_path, yard)
    play(playback, watch, stop=playback.times.index(start["ts"]) + 1)
    playback.scheduler(True)
    watch.poll()
    sent, before = len(yard.calls), read_wave(tmp_path, WAVE)

    for number in range(5):
        _more_tokens(tmp_path / run, step, number)
        watch.poll()

    assert read_wave(tmp_path, WAVE) != before  # the tokens did move
    assert len(yard.calls) == sent
    held = yard.waves[WAVE]["wave"]
    assert (held["status"], held["finished_at"]) == ("running", None)


def test_a_wave_with_a_silent_step_is_followed_to_its_end(tmp_path: Path) -> None:
    events, yard = journals(units=1), Yard()
    run = next(name for name in events if name != WAVE)
    at = next(n for n, e in enumerate(events[run]) if e.get("node_id") == "unit/implement")
    started = events[run][at]["ts"]
    silent = {"ts": started, "event": "step_silent", "node_id": "unit/implement", "step_id": "implement", "attempt": 1}
    events[run].insert(at + 1, {**silent, "last_write": started, "log_path": "logs/implement-1.log", "after_min": 10})
    playback = Playback(tmp_path, events)
    watch, said = follower(tmp_path, yard)

    play(playback, watch)

    assert yard.waves[WAVE]["wave"]["status"] == "completed", said
    assert recording(tmp_path, WAVE)["wave"]["status"] == "completed"


def test_a_resumed_wave_that_stops_ends_at_its_latest_event_and_not_at_the_earlier_failure(tmp_path: Path) -> None:
    events, yard = resumed_after_failing(journals(units=1, wave_steps=2)), Yard()
    failed = next(e["ts"] for e in events[WAVE] if e["event"] == "run_completed" and not e["ok"])
    latest = next(e["ts"] for e in events[WAVE] if e.get("node_id") == "wave/check-2" and e["event"] == "node_started")
    playback = Playback(tmp_path, events)
    watch, _ = follower(tmp_path, yard)
    play(playback, watch, stop=playback.times.index(latest) + 1)
    playback.scheduler(True)
    watch.poll()
    playback.scheduler(False)

    watch.poll()
    assert yard.waves[WAVE]["wave"]["finished_at"] is None  # one look of grace
    watch.poll()

    held = yard.waves[WAVE]["wave"]
    assert failed < latest and (held["status"], held["finished_at"]) == ("interrupted", latest)
