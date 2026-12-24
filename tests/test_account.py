"""The commands for an account at a hosted yard, against a yard and a WorkOS that run in this test."""

from __future__ import annotations

import base64
import json
import stat
import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

import pytest
from dopflow.cli import app as dop
from hosted_waves import WAVE, WAVES
from typer.testing import CliRunner

from dop_yard import account
from dop_yard.cli import app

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
