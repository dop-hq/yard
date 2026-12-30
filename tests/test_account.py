"""The commands for an account at a hosted yard, against a yard and a WorkOS that run in this test."""

from __future__ import annotations

import base64
import json
import stat
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

import pytest
from dopflow.cli import app as dop
from follow_waves import SINCE, Playback, Yard, journals
from follow_waves import WAVE as RUNNING
from hosted_waves import WAVE, WAVES
from typer.testing import CliRunner

from dop_yard import account, settings
from dop_yard.cli import app
from dop_yard.details import Scrubber
from dop_yard.follow import Follower, Source
from dop_yard.recording import recording

run = CliRunner().invoke


def token(number: int, lasts: float = 300) -> str:
    claims = {"sub": "user_1", "sid": "session_1", "exp": time.time() + lasts, "number": number}
    return f"h.{base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')}.s"


class Hosted:
    """Answers as Convex and as WorkOS, and keeps what it was asked."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any], str | None]] = []
        self.pending: list[str] = []
        self.issued = 0
        self.lasts = 300.0
        self.fail: dict[str, tuple[int, Any]] = {}
        self.client: Any = {"id": "client_1", "open": False}
        self.me: Any = {"user": "user_1", "admitted": True, "stored": 1_240_000, "quota": 10_000_000}
        self.dropped: list[str] = []
        self.yard = Yard()  # what `follow` sends

    def follows(self, path: str, args: dict[str, Any]) -> tuple[int, Any]:
        try:
            if path == "recordings:change":
                value: Any = {"dropped": self.yard.change(args)}
            elif path == "recordings:held":
                value = self.yard.held(args["run_id"])
            elif path == "recordings:alive":
                self.yard.alive(args["run_id"])
                value = None
            elif path == "waves:list":
                value = self.yard.listed()
            else:
                value = self.yard.unfinished()
        except account.Refused as exc:
            return 560, {"status": "error", "errorMessage": "Uncaught", "errorData": str(exc)}
        return 200, {"status": "success", "value": value}

    def tokens(self) -> dict[str, str]:
        self.issued += 1
        return {"access_token": token(self.issued, self.lasts), "refresh_token": f"refresh-{self.issued}"}

    def answer(self, path: str, args: dict[str, Any], bearer: str | None) -> tuple[int, Any]:
        self.calls.append((path, args, bearer))
        if path in self.fail:
            return self.fail[path]
        if path == "authorize/device":
            uri = "https://sign.example/device?user_code=AB-CD"
            return 200, {
                "device_code": "secret-device-code",
                "user_code": "AB-CD",
                "verification_uri_complete": uri,
                "expires_in": 300,
                "interval": 5,
            }
        if path == "authenticate":
            if args["grant_type"] == "refresh_token" and args["refresh_token"] != f"refresh-{self.issued}":
                return 400, {"error": "invalid_grant"}
            return (400, {"error": self.pending.pop(0)}) if self.pending else (200, self.tokens())
        if path in ("recordings:alive", "recordings:change", "recordings:held", "recordings:unfinished", "waves:list"):
            return self.follows(path, args)
        values = {
            "access:client": self.client,
            "access:me": self.me if bearer else None,
            "recordings:push": {"dropped": self.dropped},
            "recordings:pushMore": {"dropped": self.dropped},
            "recordings:discard": 1,
        }
        return 200, {"status": "success", "value": values[path]}

    def asked(self, path: str) -> list[dict[str, Any]]:
        return [args for asked, args, _ in self.calls if asked == path]


@pytest.fixture
def hosted(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[tuple[Hosted, str]]:
    state = Hosted()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers["Content-Length"])).decode()
            if self.path.startswith("/workos/"):
                path, args = self.path.removeprefix("/workos/"), {k: v[0] for k, v in parse_qs(body).items()}
            else:
                sent = json.loads(body)
                path, args = sent["path"], sent["args"]
            bearer = self.headers["Authorization"]
            status, answer = state.answer(path, args, bearer.removeprefix("Bearer ") if bearer else None)
            self.reply(status, answer)

        def do_GET(self) -> None:
            state.calls.append((self.path, {}, None))
            self.send_response(302)
            self.send_header("Location", "https://elsewhere.example/")
            self.end_headers()

        def reply(self, status: int, answer: Any) -> None:
            self.send_response(status)
            self.end_headers()
            self.wfile.write(answer if isinstance(answer, bytes) else json.dumps(answer).encode())

        def log_message(self, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}"
    monkeypatch.setattr(account, "WORKOS", f"{url}/workos")
    monkeypatch.setattr(account, "SESSION", tmp_path / "config" / "yard-session.json")
    monkeypatch.setattr("dop_yard.account.time.sleep", lambda _: None)
    yield state, url
    server.shutdown()
    server.server_close()


def _login(url: str) -> None:
    result = run(app, ["login", "--yard", url])
    assert result.exit_code == 0, result.output


@pytest.fixture
def runs(tmp_path: Path) -> list[str]:
    """The options of a command that reads one ended wave."""
    WAVES["names"](tmp_path / "runs")
    return ["--runs-dir", str(tmp_path / "runs")]


def test_login_shows_the_code_and_keeps_the_session_for_its_user_alone(hosted: tuple[Hosted, str]) -> None:
    state, url = hosted
    state.pending = ["authorization_pending", "slow_down", "authorization_pending"]
    result = run(app, ["login", "--yard", url])
    assert result.exit_code == 0
    assert "https://sign.example/device?user_code=AB-CD" in result.output
    assert "signed in as user_1" in result.output
    assert "secret-device-code" not in result.output and "refresh-1" not in result.output
    assert stat.S_IMODE(account.SESSION.stat().st_mode) == 0o600
    assert json.loads(account.SESSION.read_text())["yard"] == url
    assert [path for path, _, bearer in state.calls if bearer] == ["access:me"]


@pytest.mark.parametrize(
    ("error", "said"),
    [("access_denied", "was declined"), ("expired_token", "expired_token"), ("invalid_grant", "invalid_grant")],
)
def test_a_sign_in_that_fails_keeps_nothing(hosted: tuple[Hosted, str], error: str, said: str) -> None:
    state, url = hosted
    state.pending = [error]
    result = run(app, ["login", "--yard", url])
    assert result.exit_code == 1 and said in result.output
    assert not account.SESSION.exists()


def test_login_tells_what_the_yard_lacks(hosted: tuple[Hosted, str]) -> None:
    state, url = hosted
    state.me = {**state.me, "admitted": False}
    result = run(app, ["login", "--yard", url])
    assert result.exit_code == 0 and "takes no waves of your account yet" in result.output
    state.me = None
    assert "does not accept the session" in run(app, ["login", "--yard", url]).output
    state.client = None
    assert "has no sign-in" in run(app, ["login", "--yard", url]).output


@pytest.mark.parametrize(
    "url",
    ["http://yard.example", "yard.example", "ftp://yard.example", "https://a:b@yard.example", "https://y.example/x"],
)
def test_a_session_goes_to_no_other_kind_of_address(hosted: tuple[Hosted, str], url: str) -> None:
    result = run(app, ["login", "--yard", url])
    assert result.exit_code == 1
    assert hosted[0].calls == []


def test_a_yard_of_somebody_else_gets_a_session_only_after_a_yes(
    hosted: tuple[Hosted, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[str] = []

    def login(yard: str, say: object) -> Any:
        asked.append(yard)
        return hosted[0].me

    monkeypatch.setattr(account, "login", login)
    command = ["login", "--yard", "https://other.example/"]
    for answer in ("n\n", "\n", ""):
        assert run(app, command, input=answer).exit_code == 1
    assert asked == []
    assert run(app, command, input="y\n").exit_code == 0
    assert run(app, ["login"]).exit_code == 0  # the yard of the project needs no yes
    assert asked == ["https://other.example", account.YARD]


def test_login_says_when_a_yard_takes_named_accounts_only(hosted: tuple[Hosted, str]) -> None:
    state, url = hosted
    assert "named accounts only" in run(app, ["login", "--yard", url]).output
    state.client = {"id": "client_1", "open": True}
    assert "named accounts only" not in run(app, ["login", "--yard", url]).output


def test_a_sign_of_life_names_the_wave_alone(hosted: tuple[Hosted, str]) -> None:
    state, url = hosted
    _login(url)
    account.AccountAt(url).alive(WAVE)
    assert state.asked("recordings:alive") == [{"run_id": WAVE}]
    assert state.calls[-1][2]  # with the token


def test_the_functions_of_a_yard_on_convex_lie_beside_its_page() -> None:
    assert account._functions(account.YARD) == "https://original-dinosaur-861.convex.cloud"
    assert account._functions("http://127.0.0.1:3210") == "http://127.0.0.1:3210"


def test_push_sends_the_metadata_alone(hosted: tuple[Hosted, str], runs: list[str]) -> None:
    state, url = hosted
    _login(url)
    state.dropped = ["20261101-0000-aaaa"]
    result = run(app, ["push", *runs])
    assert result.exit_code == 0, result.output
    assert f"{url}/?wave={WAVE}" in result.output
    assert "make room: 20261101-0000-aaaa" in result.output
    assert "1.2 MB of 10.0 MB" in result.output
    [sent] = state.asked("recordings:push")
    assert sent["wave"]["run_id"] == WAVE and sent["details"] == [] and sent["more"] is False
    assert all(bearer for path, _, bearer in state.calls if path.startswith("recordings:"))


def test_push_sends_content_only_when_asked(hosted: tuple[Hosted, str], runs: list[str]) -> None:
    state, url = hosted
    _login(url)
    assert run(app, ["push", *runs, "--hide", "x"]).exit_code == 2
    result = run(app, ["push", *runs, "--details"])
    assert result.exit_code == 0 and "sent prompts, outputs and sessions" in result.output
    assert state.asked("recordings:push")[0]["details"]


def test_commands_without_a_session_say_so(hosted: tuple[Hosted, str], runs: list[str]) -> None:
    for command in (["push", *runs], ["remove", "--all"], ["logout"]):
        result = run(app, command)
        assert result.exit_code == 1 and "dop-yard login" in result.output
    assert hosted[0].calls == []


def test_an_old_token_is_renewed_and_the_new_pair_kept(hosted: tuple[Hosted, str]) -> None:
    state, url = hosted
    state.lasts = 30  # shorter than the margin, so every call renews
    _login(url)
    for number in (2, 3):
        account.usage()
        assert json.loads(account.SESSION.read_text())["refresh_token"] == f"refresh-{number}"
    state.lasts = 300
    account.usage()
    account.usage()
    assert state.issued == 4


def test_parallel_commands_use_each_refresh_token_once(hosted: tuple[Hosted, str]) -> None:
    state, url = hosted
    state.lasts = 30
    _login(url)
    state.lasts = 300
    with ThreadPoolExecutor(8) as pool:
        assert len({token for _, token in pool.map(lambda _: account.signed_in(), range(8))}) == 1
    assert state.issued == 2


@pytest.mark.parametrize(
    ("answer", "said"),
    [((400, {"error": "invalid_grant"}), "session has ended"), ((503, {}), "try again"), ((429, {}), "try again")],
)
def test_a_session_that_cannot_be_renewed_stays_as_it_is(
    hosted: tuple[Hosted, str], answer: tuple[int, Any], said: str
) -> None:
    state, url = hosted
    state.lasts = 30
    _login(url)
    before = account.SESSION.read_text()
    state.fail["authenticate"] = answer
    result = run(app, ["remove", "--all"])
    assert result.exit_code == 1 and said in result.output
    assert account.SESSION.read_text() == before


def test_the_yards_refusal_reaches_the_user_without_control_characters(
    hosted: tuple[Hosted, str], runs: list[str]
) -> None:
    state, url = hosted
    _login(url)
    refusal = {"status": "error", "errorMessage": "Uncaught", "errorData": "this yard is\x1b[2J full"}
    state.fail["recordings:push"] = (560, refusal)
    result = run(app, ["push", *runs])
    assert result.exit_code == 1 and "this yard is[2J full" in result.output
    state.fail["recordings:push"] = (401, {"code": "NoAuthProvider", "message": "No auth provider found"})
    assert "does not accept your session; run `dop-yard login`" in run(app, ["push", *runs]).output
    state.fail["recordings:push"] = (502, b"<html>")
    assert "status 502 and no JSON" in run(app, ["push", *runs]).output


def test_a_large_wave_goes_in_parts_that_lose_nothing() -> None:
    attempts = [{"n": i, "text": "ü" * 100} for i in range(50)]
    details = [{"n": i, "text": "x" * 700} for i in range(20)]
    recording = {"version": 1, "wave": {"run_id": "w"}, "lanes": [], "attempts": attempts, "details": details}
    calls = account.parts(recording, 2_000)
    assert [path for path, _ in calls] == ["recordings:push"] + ["recordings:pushMore"] * (len(calls) - 1)
    assert [args["more"] for _, args in calls] == [True] * (len(calls) - 1) + [False]
    for key, items in (("attempts", attempts), ("details", details)):
        assert [item for _, args in calls for item in args[key]] == items
    assert all(account._size(args) <= 2_100 for _, args in calls)
    assert all(args["run_id"] == "w" for path, args in calls[1:])
    assert len(account.parts({**recording, "details": []}, 100_000)) == 1


def test_remove_takes_one_wave_or_all_and_never_guesses(hosted: tuple[Hosted, str]) -> None:
    state, url = hosted
    _login(url)
    assert run(app, ["remove"]).exit_code == 2
    assert run(app, ["remove", "w", "--all"]).exit_code == 2
    assert run(app, ["remove", "w"]).output == "removed 1 wave from the yard\n"
    assert run(app, ["remove", "--all"]).exit_code == 0
    assert state.asked("recordings:discard") == [{"run_id": "w"}, {"run_id": None}]


def test_logout_ends_the_session_here_and_at_workos(hosted: tuple[Hosted, str]) -> None:
    state, url = hosted
    _login(url)
    result = run(app, ["logout"])
    assert result.exit_code == 0 and result.output == "signed out\n"
    assert not account.SESSION.exists()
    assert state.calls[-1][0] == "/workos/sessions/logout?session_id=session_1"


@pytest.mark.parametrize("words", [[], ["view"]])
def test_a_wave_and_options_still_mean_the_view(runs: list[str], words: list[str]) -> None:
    for args in (["--version"], [WAVE, "--export", *runs], ["--export", *runs]):
        ours, mounted = run(app, [*words, *args]), run(dop, ["yard", *words, *args])
        assert ours.exit_code == mounted.exit_code == 0, ours.output + mounted.output
        assert ours.output == mounted.output
    assert run(app, ["none", "--export", *runs]).exit_code == 2
    assert "push" in run(dop, ["yard", "--help"]).output


def _follow(
    monkeypatch: pytest.MonkeyPatch, playback: Playback, args: list[str], at: dict[int, Any] | None = None
) -> Any:
    """Run `follow` while the wave plays on: one more event before each look, and `at[n]` before the
    `n`th of them. It is stopped three looks after the last event."""
    times = [*playback.times, *[playback.times[-1]] * 3]
    looks = iter(range(1, len(times)))
    playback.until(times[0])

    def sleep(_: float) -> None:
        look = next(looks, None)
        if look is None:
            raise KeyboardInterrupt
        if at and look in at:
            at[look]()
        playback.until(times[look])

    monkeypatch.setattr("dop_yard.follow.time.sleep", sleep)
    return run(app, ["follow", *args])


def test_follow_sends_a_running_wave_and_its_end(
    hosted: tuple[Hosted, str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state, url = hosted
    state.lasts = 30  # every call renews the session
    _login(url)
    playback = Playback(tmp_path / "runs", journals())
    result = _follow(monkeypatch, playback, ["--runs-dir", str(playback.runs)])
    assert result.exit_code == 0, result.output
    assert f"following {playback.runs}, metadata only" in result.output
    assert f"wave {RUNNING}: following it, {url}/?wave={RUNNING}" in result.output
    assert f"wave {RUNNING}: ended and sent, {url}/?wave={RUNNING}" in result.output
    assert state.yard.waves[RUNNING]["wave"]["status"] == "completed"
    assert state.yard.sent("details") == []
    assert state.issued > len(state.yard.calls)


def test_follow_outlasts_an_ended_session(
    hosted: tuple[Hosted, str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state, url = hosted
    state.lasts = 30
    _login(url)
    playback = Playback(tmp_path / "runs", journals())

    def end() -> None:
        state.fail["authenticate"] = (400, {"error": "invalid_grant"})

    result = _follow(monkeypatch, playback, ["--runs-dir", str(playback.runs)], {10: end, 30: state.fail.clear})
    assert result.exit_code == 0, result.output
    assert result.output.count("your session has ended") == 1
    assert state.yard.waves[RUNNING]["wave"]["status"] == "completed"
    ended = [(a["lane"], a["step_id"], a["started_at"]) for a in state.yard.sent("attempts") if a["ended_at"]]
    assert len(ended) == len(set(ended)) == len(state.yard.waves[RUNNING]["attempts"])


def test_follow_needs_a_sign_in(hosted: tuple[Hosted, str], tmp_path: Path) -> None:
    result = run(app, ["follow", "--runs-dir", str(tmp_path)])
    assert result.exit_code == 1 and "not signed in" in result.output
    assert hosted[0].calls == []


def _settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, text: str) -> None:
    path = tmp_path / "yard.toml"
    path.write_text(text, encoding="utf-8")
    monkeypatch.setattr(settings, "SETTINGS", path)


@pytest.mark.parametrize(
    ("details", "args", "content"),
    [
        ("false", [], False),
        ("true", [], True),
        ("true", ["--no-details"], False),
        ("false", ["--details"], True),
        ('["{repo}"]', [], True),
        ('["{other}"]', [], False),
        ('["{repo}/.dopflow/runs/{wave}"]', [], False),  # a directory inside names no directory around it
        ('["{other}"]', ["--details"], True),
    ],
)
def test_the_settings_give_the_defaults_and_the_command_line_wins(
    hosted: tuple[Hosted, str],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    details: str,
    args: list[str],
    content: bool,
) -> None:
    state, url = hosted
    _login(url)
    repo, other = tmp_path / "toy", tmp_path / "toy-private"
    runs = repo / ".dopflow" / "runs"
    WAVES["names"](runs)
    named = details.format(repo=repo, other=other, wave=WAVE)
    _settings(tmp_path, monkeypatch, f'runs = ["{runs}"]\ndetails = {named}\n')
    result = run(app, ["push", *args])
    assert result.exit_code == 0, result.output
    (sent,) = state.asked("recordings:push")
    assert bool(sent["details"]) == content
    result = _follow(monkeypatch, Playback(tmp_path / "live", journals()), args)
    assert result.exit_code == 0, result.output
    assert f"following {runs}, {'with prompts' if content else 'metadata only'}" in result.output


def test_follow_reads_every_runs_directory_of_the_settings_unless_one_is_given(
    hosted: tuple[Hosted, str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state, url = hosted
    _login(url)
    one, two = Playback(tmp_path / "one", journals()), tmp_path / "two"
    _settings(tmp_path, monkeypatch, f'runs = ["{one.runs}", "{two}"]\ndetails = ["{one.runs}"]\n')
    result = _follow(monkeypatch, one, [])
    assert f"following {one.runs}, with prompts" in result.output
    assert f"following {two}, metadata only" in result.output
    assert state.yard.waves[RUNNING]["wave"]["status"] == "completed" and state.yard.sent("details")
    result = _follow(monkeypatch, one, ["--runs-dir", str(two)])
    assert str(one.runs) not in result.output


def test_push_takes_the_latest_wave_of_the_runs_directories_of_the_settings(
    hosted: tuple[Hosted, str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state, url = hosted
    _login(url)
    older, newer = tmp_path / "older", tmp_path / "newer"
    WAVES["names"](older)
    Playback(newer, journals(later=86_400, wave="20261202-1000-cccc")).all()
    _settings(tmp_path, monkeypatch, f'runs = ["{older}", "{newer}"]\n')
    assert run(app, ["push"]).exit_code == 0
    assert run(app, ["push", WAVE]).exit_code == 0
    assert [sent["wave"]["run_id"] for sent in state.asked("recordings:push")] == ["20261202-1000-cccc", WAVE]
    assert run(app, ["push", "--runs-dir", str(older)]).exit_code == 0
    assert state.asked("recordings:push")[-1]["wave"]["run_id"] == WAVE


def test_the_names_of_the_settings_stay_on_the_machine(
    hosted: tuple[Hosted, str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state, url = hosted
    _login(url)
    playback = Playback(tmp_path / "runs", journals())
    playback.all()
    for journal in playback.runs.glob("*/logs/*"):
        journal.write_text("acme and zephyr\n", encoding="utf-8")
    _settings(tmp_path, monkeypatch, f'runs = ["{playback.runs}"]\nhide = ["acme"]\n')
    assert run(app, ["push", "--details", "--hide", "zephyr"]).exit_code == 0
    sent = json.dumps(state.asked("recordings:push") + state.asked("recordings:pushMore"))
    assert "[name] and [name]" in sent and "acme" not in sent and "zephyr" not in sent
    result = run(app, ["push", "--hide", "zephyr"])
    assert result.exit_code == 2 and "--hide belongs to --details" in result.output
    _settings(tmp_path, monkeypatch, f'runs = ["{playback.runs}"]\nhide = ["T-1"]\n')
    result = run(app, ["push"])  # also without content a hidden name does not go out
    assert result.exit_code == 2 and "'T-1' stands in lanes[0]" in " ".join(result.output.split())


@pytest.mark.parametrize(
    "text",
    [
        'hid = ["acme"]',
        'hide = "acme"',
        "hide = [1]",
        'details = "yes"',
        'runs = ["relative/runs"]',
        "details = [",
    ],
)
def test_settings_that_do_not_read_send_nothing(
    hosted: tuple[Hosted, str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path, text: str
) -> None:
    state, url = hosted
    _login(url)
    before = len(state.calls)
    WAVES["names"](tmp_path / "runs")
    _settings(tmp_path, monkeypatch, text)
    for command in (["push"], ["follow"]):
        result = run(app, [*command, "--runs-dir", str(tmp_path / "runs")])
        assert result.exit_code == 2 and "yard.toml" in result.output
    assert len(state.calls) == before


# ---------------------------------------------------------------- a login at another yard under a `follow`

FIRST_YARD, OTHER_YARD = "https://first.example", "https://other.example"


def _sign_in(yard: str, user: str = "user_1") -> None:
    """The session a `dop-yard login` at `yard` keeps."""
    account.SESSION.parent.mkdir(parents=True, exist_ok=True)
    session = {"yard": yard, "client_id": "client_1", "user": user}
    account._write({**session, "access_token": token(1), "refresh_token": "refresh-0"})


class Yards:
    """Two yards in memory in the place of the network, and what each was posted."""

    def __init__(self) -> None:
        self.of = {yard: Hosted() for yard in (FIRST_YARD, OTHER_YARD)}
        self.during: dict[str, Callable[[], None]] = {}  # what happens while a call of a path is answered

    def post(self, url: str, body: bytes, headers: dict[str, str]) -> tuple[int, dict[str, Any]]:
        sent = json.loads(body)
        yard = url.split("/api/")[0]
        answer = self.of[yard].answer(sent["path"], sent["args"], headers["Authorization"])
        if happens := self.during.pop(sent["path"], None):
            happens()
        return answer

    def posted(self, yard: str) -> list[str]:
        return [path for path, _, _ in self.of[yard].calls]

    def contents(self, yard: str) -> int:
        return len(self.of[yard].yard.sent("details"))


@pytest.fixture
def yards(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Yards:
    state = Yards()
    monkeypatch.setattr(account, "_post", state.post)
    monkeypatch.setattr(account, "SESSION", tmp_path / "config" / "yard-session.json")
    _sign_in(FIRST_YARD)
    return state


def _watching(runs: Path, **more: Any) -> Follower:
    """A `follow` with content that started at the first yard."""
    return Follower(
        [Source(runs, True)],
        say=lambda _: None,
        warn=lambda _: None,
        scrub=Scrubber(["someone"]),
        yard=account.AccountAt(FIRST_YARD),
        since=SINCE,
        **more,
    )


def test_a_login_at_another_yard_between_two_looks_sends_it_nothing(yards: Yards, tmp_path: Path) -> None:
    playback = Playback(tmp_path / "runs", journals())
    watch = _watching(playback.runs)
    playback.until(playback.times[8])
    watch.poll()
    assert yards.contents(FIRST_YARD)
    _sign_in(OTHER_YARD)
    playback.all()
    with pytest.raises(account.Moved, match=f"signed in at {OTHER_YARD} now, not at {FIRST_YARD}"):
        watch.poll()
    assert yards.posted(OTHER_YARD) == []


@pytest.mark.parametrize("looked", [False, True], ids=["first look", "later look"])
def test_a_login_at_another_yard_after_whoami_sends_it_nothing(
    yards: Yards, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, looked: bool
) -> None:
    playback = Playback(tmp_path / "runs", journals())
    watch = _watching(playback.runs)
    playback.until(playback.times[8])
    if looked:
        watch.poll()
        playback.until(playback.times[20])
    whoami = watch.yard.whoami

    def then_login() -> tuple[str, str]:
        who = whoami()
        _sign_in(OTHER_YARD)
        return who

    monkeypatch.setattr(watch.yard, "whoami", then_login)
    with pytest.raises(account.Moved):
        watch.poll()
    assert yards.posted(OTHER_YARD) == []


@pytest.mark.parametrize("path", ["recordings:unfinished", "waves:list", "recordings:held", "recordings:change"])
def test_a_login_at_another_yard_during_a_call_sends_it_nothing(yards: Yards, tmp_path: Path, path: str) -> None:
    playback = Playback(tmp_path / "runs", journals())
    playback.until(playback.times[8])
    yards.during[path] = lambda: _sign_in(OTHER_YARD)
    with pytest.raises(account.Moved):
        _watching(playback.runs).poll()
    assert yards.posted(FIRST_YARD)[-1] == path and yards.posted(OTHER_YARD) == []


def test_a_sign_of_life_goes_to_no_other_yard_and_ends_follow(
    yards: Yards, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    at = [1_000.0]
    playback = Playback(tmp_path / "runs", journals())
    watch = _watching(playback.runs, clock=lambda: at[0])
    playback.until(playback.times[3])
    watch.poll()
    at[0] += 120  # nothing changes, so the next look sends a sign of life alone
    whoami = watch.yard.whoami

    def then_login() -> tuple[str, str]:
        who = whoami()
        _sign_in(OTHER_YARD)
        return who

    monkeypatch.setattr(watch.yard, "whoami", then_login)
    with pytest.raises(account.Moved):
        watch.poll()
    assert yards.posted(OTHER_YARD) == []


@pytest.mark.parametrize("user", ["user_1", "user_2"])
def test_a_new_login_at_the_same_yard_lets_follow_go_on(yards: Yards, tmp_path: Path, user: str) -> None:
    playback = Playback(tmp_path / "runs", journals())
    watch = _watching(playback.runs)
    playback.until(playback.times[8])
    watch.poll()
    if user != "user_1":
        yards.of[FIRST_YARD].yard = Yard()  # the other account holds nothing yet
    _sign_in(FIRST_YARD, user)
    playback.all()
    watch.poll()
    held = yards.of[FIRST_YARD].yard.waves[RUNNING]
    assert held["wave"]["status"] == "completed"
    assert len(held["details"]) == len(held["attempts"])


def test_follow_ends_when_you_sign_in_at_another_yard(
    hosted: tuple[Hosted, str], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state, url = hosted
    _login(url)
    playback = Playback(tmp_path / "runs", journals())
    other = url.replace("127.0.0.1", "localhost")  # the same server under another address
    posted: list[int] = []

    def login() -> None:
        posted.append(len(state.calls))
        _sign_in(other)

    result = _follow(monkeypatch, playback, ["--runs-dir", str(playback.runs), "--details"], {10: login})
    assert result.exit_code == 1, result.output
    assert f"dop-yard: you are signed in at {other} now, not at {url}" in result.output
    assert f"follow ends; start it again to send to {other}" in result.output
    assert len(state.calls) == posted[0]


def test_push_sends_no_later_part_to_another_yard(yards: Yards) -> None:
    large = [{"text": "x" * 900_000}, {"text": "y" * 900_000}]
    yards.during["recordings:push"] = lambda: _sign_in(OTHER_YARD)
    with pytest.raises(account.Moved):
        account.push({"wave": {"run_id": WAVE}, "attempts": [], "details": large}, FIRST_YARD)
    assert yards.posted(FIRST_YARD) == ["recordings:push"] and yards.posted(OTHER_YARD) == []


def test_push_keeps_to_the_yard_it_started_with_while_it_reads_the_wave(
    yards: Yards, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    WAVES["names"](tmp_path / "runs")

    def then_login(*args: Any) -> dict[str, Any]:
        data = recording(*args)
        _sign_in(OTHER_YARD)  # a login finishes while push reads and scrubs the contents
        return data

    monkeypatch.setattr("dop_yard.cli.recording", then_login)
    result = run(app, ["push", "--runs-dir", str(tmp_path / "runs"), "--details"])
    assert result.exit_code == 1, result.output
    assert f"dop-yard: you are signed in at {OTHER_YARD} now, not at {FIRST_YARD}" in result.output
    assert yards.posted(OTHER_YARD) == []


def test_push_prints_no_figures_of_another_yard(yards: Yards, tmp_path: Path) -> None:
    WAVES["names"](tmp_path / "runs")
    yards.of[OTHER_YARD].me = {"user": "user_2", "admitted": True, "stored": 9_900_000, "quota": 99_000_000}
    yards.during["recordings:push"] = lambda: _sign_in(OTHER_YARD)  # during the last part
    result = run(app, ["push", "--runs-dir", str(tmp_path / "runs")])
    assert result.exit_code == 0, result.output  # the wave has arrived
    assert f"{FIRST_YARD}/?wave={WAVE}" in result.output and "your account holds" not in result.output
    assert yards.posted(OTHER_YARD) == []
