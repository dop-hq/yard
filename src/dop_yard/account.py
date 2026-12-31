"""The account at a hosted yard: sign in, send a wave, remove it again (ADR-0003, ADR-0005, ADR-0007).

This module holds all of dop-yard's network access, and only `login`, `push`, `follow`, `remove`,
`logout` and `post add` use it; the local view stays offline (ADR-0001, Y3). It signs in with the device flow of
WorkOS and calls the yard's public Convex functions over HTTP. The session lies in one file that only
its user may read. A `login` can write it at any time, so what `follow` and `push` send names the yard
it is meant for and goes to no other (ADR-0009).
"""

from __future__ import annotations

import base64
import binascii
import fcntl
import json
import os
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from dop_yard import __version__

YARD = "https://original-dinosaur-861.convex.site"
WORKOS = "https://api.workos.com/user_management"
SESSION = Path.home() / ".config" / "dop" / "yard-session.json"
PART_BYTES = 1_000_000
TIMEOUT_S = 60
EARLY_S = 60  # take a new token this long before the old one ends
_LOOPBACK = ("127.0.0.1", "localhost")
_DEVICE = "urn:ietf:params:oauth:grant-type:device_code"


class AccountError(Exception):
    """What went wrong, in words for the user."""


class Refused(AccountError):
    """The yard took the call and said no."""


class Moved(AccountError):
    """The session is for `yard`, another than the one a call is meant for, so the call does not go."""

    def __init__(self, yard: str, meant: str) -> None:
        self.yard = printable(yard)
        super().__init__(f"you are signed in at {self.yard} now, not at {printable(meant)}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the token to another host."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def _post(url: str, body: bytes, headers: dict[str, str]) -> tuple[int, dict[str, Any]]:
    host = urllib.parse.urlsplit(url).hostname
    request = urllib.request.Request(url, body, {"User-Agent": f"dop-yard/{__version__}", **headers})
    try:
        with _opener.open(request, timeout=TIMEOUT_S) as response:
            status, text = response.status, response.read()
    except urllib.error.HTTPError as exc:
        status, text = exc.code, exc.read()
    except OSError as exc:
        raise AccountError(f"{host} cannot be reached: {getattr(exc, 'reason', exc)}") from exc
    try:
        answer = json.loads(text)
    except ValueError:
        answer = None
    if not isinstance(answer, dict):
        raise AccountError(f"{host} answered with status {status} and no JSON")
    return status, answer


def _workos(path: str, fields: dict[str, str]) -> tuple[int, dict[str, Any]]:
    body = urllib.parse.urlencode(fields).encode()
    return _post(f"{WORKOS}/{path}", body, {"Content-Type": "application/x-www-form-urlencoded"})


def checked_yard(url: str) -> str:
    """The yard's address without a path; refuses one that would send the token in the clear."""
    parts = urllib.parse.urlsplit(url)
    if not parts.hostname or parts.username or parts.path.strip("/") or parts.query or parts.fragment:
        raise AccountError(f"{url} is no address of a yard, such as {YARD}")
    if parts.scheme != "https" and not (parts.scheme == "http" and parts.hostname in _LOOPBACK):
        raise AccountError(f"{url} does not use https")
    return f"{parts.scheme}://{parts.netloc}"


def is_foreign(yard: str) -> bool:
    """Whether somebody else runs `yard`. They get a session that also opens every other yard with the
    same WorkOS client, and nothing in the token names the yard it was made for."""
    return yard != YARD and urllib.parse.urlsplit(yard).hostname not in _LOOPBACK


def _functions(yard: str) -> str:
    """Convex serves a deployment's page from `.convex.site` and its functions from `.convex.cloud`."""
    return f"{yard.removesuffix('.convex.site')}.convex.cloud" if yard.endswith(".convex.site") else yard


def call(yard: str, kind: str, path: str, args: dict[str, Any], token: str | None = None) -> Any:
    """Call the yard's function `path`, a `query` or a `mutation`, and return its value."""
    body = json.dumps({"path": path, "args": args, "format": "json"}, ensure_ascii=False).encode()
    headers = {"Content-Type": "application/json"} | ({"Authorization": f"Bearer {token}"} if token else {})
    status, answer = _post(f"{_functions(yard)}/api/{kind}", body, headers)
    if answer.get("status") == "success":
        return answer.get("value")
    if status == 401:
        raise AccountError("the yard does not accept your session; run `dop-yard login`")
    reason = answer.get("errorData") or answer.get("errorMessage") or answer.get("message") or f"status {status}"
    refusal = Refused if answer.get("status") == "error" else AccountError
    raise refusal(f"the yard refused: {printable(str(reason))}")


def printable(text: str) -> str:
    """`text` of a server without what would steer the terminal, on one line."""
    return "".join(c for c in " ".join(text.split()) if c.isprintable())[:300]


# ---------------------------------------------------------------- the session


def _claims(token: str) -> dict[str, Any]:
    """What an access token says about itself; nothing here trusts it, Convex checks the signature."""
    try:
        part = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except (IndexError, ValueError, binascii.Error):
        claims = None
    return claims if isinstance(claims, dict) else {}


@contextmanager
def _locked() -> Iterator[None]:
    """One process at a time renews the session: WorkOS takes each refresh token once."""
    SESSION.parent.mkdir(parents=True, exist_ok=True)
    with open(SESSION.with_suffix(".lock"), "w", encoding="utf-8") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        yield


def _read(at: str | None = None) -> dict[str, str]:
    """The session; with `at`, only one for the yard `at`, else `Moved`."""
    try:
        session = json.loads(SESSION.read_text(encoding="utf-8"))
    except FileNotFoundError:
        session = None
    except (OSError, ValueError) as exc:
        raise AccountError(f"{SESSION} cannot be read; sign in again with `dop-yard login`") from exc
    keys = ("yard", "client_id", "user", "access_token", "refresh_token")
    if not isinstance(session, dict) or not all(isinstance(session.get(key), str) for key in keys):
        raise AccountError("not signed in; run `dop-yard login`")
    if at is not None and session["yard"] != at:
        raise Moved(session["yard"], at)
    return session


def _write(session: dict[str, str]) -> None:
    fd, name = tempfile.mkstemp(dir=SESSION.parent, prefix=".yard-session-")  # with mode 0600
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(session, fh)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(name, SESSION)
    except BaseException:
        Path(name).unlink(missing_ok=True)
        raise


def signed_in(at: str | None = None) -> tuple[str, str]:
    """The yard and an access token for it that is good for a while, renewed when it has to be.

    With `at`, the token is for the yard `at` or there is none: `Moved`. A call takes both from here,
    so nothing goes to a yard it was not meant for.
    """
    with _locked():
        session = _read(at)
        expires = _claims(session["access_token"]).get("exp")
        if isinstance(expires, int | float) and expires - EARLY_S > time.time():
            return session["yard"], session["access_token"]
        fields = {"grant_type": "refresh_token", "refresh_token": session["refresh_token"]}
        status, answer = _workos("authenticate", {**fields, "client_id": session["client_id"]})
        if status >= 500 or status == 429:
            raise AccountError(f"WorkOS cannot renew the session right now (status {status}); try again")
        if status != 200:
            raise AccountError("your session has ended; run `dop-yard login`")
        session |= _tokens(answer)
        _write(session)
        return session["yard"], session["access_token"]


def _tokens(answer: dict[str, Any]) -> dict[str, str]:
    tokens = {key: answer.get(key) for key in ("access_token", "refresh_token")}
    if not all(isinstance(token, str) and token for token in tokens.values()):
        raise AccountError("WorkOS answered without a token")
    return {key: str(token) for key, token in tokens.items()}


def login(yard: str, say: Callable[[str], None]) -> dict[str, Any]:
    """Sign in at `yard` in the browser, keep the session, and return what the yard says of the account."""
    yard = checked_yard(yard)
    client = call(yard, "query", "access:client", {})
    if not isinstance(client, dict) or not isinstance(client.get("id"), str):
        raise AccountError(f"{yard} has no sign-in")
    if not client.get("open"):
        say("This yard takes waves of named accounts only; you can sign in, but may not be able to send.")
    status, device = _workos("authorize/device", {"client_id": client["id"]})
    if status != 200 or not isinstance(device.get("device_code"), str):
        raise AccountError(f"WorkOS does not start a sign-in (status {status})")
    say(f"Open {printable(str(device.get('verification_uri_complete')))}")
    say(f"and confirm the code {printable(str(device.get('user_code')))}")
    interval, ends = float(device.get("interval", 5)), time.monotonic() + float(device.get("expires_in", 300))
    while True:
        time.sleep(interval)
        fields = {"grant_type": _DEVICE, "device_code": device["device_code"], "client_id": client["id"]}
        status, answer = _workos("authenticate", fields)
        if status == 200:
            break
        error = answer.get("error")
        if error == "slow_down":
            interval += 5
        elif error == "access_denied":
            raise AccountError("the sign-in was declined")
        elif error != "authorization_pending" and status < 500 and status != 429:
            raise AccountError(f"the sign-in failed: {printable(str(error or answer.get('code') or status))}")
        if time.monotonic() > ends:
            raise AccountError("the code has expired; run `dop-yard login` again")
    tokens = _tokens(answer)
    me = call(yard, "query", "access:me", {}, tokens["access_token"])
    if not isinstance(me, dict):
        raise AccountError("the yard does not accept the session of this sign-in")
    with _locked():
        _write({"yard": yard, "client_id": client["id"], "user": str(me["user"]), **tokens})
    return me


def logout() -> bool:
    """End the session here and at WorkOS; False when WorkOS could not be told."""
    with _locked():
        session = _read()
        SESSION.unlink()
    sid = _claims(session["access_token"]).get("sid")
    url = f"{WORKOS}/sessions/logout?{urllib.parse.urlencode({'session_id': str(sid)})}"
    request = urllib.request.Request(url, headers={"User-Agent": f"dop-yard/{__version__}"})
    try:
        with _opener.open(request, timeout=TIMEOUT_S):
            return True
    except urllib.error.HTTPError as exc:
        return exc.code in (302, 303, 307)  # on to the page after a sign-out
    except OSError:
        return False


# ---------------------------------------------------------------- the waves


def _size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False).encode())


def parts(recording: dict[str, Any], limit: int = PART_BYTES) -> list[tuple[str, dict[str, Any]]]:
    """`recording` as calls of `recordings:push` and `recordings:pushMore`, each about `limit` bytes.

    All but the last announce `more`; the yard shows the wave once the last one arrived.
    """
    head = {key: value for key, value in recording.items() if key not in ("attempts", "details")}
    calls: list[tuple[str, dict[str, Any]]] = [("recordings:push", {**head, "attempts": [], "details": []})]
    room = limit - _size(head)
    for key in ("attempts", "details"):
        for item in recording.get(key, []):
            size = _size(item) + 2
            if size > room and (calls[-1][1]["attempts"] or calls[-1][1]["details"]):
                calls.append(("recordings:pushMore", {"run_id": head["wave"]["run_id"], "attempts": [], "details": []}))
                room = limit
            calls[-1][1][key].append(item)
            room -= size
    return [(path, {**args, "more": at < len(calls) - 1}) for at, (path, args) in enumerate(calls)]


def push(recording: dict[str, Any], at: str) -> tuple[str, list[str]]:
    """Send a recording to the yard `at`; returns the wave's address and the older waves it dropped.

    Once the session is for another yard, the next part raises `Moved` before it goes (ADR-0009).
    """
    dropped: list[str] = []
    for path, args in parts(recording):
        yard, token = signed_in(at)
        dropped = [str(run_id) for run_id in call(yard, "mutation", path, args, token)["dropped"]]
    return _page(at, recording["wave"]["run_id"]), dropped


def _page(yard: str, run_id: str) -> str:
    return f"{yard}/?{urllib.parse.urlencode({'wave': run_id})}"


# ---------------------------------------------------------------- what `follow` asks (dop_yard.follow)


def whoami() -> tuple[str, str]:
    """The yard of the session and its account's id, read from the machine."""
    session = _read()
    return session["yard"], session["user"]


class AccountAt:
    """What `follow` asks of the account at `yard`, the one it started at (ADR-0009).

    A new sign-in at that yard goes on. After one at another yard, each method raises `Moved` before
    anything goes there.
    """

    def __init__(self, yard: str) -> None:
        self.yard = yard

    def _call(self, kind: str, path: str, args: dict[str, Any]) -> Any:
        yard, token = signed_in(self.yard)
        return call(yard, kind, path, args, token)

    def whoami(self) -> tuple[str, str]:
        """The yard and the account's id, read from the machine."""
        session = _read(self.yard)
        return session["yard"], session["user"]

    def wave_url(self, run_id: str) -> str:
        """Where the page shows the wave `run_id`."""
        return _page(self.yard, run_id)

    def held(self, run_id: str) -> dict[str, Any] | None:
        """What the account holds of the wave `run_id`, without its content; None when it holds none."""
        answer = self._call("query", "recordings:held", {"run_id": run_id})
        return answer if isinstance(answer, dict) else None

    def unfinished(self) -> list[str]:
        """The run ids of the account's waves that have no end yet."""
        return [str(run_id) for run_id in self._call("query", "recordings:unfinished", {})]

    def listed(self) -> list[dict[str, Any]]:
        """The account's latest waves as the page offers them, each with its `run_id` and `status`."""
        return list(self._call("query", "waves:list", {}))

    def change(self, part: dict[str, Any]) -> list[str]:
        """Send changes of a wave; returns the older waves the yard dropped to make room."""
        return [str(run_id) for run_id in self._call("mutation", "recordings:change", part)["dropped"]]

    def alive(self, run_id: str) -> None:
        """Say that the running wave `run_id` is followed still, though nothing of it changed (ADR-0007)."""
        self._call("mutation", "recordings:alive", {"run_id": run_id})


def usage(at: str | None = None) -> dict[str, Any]:
    """What the yard says of the account: `user`, `admitted`, `stored` and `quota`.

    With `at`, only the yard `at` says it, else `Moved`.
    """
    yard, token = signed_in(at)
    me = call(yard, "query", "access:me", {}, token)
    if not isinstance(me, dict):
        raise AccountError("the yard does not accept your session; run `dop-yard login`")
    return me


def remove(run_id: str | None) -> int:
    """Delete the account's wave `run_id`, or all its waves; returns how many there were."""
    yard, token = signed_in()
    return int(call(yard, "mutation", "recordings:discard", {"run_id": run_id}, token))


def draft(key: str, kind: str, text: str) -> tuple[str, str, bool]:
    """Keep a post as a draft on the yard, which only its operator may approve (ADR-0004).

    Returns the yard's address, the post's state and whether this text is now its draft."""
    yard, token = signed_in()
    answer = call(yard, "mutation", "posts:draft", {"key": key, "kind": kind, "text": text}, token)
    return yard, str(answer["state"]), bool(answer["changed"])


def keep_evaluation(name: str, figures: dict[str, float], learnings: str) -> None:
    """Keep an evaluation's figures and learnings for the operator of the yard (ADR-0004)."""
    yard, token = signed_in()
    call(yard, "mutation", "evaluations:keep", {"name": name, "figures": figures, "learnings": learnings}, token)
