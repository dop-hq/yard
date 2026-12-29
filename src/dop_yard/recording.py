"""The recording of a wave: the metadata that may leave the machine (ADR-0002).

`recording` copies an allowlist of fields out of `dopflow.plugin`'s read models. A field that is not
listed here stays on the machine, one that dopflow adds later included: no prompt, command, output,
error, session log, account, lane, commit or path. The one free text it carries is the reason a task
was parked with, as `public_reason` lets it through, unless the caller asks for `dop_yard.details`.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from dopflow.plugin import AttemptRead, EdgeRead, RunRead, StepRead, UnitRead, WaveRead, read_wave

from dop_yard.credentials import KEY_FORMAT, KEY_PREFIX, holds_credential
from dop_yard.details import Scrubber, details
from dop_yard.stopped import settle

VERSION = 1
REASON_CHARS = 160
PARK_OUTPUT = "task.park"

_NAME = re.compile(r"[\w][\w .:#()+-]{0,79}")
_KIND = re.compile(r"[a-z]+(?:[_-][a-z]+)?")  # `question`, `decision`, `tool-denied`
_SPACE = re.compile(r"\s")
_TOTALS = ("tokens", "cost_usd", "cost_usd_estimated")
# the fields whose words are the recording's or dopflow's own, or the runner the policy names; every
# other text is searched for the hidden names, a field added later included
_FIXED = frozenset(
    {"source", "status", "runner", "type", "node_type", "access", "edge", "started_at", "finished_at", "ended_at"}
)
# what neither a name nor a reason may hold, each with the words a refusal names it by
_PRIVATE = (
    (r"[/\\~@]", "`/`, `\\`, `~` or `@`, as in a path, a URL or an address"),
    (r"\b\d{1,3}(?:\.\d{1,3}){3}\b", "an IPv4 address"),
    (r"(?:[0-9A-Fa-f]{0,4}:){2,}", "an IPv6 address"),
    (r"\b\w[\w-]*\.[A-Za-z]\w*\b", "a dot between words, as in a host or a file name"),
    (KEY_PREFIX.pattern, "a known key prefix and 7 or more characters"),
    (KEY_FORMAT.pattern, "a known key format"),
)
# letters and digits mixed, as in a key or a hash
_MIXED = re.compile(r"\b(?=\w*\d)(?=\w*[A-Za-z])\w{12,}\b")
_WORD_AND_NUMBER = re.compile(r"[A-Za-z]+\d{1,4}")  # `implementation2`
# what a reason may not hold either
_PRIVATE_TEXT = (
    re.compile(r"[\w-]{20,}"),
    re.compile(r"\b[\w-]+:\d{2,5}\b"),  # a host with its port
)


def _public_line(text: str) -> str | None:
    """`text` as one line; None when `public_reason` leaves it out."""
    line = " ".join(text.split())
    if not line.isprintable():  # a control or a direction character
        return None
    if not line or _MIXED.search(line) or any(re.search(pattern, line) for pattern, _ in _PRIVATE):
        return None
    if any(pattern.search(line) for pattern in _PRIVATE_TEXT):
        return None
    # over its lines too: a block scalar is one only there, whatever breaks them
    lines = "\n".join(_SPACE.sub(" ", part) for part in text.splitlines())
    if holds_credential(line) or holds_credential(lines):
        return None
    return line


def _cut_reason(line: str) -> str:
    return line if len(line) <= REASON_CHARS else line[: REASON_CHARS - 1].rstrip() + "…"


def public_reason(text: str, names: Scrubber | None = None) -> str | None:
    """`text` as one line of at most `REASON_CHARS` characters; None when it is empty, holds a
    character that does not print, or holds what looks like a path, an address, a host, a file name or a credential.

    With `names`, the names it hides are replaced. They are searched for in the whole line too, so of
    one that the cut runs through no part stays. The cut itself is the same with and without `names`."""
    line = _public_line(text)
    if line is None:
        return None
    return _cut_reason(line) if names is None else names.names(_cut_reason(line), line)


def _broken_rule(value: str) -> str | None:
    """What keeps `value` from being a plain name; None when it is one. A name is read word by word,
    split at `_` and `-`, so `implement_v2` is no mix of letters and digits as a key is."""
    for pattern, what in _PRIVATE:
        if re.search(pattern, value):
            return f"it holds {what}"
    for word in re.split(r"[\W_]+", value):
        if _MIXED.fullmatch(word) and not _WORD_AND_NUMBER.fullmatch(word):
            return "it holds a word of 12 or more letters and digits mixed, as a key or a hash does"
    if not _NAME.fullmatch(value):
        return "it is longer than 80 characters or holds one that is no letter, digit, space or `._:#()+-`"
    return None


def _name(what: str, value: str) -> str:
    """`value` when it is a plain name. A step, task or flow is not named by a path, an address or a
    key, so one that is stops the export instead of reaching the page."""
    if rule := _broken_rule(value):
        raise ValueError(
            f"the {what} {value!r} is no plain name: {rule}; the recording leaves it out by not being written"
        )
    return value


def _totals(of: RunRead | AttemptRead) -> dict[str, Any]:
    return {key: getattr(of, key) for key in _TOTALS}


def _edge(edge: EdgeRead | None) -> dict[str, Any] | None:
    if edge is None:
        return None
    return {"target": _name("edge target", edge.goto or edge.call or "end"), "max": edge.max}


def _step(step: StepRead) -> dict[str, Any]:
    return {
        "step_id": _name("step", step.step_id),
        "type": _name("step type", step.type),
        "access": step.access,
        "run": _name("flow", step.run) if step.run else None,
        "on_fail": _edge(step.on_fail),
        "on_findings": _edge(step.on_findings),
    }


def _attempt(attempt: AttemptRead) -> dict[str, Any]:
    findings = [v for k, v in attempt.outputs.items() if k.endswith(".findings") and isinstance(v, list)]
    edge = attempt.edge
    return {
        "lane": attempt.run_id,
        "flow": _name("flow", attempt.flow),
        "step_id": _name("step", attempt.step_id),
        "node_type": _name("node type", attempt.node_type),
        "attempt": attempt.attempt,
        "status": attempt.status,
        "started_at": attempt.started_at,
        "ended_at": attempt.ended_at,
        "runner": attempt.runner if attempt.runner and not _broken_rule(attempt.runner) else None,
        **_totals(attempt),
        "findings": sum(len(found) for found in findings) if findings else None,
        "edge": {"edge": edge.edge, "target": _name("edge target", edge.target), "count": edge.count} if edge else None,
    }


def _delivered(attempts: list[AttemptRead]) -> tuple[AttemptRead, dict[str, Any]] | None:
    """The last of `attempts` that delivered `task.park`, with what it delivered."""
    for attempt in reversed(attempts):
        park = attempt.outputs.get(PARK_OUTPUT)
        if isinstance(park, dict):
            return attempt, park
    return None


def _reason(attempts: list[AttemptRead]) -> str:
    """The reason the last parking among `attempts` gave, as it was delivered; empty without one."""
    found = _delivered(attempts)
    return "" if found is None else str(found[1].get("reason") or "")


def park_reason(attempts: list[AttemptRead], names: Scrubber | None = None) -> str | None:
    """The reason the last parking among `attempts` gave, as `public_reason` lets it through; None
    without one."""
    return public_reason(_reason(attempts), names)


def park_spans(attempts: list[AttemptRead], names: Scrubber | None) -> tuple[str, list[tuple[int, int]]]:
    """`park_reason` of `attempts` with no name replaced, empty without one, and the spans of it that
    `names` replaces."""
    line = _public_line(_reason(attempts))
    if line is None:
        return "", []
    plain = _cut_reason(line)
    return plain, names.found(plain, line) if names else []


def _park(run: RunRead | None, status: str, names: Scrubber | None) -> dict[str, Any] | None:
    """Why the lane is parked: the kind and reason its last step delivered as `task.park`, or, for a
    lane held on a step or an account limit, the step alone."""
    if run is None or status not in ("parked", "interrupted"):
        return None
    if found := _delivered(run.attempts):
        attempt, park = found
        kind = str(park.get("kind") or "")
        return {
            "kind": kind if _KIND.fullmatch(kind) and public_reason(kind) else "question",
            "step": _name("step", attempt.step_id),
            "reason": park_reason(run.attempts, names),
        }
    step = _name("step", run.attempts[-1].step_id) if run.attempts else None
    return {"kind": "waiting", "step": step, "reason": None}


def _lane(
    run: RunRead | None, unit: UnitRead | None, order: int, earlier: bool, held: str, names: Scrubber | None
) -> dict[str, Any]:
    """The lane of `run`, or of a `unit` without one. `held` is the status the journals give it, which
    says whether it parked: a lane that a crash left running did not. `names` hides in its park reason."""
    if unit is not None and not earlier:
        status = "queued" if unit.status == "waiting" and run is None else unit.status
    else:  # the lane of a run that no unit holds
        assert run is not None
        status = held = "ok" if run.status == "completed" else run.status
    tasks = unit.tasks if unit is not None else run.tasks if run is not None else []
    if unit is not None:
        label = unit.id
    else:
        assert run is not None
        label = run.run_id if not tasks else tasks[0] if len(tasks) == 1 else f"{tasks[0]} +{len(tasks) - 1}"
    return {
        "key": run.run_id if run is not None else f"unit:{unit.pool if unit else ''}:{label}",
        "label": _name("lane", label),
        "tasks": [_name("task", task) for task in tasks],
        "order": order,
        "pool": _pool(unit),
        "earlier": earlier,
        "status": status,
        "park": _park(run, held, names),
        "started_at": run.started_at if run is not None else None,
        "finished_at": run.finished_at if run is not None else None,
        **(_totals(run) if run is not None else {"tokens": 0, "cost_usd": None, "cost_usd_estimated": None}),
    }


def _lanes(wave: WaveRead, held: WaveRead, names: Scrubber | None) -> list[dict[str, Any]]:
    """One lane for every unit run of `wave`, and one for every unit without a run; `held` is the
    wave as its journals tell it, and `names` hides in the park reasons. A run that no unit holds is
    `earlier` only when a unit or a later run covers each of its tasks; it stands before the first unit
    that shares a task with it, else behind all units. A run with a task that neither covers is that
    task's latest, as after a pool ran again with other tasks, and stands behind all units. A run that
    two pools hold stands with the later one."""
    runs = {run.run_id: run for run in wave.runs}
    pools = list(dict.fromkeys(unit.pool for unit in wave.units))
    units = sorted(wave.units, key=lambda unit: (pools.index(unit.pool), unit.order))
    statuses = {(unit.pool, unit.id): unit.status for unit in held.units}
    holder = {unit.run_id: unit for unit in units if unit.run_id in runs}
    earlier: dict[tuple[str, str], list[RunRead]] = {}
    alone: list[tuple[RunRead, bool]] = []  # with whether it is an earlier one
    held_tasks = {task for unit in units for task in unit.tasks}
    for at, run in enumerate(wave.runs):  # oldest first
        if run.run_id in holder:
            continue
        covered = held_tasks.union(*(later.tasks for later in wave.runs[at + 1 :]))
        replaced = set(run.tasks) <= covered
        unit = next((u for u in units if set(u.tasks) & set(run.tasks)), None)
        if replaced and unit:
            earlier.setdefault((unit.pool, unit.id), []).append(run)
        else:
            alone.append((run, replaced))
    lanes: list[dict[str, Any]] = []
    for order, unit in enumerate(units, start=1):
        status = statuses[unit.pool, unit.id]
        lanes += [_lane(run, unit, order, True, status, names) for run in earlier.get((unit.pool, unit.id), [])]
        latest = runs.get(unit.run_id) if unit.run_id else None
        if latest is None or holder[latest.run_id] is unit:
            lanes.append(_lane(latest, unit, order, False, status, names))
    for order, (run, replaced) in enumerate(alone, start=len(units) + 1):
        lanes.append(_lane(run, None, order, replaced, run.status, names))
    return lanes


def _pool(unit: UnitRead | None) -> str | None:
    """The pool's node id `<flow>/<step>`, each half checked as a name."""
    if unit is None:
        return None
    return "/".join(_name("pool", part) for part in unit.pool.split("/", 1))


def snapshot(read: WaveRead, names: Scrubber | None = None) -> dict[str, Any]:
    """The recording of `read` as it stands, without content. A wave that a scheduler runs has the
    status `running` and no end; one that none runs is settled (`dop_yard.stopped`). With `names`, the
    names it hides are replaced in the park reasons.

    Raises:
        ValueError: a name in the wave is a path, an address or a key, or one that `names` hides.
    """
    wave = settle(read)
    workflow = wave.workflow
    running = wave.live and wave.wave.finished_at is None
    data: dict[str, Any] = {
        "version": VERSION,
        "source": "recorded",
        "wave": {
            "run_id": wave.wave.run_id,
            "status": "running" if running else wave.wave.status,
            "started_at": wave.wave.started_at,
            "finished_at": wave.wave.finished_at,
            **_totals(wave.wave),
        },
        "workflow": {
            "name": _name("workflow", workflow.name if workflow else wave.wave.workflow),
            "entry": _name("flow", workflow.entry if workflow else wave.wave.entry),
            "land": _name("flow", workflow.land) if workflow and workflow.land else None,
            "flows": [
                {"name": _name("flow", name), "steps": [_step(step) for step in steps]}
                for name, steps in (workflow.flows if workflow else {}).items()
            ],
        },
        "lanes": _lanes(wave, read, names),
        "attempts": [_attempt(attempt) for run in (wave.wave, *wave.runs) for attempt in run.attempts],
    }
    if names is not None:
        _check_names(data, names)
    return data


def recording(
    runs_dir: Path, run_id: str | None = None, scrub: Scrubber | None = None, names: Scrubber | None = None
) -> dict[str, Any]:
    """The ended wave `run_id` names, or the latest one, as the hosted yard stores it; with `scrub`,
    also what its attempts read and wrote, for a wave whose content may be public (`dop_yard.details`).
    Without `scrub`, `names` replaces the names it hides in the park reasons.

    Raises:
        LookupError: no such wave.
        ValueError: the wave still runs, or a name in it is a path, an address or a key.
    """
    wave = read_wave(runs_dir, run_id)
    if wave is None:
        raise LookupError(f"no wave {run_id}" if run_id else "no wave in the runs directory")
    if wave.live:
        raise ValueError(f"wave {wave.wave.run_id} still runs; export it once it has ended")
    data = snapshot(wave, scrub or names)
    if scrub is not None:
        data["details"] = details(runs_dir, settle(wave), scrub)
    return data


def _texts(value: Any, field: str = "", key: str = "") -> Iterator[tuple[str, str]]:
    """Each text of the recording `value` whose words come from outside, with the field it stands in."""
    if isinstance(value, dict):
        for name, item in value.items():
            yield from _texts(item, f"{field}.{name}" if field else name, name)
    elif isinstance(value, list):
        for at, item in enumerate(value):
            yield from _texts(item, f"{field}[{at}]", key)
    elif isinstance(value, str) and key not in _FIXED and (key, value) != ("target", "end"):
        yield field, value.removeprefix("unit:") if key == "key" else value


def _check_names(data: dict[str, Any], scrub: Scrubber) -> None:
    """Stop the export when a name stands in a text from outside, such as a task id or a name of the
    workflow: a replacement there would tear lanes, steps and attempts apart. In the park reasons the
    names are replaced already (`park_reason`). A name given to hide, unlike the user's own, may stand
    nowhere else either."""
    for field, text in _texts(data):
        if found := scrub.named(text):
            raise ValueError(f"{found!r} stands in {field} ({text!r}), which is not replaced; rename it there")
    if found := scrub.given(json.dumps(data, ensure_ascii=False)):
        raise ValueError(
            f"{found!r} stands in the recording outside its names, as in a runner, a status or the name of a field; "
            "do not hide it"
        )
