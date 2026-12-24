"""A read-only HTTP server on the loopback interface: two pages, their assets and three JSON endpoints.

`GET /` serves the live view, `GET /workflow` the workflow view, `GET /static/<file>` their CSS,
JS and fonts, `GET /api/wave[?run=<id>]` the wave,
`GET /api/attempt?run=<id>&node=<flow/step>&attempt=<n>[&task=<id>][&started_at=<ts>]`
one attempt, and `GET /api/workflow[?run=<id>]` the workflow the command named, or the one a run
journaled. Runs and attempts are named by id, never by path; the server writes nothing. A request
whose `Host` header names another host than the loopback gets 403, so a web page that rebinds its
own domain to 127.0.0.1 cannot read the wave.
"""

from __future__ import annotations

import json
import mimetypes
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.resources import files
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

from dop_yard.model import attempt_payload, wave_payload, workflow_payload

STATIC = files("dop_yard") / "static"
ASSETS = {
    "app.css": "text/css; charset=utf-8",
    "app.js": "text/javascript; charset=utf-8",
    "workflow.css": "text/css; charset=utf-8",
    "workflow.js": "text/javascript; charset=utf-8",
    "fonts/barlow-semi-condensed-400-latin.woff2": "font/woff2",
    "fonts/barlow-semi-condensed-500-latin.woff2": "font/woff2",
    "fonts/barlow-semi-condensed-600-latin.woff2": "font/woff2",
}


LOOPBACK_NAMES = frozenset({"127.0.0.1", "localhost", "[::1]"})
CONTENT_SECURITY_POLICY = (
    "default-src 'none'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "font-src 'self'; "
    "img-src 'self' data:; "
    "connect-src 'self'; "
    "base-uri 'none'; "
    "frame-ancestors 'none'; "
    "form-action 'none'"
)


def _host_name(host: str) -> str:
    """The name of a `Host` header without its port: `127.0.0.1:8765` -> `127.0.0.1`, `[::1]:80` -> `[::1]`."""
    if host.startswith("["):
        return host[: host.find("]") + 1]
    return host.rsplit(":", 1)[0].lower()


def _handler(
    runs_dir: Path, wave: str | None, policy: Path | None, workflow: Path | None
) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "dop-yard"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - the base class names it
            return  # a request log would bury the URL the command printed

        def _send(self, status: HTTPStatus, body: bytes, content_type: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", CONTENT_SECURITY_POLICY)
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status: HTTPStatus, data: Any) -> None:
            self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def do_GET(self) -> None:  # noqa: N802 - the base class names it
            if _host_name(self.headers.get("Host", "")) not in LOOPBACK_NAMES:
                self._json(HTTPStatus.FORBIDDEN, {"error": "dop-yard answers only requests addressed to the loopback"})
                return
            url = urlsplit(self.path)
            query = {k: v[-1] for k, v in parse_qs(url.query).items()}
            try:
                if url.path in ("/", "/index.html"):
                    self._send(HTTPStatus.OK, (STATIC / "index.html").read_bytes(), "text/html; charset=utf-8")
                elif url.path in ("/workflow", "/workflow.html"):
                    self._send(HTTPStatus.OK, (STATIC / "workflow.html").read_bytes(), "text/html; charset=utf-8")
                elif url.path.startswith("/static/") and url.path[len("/static/") :] in ASSETS:
                    name = url.path[len("/static/") :]
                    self._send(HTTPStatus.OK, STATIC.joinpath(*name.split("/")).read_bytes(), ASSETS[name])
                elif url.path == "/api/wave":
                    data = wave_payload(runs_dir, query.get("run") or wave, policy)
                    self._json(HTTPStatus.OK, data if data is not None else {"empty": True, "runs_dir": str(runs_dir)})
                elif url.path == "/api/attempt":
                    attempt = int(query.get("attempt", ""))
                    data = attempt_payload(
                        runs_dir,
                        query.get("run", ""),
                        query.get("node", ""),
                        attempt,
                        query.get("task") or None,
                        query.get("started_at") or None,
                    )
                    self._json(HTTPStatus.OK, data)
                elif url.path == "/api/workflow":
                    self._json(HTTPStatus.OK, workflow_payload(workflow, runs_dir, query.get("run") or None, policy))
                else:
                    self._json(HTTPStatus.NOT_FOUND, {"error": f"nothing at {url.path}"})
            except (LookupError, ValueError) as exc:
                self._json(HTTPStatus.NOT_FOUND, {"error": str(exc)})

    return Handler


def make_server(
    runs_dir: Path,
    *,
    host: str = "127.0.0.1",
    port: int = 8765,
    wave: str | None = None,
    policy: Path | None = None,
    workflow: Path | None = None,
) -> ThreadingHTTPServer:
    """A server for `runs_dir` bound to `host:port` (port 0 picks a free one), not yet serving;
    `policy` is the policy.yaml whose experiments and routing the pages show, `workflow` the
    workflow file the workflow view shows."""
    mimetypes.add_type("font/woff2", ".woff2")
    return ThreadingHTTPServer((host, port), _handler(runs_dir, wave, policy, workflow))
