# ADR-0001: dop-yard — architecture and premises

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-12-18 |
| **Package** | `dop-yard` · CLI `dop-yard` / `dop yard` (*Deterministic Orchestration Platform*) |

## Context

A `dop flow` wave runs many lanes in parallel for hours, each walking a workflow with loops, waits and landings.
`dop status`, `dop tail` and `dop session log` answer one question at a time in a terminal; none shows the whole wave at once, nor lets an operator step into any attempt and read what went in and what came out.

`dop-yard` is a companion tool that draws a wave as a train graph over a departure board and opens each attempt's input, output and session.
It pairs with `dop flow` under the `dop` CLI the way `dop-burst` does, as its own repository and distribution.

## The line

**dopflow** owns the facts of a run: what its journals mean, which attempt folds into which, what an edge taken is, what a cost is, and where a prompt or session log lies.
It hands them out through `dopflow.plugin` as read models (`dopflow.run_read`).
**A harness adapter** owns its session log format, through its log reader.
**dop-yard** owns how the facts are arranged and drawn: the lanes, the time axis, the board, the drawer, and the HTTP that carries them to a browser.

## Premises

These premises govern every design decision in `dop-yard`.
A change that breaks or amends a premise requires a new ADR under `docs/adr/`.

**Y1. dopflow owns the facts; dop-yard draws them.**
`dop-yard` imports only `dopflow.plugin` and parses no journal, prompt file or session log itself.
A fact the page needs that the read models lack is added to `dopflow.run_read` first, so `dop` commands and every other reader agree with the page.

**Y2. Read-only.**
`dop-yard` writes nothing: no file, no journal event, no lock, no cache.
Every action an operator may take on what they see (tail, resume, land, stop) stays a `dop` command the page shows for copying.

**Y3. Loopback and offline.**
The server binds `127.0.0.1`, answers only requests whose `Host` names the loopback, and names runs and attempts by id, never by path.
The page loads nothing from outside the server: no CDN, no web font from elsewhere, no analytics.

**Y4. Opt-in companion.**
`dop-yard` runs only while an operator runs it; dopflow runs, journals and lands the same without it.
It installs no daemon, adds no key to the policy and no file to a repository.

**Y5. The inside of a session is read through its adapter.**
The session tab shows what the harness adapter's log reader makes of the log, and the raw lines when no reader is installed; `dop-yard` interprets no harness's log format.

## Placement test for a new feature

Ask these four questions in order; the first yes places the feature:

1. **Harness adapter.** Does it read the log format or session state of one runner (`claude`, `agy`)? Put it in that adapter's log reader.
2. **dopflow.** Is it a fact of a run that a journal holds or implies (a state, an edge, a cost, an arm, an output)? Put it in `dopflow.run_read` and export it through `dopflow.plugin`.
3. **A `dop` command.** Does it change a run, a task or a file? Keep it a `dop` command, and show that command on the page for copying.
4. **dop-yard.** Is it how the facts are arranged, drawn, filtered or carried to the browser? Put it in `src/dop_yard/`.

## Decisions

1. **Standard library server:** `ThreadingHTTPServer` with `GET` only; no web framework, because the server serves one page and two JSON endpoints.
2. **Vanilla page without a build step:** `index.html`, `app.js` and `app.css` ship as they are written; every dynamic text passes `esc()` before it reaches `innerHTML`.
3. **Polling, not push:** the page asks every `2` s while the wave runs and every `10` s otherwise; the wave's JSON leaves out each attempt's outputs, which the page asks for one attempt at a time.
4. **One command:** `dop-yard`, mounted as `dop yard` through the `dop.commands` entry point, with the wave as its only argument.
5. **Packaging:** `dop-yard` is its own distribution depending on `dopflow`; the harness adapters are optional and only structure the session tab.
