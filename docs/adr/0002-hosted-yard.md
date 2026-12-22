# ADR-0002: the hosted yard — a separate surface beside the local view

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-12-23 |
| **Package** | `hosted/` · a web page and Convex functions, not part of the `dop-yard` distribution |

## Context

A wave runs for an hour or more, and its operator wants to leave the desk while it does.
The local view cannot follow them: it binds `127.0.0.1` and loads nothing from outside (Y3), it writes nothing (Y2), and it installs nothing that runs on its own (Y4).
Those premises also keep prompts, source code and session logs on the machine, so opening the local server to the network is not an option.

A page on a phone needs far less than the local view shows: which lanes run, land or wait for a person, why a lane is parked, and at the end how long the wave took and what it cost.

## Decision

The **hosted yard** is a second surface with premises of its own.
ADR-0001 stays as it is and governs the local view: `src/dop_yard/`, its server and its pages.
The code of the hosted yard lies in `hosted/`, and neither surface needs the other to run.

## Premises

**H1. Metadata only.**
The hosted yard stores and shows the fields of a **recording** and nothing else.

| | |
|---|---|
| **May be sent, stored and shown** | wave and unit run ids, task ids, flow and step names, step kind and access, the target and limit of a step's loops, attempt numbers, states, start and end times, the runner (harness and model), token counts, measured and estimated cost, the number of findings, the loop an attempt took, the kind of a park and its reason |
| **Never leaves the machine** | prompts, session logs, commands, outputs, the text of findings, errors, task titles and descriptions, `when` conditions, policy, account and experiment names, lane and branch names, commits, paths, host names and addresses |

**H2. An allowlist decides, on the machine.**
`dop_yard.recording` copies the listed fields one by one, so a field that dopflow adds later stays on the machine until this ADR lists it.
A name that is a path, an address or a key stops the export.
The reason of a park is the only free text: it becomes one line of at most `160` characters, and stays behind when it looks like it holds a path, an address, a host, a file name or a credential.
The check knows patterns, not meaning: the operator reads what the export prints before they publish it.
The table definitions in Convex refuse a field they do not name.

**H3. Visitors read.**
Every public function is a query.
Data enters through internal functions, which only an operator signed in to the Convex project can call.
A visitor starts no run, no sandbox and no write.

**H4. Facts keep their owner.**
dopflow owns the facts and `dopflow.plugin` hands them out (Y1), for the recording as well.
The hosted page arranges and draws them; it derives a lane's state at a moment of the replay from the attempts' times, and no fact beyond that.

**H5. A replay says that it is one.**
A replay names its source on the page: `recorded` for a wave that ran, `simulated` for demo data written by a script.
It names how much faster than the wave it plays, and its times and cost are the wave's, not the replay's.

**H6. Outside services are named.**
The page talks to its Convex deployment, which also serves it, and to Sentry when a DSN is configured at build time.
Sentry receives the errors of the page's own code, without cookies, user data or replay content.
The page loads no script, style or font from anywhere else.

## Placement test

ADR-0001's test applies first.
A feature of `dop-yard` that needs a network, an account or a write belongs in `hosted/`; one that needs a prompt, an output or a session log belongs in the local view.

## Consequences

- The local view keeps its promise: `dop-yard` opens no outgoing connection and writes no file. `dop-yard --export` prints a recording to standard output, and the operator reads it before they seed it.
- `hosted/` has a build step and `npm` packages, because the Convex and Sentry clients ship as modules; `src/dop_yard/static/` stays without either.
- Sending a running wave to the hosted yard is a further decision: it needs an authenticated write path, which H3 does not grant.
