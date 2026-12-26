# Security Policy

This page covers the local view first, then the [hosted yard](#the-hosted-yard).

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

## The hosted yard

The hosted yard ([ADR-0002](docs/adr/0002-hosted-yard.md)) is a public web page on Convex, and everything it stores can be read by anyone who has its address, except the waves of an [account](#accounts).

- **Data:** it holds recordings only: ids, step names, states, times, tokens and cost, and the reason a task was parked with. Prompts, session logs, outputs and errors join it only when the operator exports with `--details`, meant for a wave on a toy repository; paths, addresses, known keys and given names are replaced, the rest goes out as it is. A wave that `npm run store` stores is public, so private waves do not belong there.
- **Before you publish:** read the JSON `dop-yard --export` prints. Task ids, workflow and step names, park reasons and everything `--details` adds are yours to judge.
- **Writes:** every public function is a query; seeding a recording needs a login to the Convex project.
- **Errors:** with a Sentry DSN configured at build time, the page sends the errors of its own code to Sentry, without cookies, user data or replay content. The DSN is part of the published script, as with every browser client of Sentry; it only allows sending events.

### Accounts

Somebody who signs in keeps waves that only their account reads ([ADR-0003](docs/adr/0003-accounts.md)).

- **Who reads:** Convex checks the WorkOS token of every call and takes the account from it. No argument names an account, and a wave of another one looks like one that does not exist.
- **Who else can read:** Convex, which stores the waves, and everyone with access to the Convex project. Send with `--details` only what may lie there.
- **What leaves the machine:** only what `dop-yard push` and `dop-yard follow` send, and the posts of `post add`. The view and `--export` stay offline.
- **`follow`:** it runs until you stop it and sends every wave that runs in the runs directories it reads ([ADR-0005](docs/adr/0005-follow.md)). With `--details`, or for the directories that `~/.config/dop/yard.toml` names in `details`, prompts, outputs and sessions of each ended attempt go without anybody reading them first. Name toy repositories only, and give a repository whose content may not go a runs directory outside them. It reads the runs directory and writes nothing there.
- **The session:** `dop-yard` keeps it in `~/.config/dop/yard-session.json` with mode `0600`, and the page keeps its own in the browser's storage until you sign out. Whoever reads either acts as you; `dop-yard logout` and `Sign out` end them.

### Posts

The operator of a yard can send posts to X ([ADR-0004](docs/adr/0004-posts.md)). Only they read and write drafts. The command line cannot approve one, but whoever holds the operator's session file can call the yard's approval directly, so a coding agent with access to that file could publish. WorkOS Pipes holds the X token; the deployment holds the WorkOS secret key.

## Reporting a vulnerability

Report security vulnerabilities privately through **GitHub's private vulnerability reporting** on this repository (`Security` -> `Advisories` -> `Report a vulnerability`).

**Do not** open a public issue, pull request, or discussion for a security vulnerability.

Include as much of the following as you can:

- The affected version or commit SHA
- Steps to reproduce or a minimal proof of concept
- The impact, and the browser or setup it needs

We will acknowledge your report and coordinate a fix and disclosure before making details public.
