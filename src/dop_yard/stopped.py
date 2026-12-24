"""A wave no scheduler runs: what its journals left open ended with their last event."""

from __future__ import annotations

from dopflow.plugin import RunRead, UnitRead, WaveRead


def _last_event(*runs: RunRead) -> str | None:
    """The latest time the read models give for `runs`; their timestamps sort as text."""
    times = [run.started_at for run in runs]
    times += [time for run in runs for a in run.attempts for time in (a.started_at, a.ended_at)]
    return max((time for time in times if time), default=None)


def _run(run: RunRead, last: str | None) -> RunRead:
    attempts = [
        a if a.ended_at else a.model_copy(update={"status": "interrupted", "ended_at": last or a.started_at})
        for a in run.attempts
    ]
    update: dict[str, object] = {"attempts": attempts}
    if run.finished_at is None:
        update |= {"status": "interrupted", "finished_at": last}
    return run.model_copy(update=update)


def _unit(unit: UnitRead, runs: dict[str, RunRead]) -> UnitRead:
    """A unit the wave left running or waiting stands where its unit run stands; one that never
    started a run stays as it was."""
    if unit.status not in ("running", "waiting") or unit.run_id is None:
        return unit
    run = runs.get(unit.run_id)
    status = "interrupted" if run is None else "ok" if run.status == "completed" else run.status
    return unit.model_copy(update={"status": status})


def settle(wave: WaveRead) -> WaveRead:
    """`wave` as it is while a scheduler runs it. Otherwise nothing in it runs: an unfinished run and
    its open attempts are `interrupted` and end with the last event of that run, the wave run with
    the last event of the whole wave."""
    if wave.live:
        return wave
    runs = [_run(run, _last_event(run)) for run in wave.runs]
    by_id = {run.run_id: run for run in runs}
    return wave.model_copy(
        update={
            "wave": _run(wave.wave, _last_event(wave.wave, *wave.runs)),
            "runs": runs,
            "units": [_unit(unit, by_id) for unit in wave.units],
        }
    )
