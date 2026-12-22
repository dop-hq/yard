# Security Policy

`dop-yard` serves a `dop flow` wave on `127.0.0.1`: its lanes, and every attempt's prompt, outputs and session log.
Prompts and session logs can hold source code, file contents, command output, and whatever secrets a session printed.

## What dop-yard isolates and what it does not

By design ([ADR-0001](docs/adr/0001-architecture.md), Y2 and Y3), `dop-yard` reads and never writes, binds the loopback only, and loads nothing from outside its own server.

- **Network:** the server binds `127.0.0.1`, so other machines cannot reach it.
- **Other users of the same machine:** the server has no login. Anyone who can open a connection to `127.0.0.1` on that port (another local user, a container sharing the host network, a process you did not start) can read the wave while `dop-yard` runs. A random port (`--port 0`) does not hide the view from them: a local process finds an open loopback port in seconds. Run it on a machine you do not share, and stop it with `Ctrl-C` when you are done.
- **Web pages in your browser:** the server answers only requests whose `Host` header names `127.0.0.1`, `localhost` or `[::1]`, so a page that rebinds its own domain to the loopback reads nothing. It sends no CORS header, so a page of another origin cannot read its answers.
- **Paths:** runs and attempts are named by id, never by path; ids with `/`, `\`, `..` or `.` are refused, and only the assets in `ASSETS` are served.
- **Rendering:** every text from a run passes `esc()` before it reaches the page, so a prompt or log cannot inject markup or script.
- **Actions:** the page changes nothing; every action stays a `dop` command it shows for copying.

## Reporting a vulnerability

Report security vulnerabilities privately through **GitHub's private vulnerability reporting** on this repository (`Security` -> `Advisories` -> `Report a vulnerability`).

**Do not** open a public issue, pull request, or discussion for a security vulnerability.

Include as much of the following as you can:

- The affected version or commit SHA
- Steps to reproduce or a minimal proof of concept
- The impact, and the browser or setup it needs

We will acknowledge your report and coordinate a fix and disclosure before making details public.
