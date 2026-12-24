"""Exports the hosted store accepts: names with numbers, crashed waves and lanes per run."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from hosted_waves import FIRST, FIXTURES, SECOND, THIRD, WAVE, WAVES, export

from dop_yard.model import attempt_payload, wave_payload
from dop_yard.recording import recording


def _minute(i: int) -> str:
    return f"2026-12-01T10:{i:02d}:00.000000Z"


@pytest.mark.parametrize("name", WAVES)
def test_the_hosted_stores_fixtures_are_what_the_export_prints(name: str) -> None:
    """`hosted/tests/waves.test.ts` checks these against the store's validation."""
    assert json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8")) == export(name)


def test_names_with_numbers_are_exported() -> None:
    data = export("names")
    assert data["lanes"][0]["tasks"] == ["task_with_number_12"]
    assert data["attempts"][0]["step_id"] == "implement_v2"


@pytest.mark.parametrize(
    "name", ["implement_v2", "task_with_number_12", "implementation2", "e2e_integration", "ATLAS_FEATURE_12"]
)
def test_an_ordinary_name_is_plain(tmp_path: Path, name: str) -> None:
    WAVES["names"](tmp_path)
    journal = tmp_path / FIRST / "events.jsonl"
    journal.write_text(journal.read_text(encoding="utf-8").replace("implement_v2", name), encoding="utf-8")
    assert recording(tmp_path, WAVE)["attempts"][0]["step_id"] == name


@pytest.mark.parametrize(
    ("name", "rule"),
    [
        ("a@b", "path, a URL or an address"),
        ("10.0.0.12", "IPv4"),
        ("fe80::1", "IPv6"),
        ("build.local", "host or a file name"),
        ("sk-abcdefgh1234", "key prefix"),
        ("run_0a1b2c3d4e5f", "letters and digits"),
        ("a" * 81, "80 characters"),
    ],
)
def test_a_refused_name_comes_with_the_rule_it_breaks(tmp_path: Path, name: str, rule: str) -> None:
    WAVES["names"](tmp_path)
    journal = tmp_path / FIRST / "events.jsonl"
    journal.write_text(journal.read_text(encoding="utf-8").replace("implement_v2", name), encoding="utf-8")
    with pytest.raises(ValueError, match=rule):
        recording(tmp_path, WAVE)


def test_a_crashed_wave_exports_its_lanes_as_interrupted() -> None:
    data = export("crashed")
    assert (data["wave"]["status"], data["wave"]["finished_at"]) == ("interrupted", _minute(3))
    lanes = {lane["label"]: lane for lane in data["lanes"]}
    assert [(lanes[t]["status"], lanes[t]["finished_at"], lanes[t]["park"]) for t in ("T-1", "T-2")] == [
        ("interrupted", _minute(1), None),
        ("interrupted", _minute(3), None),
    ]
    assert lanes["T-3"]["status"] == "queued"
    still = [(a["lane"], a["status"], a["ended_at"]) for a in data["attempts"] if a["status"] != "completed"]
    assert still == [(FIRST, "interrupted", _minute(1)), (SECOND, "interrupted", _minute(3))]


def test_a_crashed_wave_shows_its_lanes_as_interrupted_locally(tmp_path: Path) -> None:
    WAVES["crashed"](tmp_path)
    data = wave_payload(tmp_path, WAVE)
    assert data is not None and data["live"] is False
    assert data["wave"]["finished_at"] == _minute(3)
    assert [unit["status"] for unit in data["units"]] == ["interrupted", "interrupted", "waiting"]
    run = next(r for r in data["runs"] if r["run_id"] == FIRST)
    assert (run["status"], run["finished_at"]) == ("interrupted", _minute(1))
    assert (run["attempts"][0]["status"], run["attempts"][0]["ended_at"]) == ("interrupted", _minute(1))
    opened = attempt_payload(tmp_path, FIRST, "build/implement", 1, "T-1")["attempt"]
    assert (opened["status"], opened["ended_at"]) == ("interrupted", _minute(1))


@pytest.mark.parametrize("name", ["pool_twice", "pool_twice_failed", "task_again", "two_pools"])
def test_every_attempt_belongs_to_one_lane(name: str) -> None:
    data = export(name)
    keys = [lane["key"] for lane in data["lanes"]]
    assert len(set(keys)) == len(keys)
    assert {a["lane"] for a in data["attempts"]} <= set(keys)


def test_the_lanes_of_a_pool_that_ran_again() -> None:
    lanes = [(lane["key"], lane["label"], lane["status"], lane["earlier"]) for lane in export("pool_twice")["lanes"]]
    assert lanes == [(THIRD, "T-3", "ok", False), (FIRST, "T-1", "ok", False), (SECOND, "T-2", "ok", False)]


def test_only_a_run_that_a_later_one_replaced_is_earlier() -> None:
    lanes = [(lane["key"], lane["earlier"]) for lane in export("task_again")["lanes"]]
    assert lanes == [(THIRD, False), (FIRST, True), (SECOND, False)]


def test_a_task_that_failed_before_the_pool_ran_again_stays_current() -> None:
    lanes = {lane["label"]: (lane["status"], lane["earlier"]) for lane in export("pool_twice_failed")["lanes"]}
    assert lanes["T-1"] == ("failed", False)


def test_a_waiting_attempt_of_a_dead_wave_keeps_what_it_waited_for(tmp_path: Path) -> None:
    WAVES["waiting"](tmp_path)
    data = wave_payload(tmp_path, WAVE)
    assert data is not None
    held = data["runs"][0]["attempts"][0]
    opened = attempt_payload(tmp_path, FIRST, "build/implement", 1, "T-1")["attempt"]
    for attempt in (held, opened):
        assert (attempt["status"], attempt["waiting"]) == ("interrupted", "account limit")


@pytest.mark.parametrize(
    ("name", "lane_end", "wave_end"),
    [("waiting", 2, 2), ("resumed", 3, 4)],
    ids=["died while an attempt waited", "died after a resume"],
)
def test_a_dead_wave_ends_with_its_last_event_and_each_lane_with_its_own(
    tmp_path: Path, name: str, lane_end: int, wave_end: int
) -> None:
    WAVES[name](tmp_path)
    data = wave_payload(tmp_path, WAVE)
    assert data is not None
    run = next(r for r in data["runs"] if r["run_id"] == FIRST)
    ends = (run["attempts"][0]["ended_at"], run["finished_at"], data["wave"]["finished_at"])
    assert ends == (_minute(lane_end), _minute(lane_end), _minute(wave_end))
    stored = export(name)
    lane = next(lane for lane in stored["lanes"] if lane["label"] == "T-1")
    attempt = next(a for a in stored["attempts"] if a["lane"] == FIRST)
    ends = (attempt["ended_at"], lane["finished_at"], stored["wave"]["finished_at"])
    assert ends == (_minute(lane_end), _minute(lane_end), _minute(wave_end))


def test_the_lanes_of_a_task_in_two_pools() -> None:
    lanes = [(lane["key"], lane["pool"], lane["earlier"]) for lane in export("two_pools")["lanes"]]
    assert lanes == [
        (FIRST, "wave/lanes", False),
        ("unit:wave/lanes:T-2", "wave/lanes", False),
        (SECOND, "wave/fixes", False),
        ("unit:wave/fixes:T-2", "wave/fixes", False),
    ]
