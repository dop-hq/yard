"""Waves whose exports the hosted store has to accept, and the fixtures its tests load.

`tests/test_export.py` keeps the fixtures equal to what the export prints, and `tests/test_follow.py`
keeps `follow.json` equal to what `dop-yard follow` sends. Write them with

    uv run python tests/hosted_waves.py
"""

from __future__ import annotations

import json
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from follow_waves import SINCE, Playback, Yard, journals
from follow_waves import WAVE as FOLLOWED
from test_recording import _done, _start, _write

from dop_yard.follow import Follower, Source
from dop_yard.recording import recording

FIXTURES = Path(__file__).parent.parent / "hosted" / "tests" / "fixtures"
WAVE = "20261201-1000-aaaa"
FIRST = "20261201-1001-bbbb"
SECOND = "20261201-1001-cccc"
THIRD = "20261201-1001-dddd"
POOL = {"node_id": "wave/lanes"}
FIXES = {"node_id": "wave/fixes"}


def _unit(pool: dict[str, str], unit: str, run: str) -> dict[str, Any]:
    return {"event": "unit_run_started", **pool, "unit": unit, "run_id": run, "lane": f"lane-{unit}"}


def _ended(pool: dict[str, str], unit: str, run: str, status: str = "ok") -> dict[str, Any]:
    ids = {**pool, "unit": unit, "run_id": run}
    return {"event": "unit_run_ended", **ids, "landed": status == "ok", "status": status}


def _wave(runs: Path, tasks: list[str], events: list[dict[str, Any]], done: bool = True) -> None:
    started = {"event": "run_started", "run_id": WAVE, "workflow": "toy", "entry": "wave", "wave_units": tasks}
    end = [{"event": "run_completed", "run_id": WAVE, "ok": True}] if done else []
    _write(runs / WAVE, [started, *events, *end])


def _run(runs: Path, run: str, events: list[dict[str, Any]], done: bool = True) -> None:
    started = {"event": "run_started", "run_id": run, "workflow": "toy", "entry": "build", "wave_run": WAVE}
    end = [{"event": "run_completed", "run_id": run, "ok": True}] if done else []
    _write(runs / run, [started, *events, *end])


def _pass(task: str, step: str = "implement") -> list[dict[str, Any]]:
    return [_start(task, step), _done(task, step)]


def names(runs: Path) -> None:
    """A step and a task named with a number."""
    task = "task_with_number_12"
    _wave(runs, [task], [{"event": "pool_started", **POOL, "units": [task]}, _unit(POOL, task, FIRST)])
    _run(runs, FIRST, _pass(task, "implement_v2"))


def crashed(runs: Path) -> None:
    """`dop` died while two lanes ran and a third waited for one."""
    units = [_unit(POOL, "T-1", FIRST), _unit(POOL, "T-2", SECOND)]
    _wave(
        runs, ["T-1", "T-2", "T-3"], [{"event": "pool_started", **POOL, "units": ["T-1", "T-2", "T-3"]}, *units], False
    )
    _run(runs, FIRST, [_start("T-1", "implement")], False)
    _run(runs, SECOND, [*_pass("T-2"), _start("T-2", "review")], False)


def pool_twice(runs: Path) -> None:
    """A pool that runs again with other tasks."""
    _wave(
        runs,
        ["T-1", "T-2"],
        [
            {"event": "pool_started", **POOL, "units": ["T-1", "T-2"]},
            _unit(POOL, "T-1", FIRST),
            _unit(POOL, "T-2", SECOND),
            _ended(POOL, "T-1", FIRST),
            _ended(POOL, "T-2", SECOND),
            {"event": "pool_ended", **POOL, "landed": ["T-1", "T-2"], "not_landed": []},
            {"event": "pool_started", **POOL, "units": ["T-3"]},
            _unit(POOL, "T-3", THIRD),
            _ended(POOL, "T-3", THIRD),
        ],
    )
    for run, task in ((FIRST, "T-1"), (SECOND, "T-2"), (THIRD, "T-3")):
        _run(runs, run, _pass(task))


def _rounds(runs: Path, rounds: list[list[tuple[str, str]]]) -> None:
    """One pool that runs once per round, each round with its `(task, unit run)` pairs."""
    events: list[dict[str, Any]] = []
    for units in rounds:
        tasks = [task for task, _ in units]
        events.append({"event": "pool_started", **POOL, "units": tasks})
        events += [part for task, run in units for part in (_unit(POOL, task, run), _ended(POOL, task, run))]
        events.append({"event": "pool_ended", **POOL, "landed": tasks, "not_landed": []})
    _wave(runs, [task for task, _ in rounds[0]], events)


def pool_twice_failed(runs: Path) -> None:
    """A pool that runs again with other tasks after one of the first round failed."""
    _rounds(runs, [[("T-1", FIRST), ("T-2", SECOND)], [("T-3", THIRD)]])
    _run(runs, FIRST, [*_pass("T-1"), {"event": "run_completed", "run_id": FIRST, "ok": False}], False)
    _run(runs, SECOND, _pass("T-2"))
    _run(runs, THIRD, _pass("T-3"))


def task_again(runs: Path) -> None:
    """A task that two rounds of a pool ran, before the pool ran another one."""
    _rounds(runs, [[("T-1", FIRST)], [("T-1", SECOND)], [("T-3", THIRD)]])
    for run, task in ((FIRST, "T-1"), (SECOND, "T-1"), (THIRD, "T-3")):
        _run(runs, run, _pass(task))


def waiting(runs: Path) -> None:
    """`dop` died while an attempt waited for its account's limit."""
    _wave(runs, ["T-1"], [{"event": "pool_started", **POOL, "units": ["T-1"]}, _unit(POOL, "T-1", FIRST)], False)
    held = {"event": "node_waiting", "node_id": "build/implement", "task_id": "T-1", "reason": "account limit"}
    _run(runs, FIRST, [_start("T-1", "implement"), held], False)


def resumed(runs: Path) -> None:
    """`dop` died after a resume went on with an attempt that had waited, and another lane had ended."""
    units = [_unit(POOL, "T-1", FIRST), _unit(POOL, "T-2", SECOND), _ended(POOL, "T-2", SECOND)]
    _wave(runs, ["T-1", "T-2"], [{"event": "pool_started", **POOL, "units": ["T-1", "T-2"]}, *units], False)
    held = {"event": "node_waiting", "node_id": "build/implement", "task_id": "T-1", "reason": "account limit"}
    _run(runs, FIRST, [_start("T-1", "implement"), held, _start("T-1", "implement")], False)
    _run(runs, SECOND, _pass("T-2"))


def two_pools(runs: Path) -> None:
    """A second pool takes a task the first did not land, and one that no pool started."""
    _wave(
        runs,
        ["T-1", "T-2"],
        [
            {"event": "pool_started", **POOL, "units": ["T-1", "T-2"]},
            _unit(POOL, "T-1", FIRST),
            _ended(POOL, "T-1", FIRST, "failed"),
            {"event": "pool_started", **FIXES, "units": ["T-1", "T-2"]},
            _unit(FIXES, "T-1", SECOND),
            _ended(FIXES, "T-1", SECOND),
        ],
    )
    for run in (FIRST, SECOND):
        _run(runs, run, _pass("T-1"))


WAVES: dict[str, Callable[[Path], None]] = {
    f.__name__: f for f in (names, crashed, waiting, resumed, pool_twice, pool_twice_failed, task_again, two_pools)
}


def export(name: str) -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as tmp:
        WAVES[name](Path(tmp))
        return recording(Path(tmp), WAVE)


def followed() -> dict[str, Any]:
    """What `follow` sends of a wave of 214 attempts from its start to its end, looking after every
    event, and what `push` sends of it once it ended."""
    with tempfile.TemporaryDirectory() as tmp:
        yard, warned = Yard(), list[str]()
        watch = Follower([Source(Path(tmp))], say=lambda _: None, warn=warned.append, yard=yard, since=SINCE)
        playback = Playback(Path(tmp), journals(units=26, wave_steps=6))
        for at in playback.times:
            playback.until(at)
            watch.poll()
        assert not warned and not watch.waves, warned
        return {"calls": yard.calls, "pushed": recording(Path(tmp), FOLLOWED)}


if __name__ == "__main__":
    FIXTURES.mkdir(exist_ok=True)
    for name in WAVES:
        (FIXTURES / f"{name}.json").write_text(json.dumps(export(name), indent=1) + "\n", encoding="utf-8")
    (FIXTURES / "follow.json").write_text(json.dumps(followed(), separators=(",", ":")) + "\n", encoding="utf-8")
