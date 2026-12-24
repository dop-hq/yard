"""The JSON the pages read, built from `dopflow.plugin`'s read models.

`wave_payload` is what the live view polls: every lane with its attempts, but each attempt without
its outputs, which `attempt_payload` serves for the one attempt the operator opens.
`workflow_payload` is what the workflow view reads: a workflow file, or the workflow a run journaled,
as dopflow reads it for review.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from dopflow.plugin import (
    AttemptRead,
    RunRead,
    WaveRead,
    read_attempt_log,
    read_attempt_prompt,
    read_experiments,
    read_journaled_workflow,
    read_run,
    read_wave,
    read_workflow,
)

from dop_yard.stopped import settle

ERROR_CHARS = 400
LOG_LINES = 4000  # raw lines of an exec log the page receives, from its end


def _findings_count(outputs: dict[str, Any]) -> int | None:
    found = [v for k, v in outputs.items() if k.endswith(".findings") and isinstance(v, list)]
    return sum(len(v) for v in found) if found else None


def _attempt(a: AttemptRead) -> dict[str, Any]:
    # `warnings=False`: `settle` gives an attempt the status `interrupted`, which the model does not list
    data = a.model_dump(exclude={"outputs", "cmd", "error"}, warnings=False)
    data["findings"] = _findings_count(a.outputs)
    data["output_keys"] = sorted(a.outputs)
    data["error"] = a.error[:ERROR_CHARS] if a.error else None
    return data


def _run(r: RunRead) -> dict[str, Any]:
    data = r.model_dump(exclude={"attempts", "error"})
    data["error"] = r.error[:ERROR_CHARS] if r.error else None
    data["attempts"] = [_attempt(a) for a in r.attempts]
    return data


def _now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _experiments(policy: Path | None) -> tuple[dict[str, Any], str | None]:
    """The policy's experiments as JSON, and why they are missing when the policy does not read."""
    try:
        return {name: e.model_dump() for name, e in read_experiments(policy).items()}, None
    except (OSError, TypeError, ValueError) as exc:
        return {}, str(exc)[:ERROR_CHARS]


def wave_payload(runs_dir: Path, run_id: str | None = None, policy: Path | None = None) -> dict[str, Any] | None:
    """The wave `run_id` names (or the live or latest one) as the page draws it; None without one.

    `experiments` holds the experiments of the policy at `policy`, which name the arms the page
    groups lanes by; `experiments_error` says why they are missing when that policy does not read.
    """
    wave: WaveRead | None = read_wave(runs_dir, run_id)
    if wave is None:
        return None
    wave = settle(wave)
    experiments, experiments_error = _experiments(policy)
    return {
        "now": _now(),
        "live": wave.live,
        "wave": _run(wave.wave),
        "units": [u.model_dump() for u in wave.units],
        "runs": [_run(r) for r in wave.runs],
        "workflow": wave.workflow.model_dump() if wave.workflow is not None else None,
        "experiments": experiments,
        "experiments_error": experiments_error,
    }


def attempt_payload(
    runs_dir: Path, run_id: str, node_id: str, attempt: int, task_id: str | None, started_at: str | None = None
) -> dict[str, Any]:
    """One attempt whole: its read model with outputs, its prompt as sent and its session log.

    `started_at` selects one attempt when a restart recorded the same `(node_id, attempt, task_id)`
    more than once.

    Raises:
        LookupError: no such run or attempt.
    """
    run = read_run(runs_dir, run_id)
    if (wave := read_wave(runs_dir, run_id)) is not None:
        wave = settle(wave)
        run = next((r for r in (wave.wave, *wave.runs) if r.run_id == run_id), run)
    found = [a for a in run.attempts if a.node_id == node_id and a.attempt == attempt and a.task_id == task_id]
    if started_at is not None:
        found = [a for a in found if a.started_at == started_at]
    if not found:
        raise LookupError(f"no attempt {node_id}#{attempt} in run {run_id}")
    log = read_attempt_log(runs_dir, run_id, node_id, attempt, task_id)
    log_data: dict[str, Any] | None = None
    if log is not None:
        lines = log.lines[-LOG_LINES:] if log.lines is not None else None
        log_data = {
            "harness": log.harness,
            "steps": [s.model_dump() for s in log.steps] if log.steps is not None else None,
            "lines": lines,
            "lines_left_out": len(log.lines) - len(lines) if log.lines is not None and lines is not None else 0,
        }
    return {
        "now": _now(),
        "attempt": found[0].model_dump(warnings=False),
        "prompt": read_attempt_prompt(runs_dir, run_id, node_id, attempt, task_id),
        "log": log_data,
    }


def workflow_payload(
    workflow: Path | None, runs_dir: Path, run_id: str | None = None, policy: Path | None = None
) -> dict[str, Any]:
    """The workflow for review: the workflow `run_id` journaled, else the file `workflow`, read with
    `policy` for its routing.

    Raises:
        LookupError: `run_id` names no run, the run journaled no workflow, the workflow file cannot
            be read, or neither a run nor a workflow file is named.
        ValueError: the workflow is no YAML, or holds no YAML mapping.
    """
    if run_id:
        try:
            read = read_journaled_workflow(runs_dir, run_id, policy)
        except TypeError as exc:
            raise ValueError(str(exc)) from exc
        if read is None:
            raise LookupError(f"run {run_id} journaled no workflow, or its copy is gone")
    elif workflow is not None:
        try:
            read = read_workflow(workflow, policy)
        except OSError as exc:
            raise LookupError(f"{workflow}: {exc}") from exc
        except TypeError as exc:
            raise ValueError(str(exc)) from exc
    else:
        raise LookupError("no workflow: start dop yard with --workflow <path>, or name a run with ?run=<id>")
    return {"now": _now(), **read.model_dump()}
