"""Waves that play forward one event at a time, and a yard in memory that takes their changes.

`Playback` writes the journals of a wave as they stand at a time, with the scheduler state that says
it runs. `Yard` answers as `dop_yard.account` does to `dop_yard.follow`, keeping what
`recordings:change` would keep (`hosted/convex/recordings.ts`).
"""

from __future__ import annotations

import json
import os
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from dop_yard import account

SAMPLE = Path(__file__).parent / "fixtures" / "sample"
SINCE = datetime(2026, 12, 1, 9, tzinfo=UTC)  # when `follow` started, before every wave here
WAVE = "20261201-1000-aaaa"
NEXT = "20261201-2000-bbbb"
MAX_LANES = 200  # of one wave at the yard (hosted/convex/recording.ts)
STEPS = ("plan", "implement", "gate", "review", "implement", "gate", "commit", "merge")


def ts(seconds: float, start: datetime = datetime(2026, 12, 1, 10, tzinfo=UTC)) -> str:
    return (start + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _attempt(node: str, task: str | None, number: int, at: float, took: float) -> list[dict[str, Any]]:
    flow, step = node.split("/")
    agent = step in ("plan", "implement", "review")
    base: dict[str, Any] = {"node_id": node, "task_id": task}
    start = {
        **base,
        "ts": ts(at),
        "event": "node_started",
        "flow": flow,
        "step_id": step,
        "module": step,
        "node_type": "agent" if agent else "exec",
        "attempt": number,
        "prompt_path": f"artifacts/{step}-{number}.md" if agent else None,
        "log_path": f"logs/{step}-{number}.log",
        **({"harness": "claude", "model": "sonnet", "account": "seat-of-someone"} if agent else {}),
    }
    found = [{"severity": "medium", "file": "a.py", "line": 1, "title": "one", "body": "two"}]
    outputs: dict[str, Any] = {"review.findings": found} if step == "review" else {}
    end: dict[str, Any] = {**base, "ts": ts(at + took), "event": "node_completed", "exit_code": 0, "outputs": outputs}
    if agent:
        end |= {"tokens": 123_456, "cost_usd": 0.4321}
    events = [start, end]
    if step == "review":
        edge = {**base, "ts": end["ts"], "event": "edge_taken", "flow": flow, "step_id": step}
        events.append({**edge, "edge": "on_findings", "target": "implement", "count": 1})
    return events


def resumed_after_failing(events: dict[str, list[dict[str, Any]]]) -> dict[str, list[dict[str, Any]]]:
    """`events` of a wave with two steps of its own, whose wave run fails before the second one and is
    resumed, as `dop resume` continues it: the same run, with its first start."""
    run_id, walk = next(iter(events.items()))
    at = next(n for n, event in enumerate(walk) if str(event.get("node_id")) == "wave/check-2")
    ended = {"ts": walk[at - 1]["ts"], "event": "run_completed", "run_id": run_id, "ok": False}
    again = {**next(event for event in walk if event["event"] == "run_started"), "ts": walk[at]["ts"]}
    return {**events, run_id: [*walk[:at], ended, again, *walk[at:]]}


def journals(
    units: int = 2, steps: tuple[str, ...] = STEPS, wave_steps: int = 1, wave: str = WAVE, later: float = 0
) -> dict[str, list[dict[str, Any]]]:
    """The journals of a wave of `units` tasks, three at a time, each walking `steps`, then
    `wave_steps` of the wave's own; `later` moves the whole wave by that many seconds."""
    tasks = [f"T-{n + 1}" for n in range(units)]
    pool = {"node_id": "wave/lanes"}
    run_of = {task: f"{wave[:13]}-u{n:03d}" for n, task in enumerate(tasks)}
    started = {"event": "run_started", "run_id": wave, "workflow": "toy", "entry": "wave", "wave_units": tasks}
    workflow = {"path": "workflow.yaml", "sha256": "0", "copy_path": "artifacts/workflow.yaml"}
    events: list[dict[str, Any]] = [
        {"ts": ts(later), **started, "workflow_file": workflow},
        {"ts": ts(later + 1), "event": "pool_started", **pool, "units": tasks},
    ]
    found: dict[str, list[dict[str, Any]]] = {}
    free = [later + 2.0, later + 12.0, later + 22.0]
    for task in tasks:
        run = run_of[task]
        at = min(free)
        lane = free.index(at)
        ids = {**pool, "unit": task, "run_id": run}
        events.append({"ts": ts(at), "event": "unit_run_started", **ids, "lane": f"lane-{task}"})
        walk: list[dict[str, Any]] = [
            {"ts": ts(at), "event": "run_started", "run_id": run, "workflow": "toy", "entry": "unit", "wave_run": wave}
        ]
        count: dict[str, int] = {}
        for step in steps:
            count[step] = count.get(step, 0) + 1
            walk += _attempt(f"unit/{step}", task, count[step], at + 1, 60)
            at += 62
        walk.append({"ts": ts(at), "event": "run_completed", "run_id": run, "ok": True})
        events.append({"ts": ts(at), "event": "unit_run_ended", **ids, "landed": True, "status": "ok"})
        found[run] = walk
        free[lane] = at + 1
    at = max(free)
    events.append({"ts": ts(at), "event": "pool_ended", **pool, "landed": tasks, "not_landed": []})
    for n in range(wave_steps):
        events += _attempt(f"wave/check-{n + 1}", None, 1, at + 1, 60)
        at += 62
    events.append({"ts": ts(at + 1), "event": "run_completed", "run_id": wave, "ok": True})
    return {wave: sorted(events, key=lambda event: str(event["ts"])), **found}


class Playback:
    """Writes the journals of a wave under `runs` as they stand at a time of it."""

    def __init__(self, runs: Path, events: dict[str, list[dict[str, Any]]]) -> None:
        self.runs, self.events = runs, events
        self.wave = next(iter(events))
        self.written: dict[str, int] = {}

    @property
    def times(self) -> list[str]:
        return sorted({str(event["ts"]) for walk in self.events.values() for event in walk})

    def scheduler(self, live: bool) -> None:
        state = {"pid": os.getpid(), "wave": self.wave, "stopped_at": None if live else ts(0)}
        (self.runs / "scheduler.json").write_text(json.dumps(state), encoding="utf-8")

    def _content(self, run: Path, event: dict[str, Any]) -> None:
        for name, text in (
            (event.get("prompt_path"), f"# {event['step_id']} in /home/someone/work for someone@example.com\n"),
            (event.get("log_path"), f"$ {event['step_id']}\nacme: ok\n"),
        ):
            if name:
                (run / name).parent.mkdir(exist_ok=True)
                (run / name).write_text(text, encoding="utf-8")

    def until(self, at: str) -> None:
        """Write what happened up to `at`; the scheduler runs while the wave has not completed."""
        self.runs.mkdir(parents=True, exist_ok=True)
        for run_id, walk in self.events.items():
            done = [event for event in walk if str(event["ts"]) <= at]
            if len(done) == self.written.get(run_id, 0):
                continue
            run = self.runs / run_id
            (run / "artifacts").mkdir(parents=True, exist_ok=True)
            if run_id == self.wave:
                shutil.copyfile(SAMPLE / "workflow.yaml", run / "artifacts" / "workflow.yaml")
            for event in done[self.written.get(run_id, 0) :]:
                if event["event"] == "node_started":
                    self._content(run, event)
            lines = "".join(json.dumps({k: v for k, v in event.items() if v is not None}) + "\n" for event in done)
            (run / "events.jsonl").write_text(lines, encoding="utf-8")
            self.written[run_id] = len(done)
        self.scheduler(not any(event["event"] == "run_completed" for event in self.events[self.wave][: self.count]))

    @property
    def count(self) -> int:
        return self.written.get(self.wave, 0)

    def all(self) -> None:
        self.until(self.times[-1])


Key = tuple[str, str, str, str]


def key(row: dict[str, Any]) -> Key:
    return (row["lane"], row["flow"], row["step_id"], row["started_at"])


class Yard:
    """The account of one user in memory."""

    def __init__(self) -> None:
        self.waves: dict[str, dict[str, Any]] = {}
        self.calls: list[dict[str, Any]] = []
        self.asked: list[str] = []
        self.user = "user_1"
        self.down: str | None = None  # why no call arrives
        self.deaf = False  # calls arrive, their answers do not
        self.refuses: str | None = None  # why the yard takes no content
        self.takes = 0  # how many contents it takes before that
        self.dropped: list[str] = []
        self.signs: list[str] = []  # the waves a sign of life came for
        self.tries = 0  # every sign of life that was sent, whether it arrived or not
        self.unsigned: str | None = None  # why the yard takes no sign of life

    def _reach(self, what: str) -> None:
        if self.down:
            raise account.AccountError(self.down)
        self.asked.append(what)

    def whoami(self) -> tuple[str, str]:
        return "https://yard.example", self.user

    def wave_url(self, run_id: str) -> str:
        return f"https://yard.example/?wave={run_id}"

    def held(self, run_id: str) -> dict[str, Any] | None:
        self._reach("held")
        wave = self.waves.get(run_id)
        if wave is None:
            return None
        answer = {name: wave[name] for name in ("wave", "source", "workflow")}
        content = [dict(zip(("lane", "flow", "step_id", "started_at"), k, strict=True)) for k in wave["details"]]
        rows = {name: list(wave[name].values()) for name in ("lanes", "attempts")}
        sent: dict[str, Any] = json.loads(json.dumps({**answer, **rows, "content": content}))
        return sent

    def alive(self, run_id: str) -> None:
        self.tries += 1
        self._reach("alive")
        if self.unsigned:
            raise account.Refused(self.unsigned)
        self.signs.append(run_id)

    def unfinished(self) -> list[str]:
        self._reach("unfinished")
        return [run_id for run_id, wave in self.waves.items() if wave["wave"]["finished_at"] is None]

    def listed(self) -> list[dict[str, Any]]:
        """As `waves:list`: the latest `20` waves, the latest first."""
        self._reach("listed")
        rows = sorted((wave["wave"] for wave in self.waves.values()), key=lambda row: row["started_at"], reverse=True)
        return [{name: row[name] for name in ("run_id", "status", "started_at")} for row in rows[:20]]

    def change(self, part: dict[str, Any]) -> list[str]:
        self._reach("change")
        if self.refuses and part["details"] and len(self.sent("details")) + len(part["details"]) > self.takes:
            raise account.Refused(self.refuses)
        part = json.loads(json.dumps(part))
        run_id = part["run_id"]
        if run_id not in self.waves:
            if "head" not in part:
                raise account.Refused(f"your account holds no wave {run_id}")
            self.waves[run_id] = {"lanes": {}, "attempts": {}, "details": {}}
        self.calls.append(part)
        wave = self.waves[run_id]
        wave.update(part.get("head", {}))
        if "wave" in part:
            wave["wave"] = part["wave"]
        for gone in part["gone"]:
            wave["lanes"].pop(gone, None)
        if len({*wave["lanes"], *(lane["key"] for lane in part["lanes"])}) > MAX_LANES:
            raise account.Refused(f"a recording holds at most {MAX_LANES} lanes")
        wave["lanes"].update({lane["key"]: lane for lane in part["lanes"]})
        for attempt in part["attempts"]:
            wave["attempts"][key(attempt)] = attempt
            if attempt["ended_at"] is None:
                wave["details"].pop(key(attempt), None)
        lanes = {run_id, *wave["lanes"]}
        assert all(attempt["lane"] in lanes for attempt in part["attempts"])
        for detail in part["details"]:
            assert key(detail) in wave["attempts"]
            wave["details"][key(detail)] = detail
        if self.deaf:
            raise account.AccountError("the answer was lost")
        return self.dropped

    def sent(self, name: str) -> list[Any]:
        """Every row of `name` that any call carried."""
        return [row for call in self.calls for row in call[name]]
