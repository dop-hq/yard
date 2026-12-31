# dop-yard

**A live, read-only web view of a wave, and a view of a workflow for review,** for `dop flow`, the orchestrator of the Deterministic Orchestration Platform (`dop`).

> Every lane over time; every attempt opened.

**On a phone:** <https://original-dinosaur-861.convex.site> replays a demo wave from the [hosted yard](docs/reference/hosted.md), a separate page on Convex.

<!-- --8<-- [start:intro] -->
`dop-yard` shows a running or finished wave the way a station shows its trains:

1. **Train graph:** every lane of the wave is one line through the workflow's steps over time, with a now line while the wave runs, a mark where a loop sends a lane back, and the lane's name at the end of its line.
2. **Timetable:** the steps down the left side, flow by flow; each step's rules (`when`, `on_fail`, `on_findings`) are letters beside its name and spelled out in its tooltip.
3. **Departure board:** one row per lane with its step, state, last loop, time, cost and runner, sortable by each column.
4. **Experiments:** when lanes sit in arms of an experiment, a strip over the board counts each arm's lanes, landings, median time and cost, and pressing an arm dims the lanes of the others.
5. **Drawer:** following a lane turns the board into that lane's drawer: its attempts on the left, and for the chosen attempt its input (the prompt as sent, or the command), output (findings, declared outputs, exit code) and session (the log as the runner's adapter reads it).
6. **Workflow view:** a workflow file, or the workflow a wave journaled, for review: its flows as BPMN lanes (Ablauf), the outputs between its steps (Fahrplan) and the workflow as a book of flows (Kursbuch), with each step's description, rules, prompt, routing and `dop validate` findings in a panel.

It reads the runs directory through `dopflow.plugin` only, binds `127.0.0.1`, loads nothing from outside, and writes nothing: every action stays a `dop` command the page shows for copying.
<!-- --8<-- [end:intro] -->

<!-- --8<-- [start:quickstart] -->
## Installation

`dop-yard` needs `dopflow` and, for structured session logs, the harness adapters the runs used (`dopflow-claude`, `dopflow-agy`).

```bash
uv tool install git+https://github.com/dop-hq/yard \
  --with "dopflow-claude @ git+https://github.com/dop-hq/flow#subdirectory=packages/dopflow-claude" \
  --with "dopflow-agy @ git+https://github.com/dop-hq/flow#subdirectory=packages/dopflow-agy"
```

In a checkout, `uv sync` installs the package and takes `dopflow` from its Git repository. To work against a local `flow` checkout next to this one, install it over the synced environment:

```bash
uv sync --group docs
uv pip install -e ../flow -e ../flow/packages/dopflow-claude -e ../flow/packages/dopflow-agy
uv run --no-sync dop-yard
```

## Quickstart

```bash
dop-yard                                  # the running wave, else the latest one, on http://127.0.0.1:8765/
dop yard 20261215-2056-d899 --open        # a given wave, mounted into dop through dop.commands
dop yard --runs-dir ../other/.dopflow/runs --port 0
dop yard --workflow workflow.yaml          # the workflow view of a workflow file, on /workflow
```
<!-- --8<-- [end:quickstart] -->

## Reference

- [Architecture](docs/reference/architecture.md): the read path from the journals to the page, and the modules.
- [Reading the view](docs/reference/view.md): train graph, timetable, departure board, drawer, states, keys and the shareable URL.
- [Reading the workflow view](docs/reference/workflow-view.md): the Ablauf, Fahrplan and Kursbuch views and the panel.
- [How the workflow view draws a workflow](docs/reference/workflow-drawing.md): which key of the workflow makes each lane, box, mark and fork.
- [CLI](docs/reference/cli.md): `dop-yard` / `dop yard`, its argument and options.
- [HTTP](docs/reference/http.md): the routes the page reads, their JSON, and what the server refuses.
- [The hosted yard](docs/reference/hosted.md): the public replay page on Convex, how to store a recording and publish it.

## Architecture

- [ADR-0001: Architecture & premises](docs/adr/0001-architecture.md): premises Y1–Y5 and the placement test every design change is checked against.
- [ADR-0002: The hosted yard](docs/adr/0002-hosted-yard.md): what a page outside the machine may store and show, premises H1–H7.
- [ADR-0003: Accounts](docs/adr/0003-accounts.md): your own waves on the hosted yard, premises P1–P7.
- [ADR-0004: Posts](docs/adr/0004-posts.md): posts to X that the operator approves, premises X1–X8.
- [ADR-0005: Follow](docs/adr/0005-follow.md): a running wave goes to your account as it changes.
- [ADR-0006: Running waves](docs/adr/0006-running-waves.md): the hosted page shows a running wave as it stands.
- [ADR-0007: Sign of life](docs/adr/0007-sign-of-life.md): a long step that changes nothing still reads as running.
- [ADR-0008: One follow](docs/adr/0008-one-follow.md): only one `follow` of a user reads a runs directory.
- [ADR-0009: One yard](docs/adr/0009-one-yard.md): `follow` and `push` send to the yard they started with.
