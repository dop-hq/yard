# Architecture

`dop-yard` is a companion tool of `dop flow`: a small HTTP server and two static pages, one that draws a wave from its journals and one that shows a workflow for review.
It holds no state of its own; every request reads the runs directory again.
`dop-yard follow` reads the same runs directories to send running waves to an account at the [hosted yard](hosted.md#running-waves).

## The read path

A wave reaches the page in four steps, each owning one concern.

```mermaid
flowchart TB
    J["runs/&lt;run&gt;/events.jsonl<br/>prompts, session logs"] --> R["dopflow.run_read<br/>(through dopflow.plugin)"]
    H["harness adapter<br/>LogReader"] --> R
    R --> M["dop_yard.model<br/>wave_payload, attempt_payload, workflow_payload"]
    W["workflow.yaml<br/>prompts, policy.yaml"] --> R
    M --> S["dop_yard.server<br/>127.0.0.1, GET only"]
    S --> P["static/index.html<br/>app.js, app.css"]
    S --> V["static/workflow.html<br/>workflow.js, workflow.css"]
```

- `dopflow.run_read` reads a wave and its unit runs from their journals into read models: lanes, attempts, edges taken, the wave's workflow, prompts and session logs.
- The harness adapter's log reader structures an agent session's log; without one for the attempt's harness, the raw lines go to the page.
- `dopflow.run_read` also reads the policy's experiments (`read_experiments`), so the page can name every arm an experiment declares.
- `dopflow.run_read` reads a workflow for review (`read_workflow`, `read_journaled_workflow`): its descriptions, modules and prompts, the outputs and their readers, `dop validate`'s findings at their steps, and the routing from the policy.
- `dop_yard.stopped.settle` takes a wave that no scheduler runs and ends what its journals left open: unfinished runs and attempts are `interrupted` and end each with its own last event (`last_event_at` in the read models), the wave run with the last event of the whole wave.
- `dop_yard.model` and `dop_yard.recording` pass a wave through `settle` before they use it.
- `dop_yard.model` turns the read models into the JSON the pages read: `wave_payload` keeps each attempt slim (no outputs, no command, the error cut to `400` characters), `attempt_payload` serves one attempt whole, `workflow_payload` one workflow.
- `dop_yard.server` answers `GET` on the loopback and names runs and attempts by id, never by path ([HTTP](http.md)).
- The live view draws the train graph, the timetable, the departure board and the drawer in the browser, without a build step and without a framework ([Reading the view](view.md)).
- The workflow view draws the workflow as BPMN lanes, as a grid of outputs between steps and as a book of flows, from one answer of `/api/workflow` ([Reading the workflow view](workflow-view.md)).

## Modules

- `src/dop_yard/cli.py`: the Typer command `yard`, mounted as `dop yard` through the `dop.commands` entry point and installed as the script `dop-yard` ([CLI](cli.md)).
- `src/dop_yard/server.py`: `make_server`, the request handler, the asset whitelist `ASSETS` and the loopback `Host` check.
- `src/dop_yard/model.py`: `wave_payload`, `attempt_payload` and `workflow_payload`, with `ERROR_CHARS` (`400`) and `LOG_LINES` (`4000`, the raw log lines an attempt sends, from its end).
- `src/dop_yard/stopped.py`: `settle`, which the view's payloads and the recording pass a wave through.
- `src/dop_yard/follow.py`: `Follower`, which looks for running waves and sends what the yard does not hold of them ([CLI](cli.md#following-running-waves)).
- `src/dop_yard/follow_lock.py`: `held`, the locks that let only one `follow` of the user read a runs directory ([CLI](cli.md#one-follow-per-runs-directory)).
- `src/dop_yard/account.py`: all of the network: the sign-in, the session and the calls of the yard.
- `src/dop_yard/settings.py`: the defaults of `follow` and `push` in `~/.config/dop/yard.toml` ([CLI](cli.md#settings)).
- `src/dop_yard/recording.py`: `snapshot`, the fields of a wave as it stands, and `recording`, the allowlist of fields that `--export` prints ([CLI](cli.md#the-recording)), and `public_reason`, which lets a park reason through or leaves it out.
- `src/dop_yard/details.py`: `details` and `Scrubber`, the content of attempts that `--details` adds and what is replaced in it ([CLI](cli.md#the-content-of-attempts)).
- `src/dop_yard/credentials.py`: the credential names and key formats both exports know ([CLI](cli.md#covered-forms)).
- `src/dop_yard/static/`: `index.html`, `app.js` and `app.css` (the live view), `workflow.html`, `workflow.js` and `workflow.css` (the workflow view), and the self-hosted fonts with their licence.

The hosted yard in `hosted/` is a surface of its own and shares only the colour tokens and fonts of `static/app.css` ([The hosted yard](hosted.md)).

## Polling

The page asks `/api/wave` every `2` s while the wave runs and every `10` s once it has ended or no wave exists.
A rebuild keeps the focused control, the open log entries and the scroll of the drawer, waits while text is selected, and replaces nothing whose HTML has not changed.
The drawer asks `/api/attempt` for the chosen attempt when it opens and again on each poll while that attempt runs.
The workflow view asks `/api/workflow` once, when it loads; a reload reads the workflow, its prompts and the policy again.

## Following

`follow` looks every `15` s: it reads the running wave of each runs directory with `read_wave`, takes its `snapshot`, and sends the rows that differ from what the yard holds, with `read_attempt_prompt` and `read_attempt_log` for the content of an attempt that ended.
Before it asks the yard anything, it takes the lock of each runs directory, which it holds until it ends.
It asks through `account.AccountAt`, which holds the yard of the session at the start.
Each call takes the yard and the token from one read of the session and raises `account.Moved` before it posts anything when that yard is another one, which ends `follow` ([ADR-0009](../adr/0009-one-yard.md)).
It asks the yard what it holds at its start and after a failed call, and keeps that in memory only.
At its start it follows the waves of `recordings:unfinished`, and those that `waves:list` gives as `interrupted` or `failed`, and sends one of the latter only when its `snapshot` differs from what the yard holds.
One that only the yard names, because it started before `follow` did and no scheduler runs it, goes only when `recordings:held` gives its start as the journal has it.
A park reason that differs from the held one only by `[name]` replacements (`details.united`) is no such difference.
It counts as that only while the lane is parked with the same text as when the yard got it, which `follow` reads from the attempts the lane had ended by then.
In every look, such a reason that goes takes the replacements of both, so a name the yard holds as `[name]` stays hidden.
It lays the held one over that text and replaces what it covers and what the running `follow` finds there (`details.united_in`), so the words between two hidden names stay.
Of each ended wave that it sent or compared, it keeps the size and time of the `events.jsonl` of the wave run and its unit runs, and follows the wave again once one differs, as after a `dop resume` that started and ended between two looks.
A look takes these with `stat` alone, so it reads no journal of an ended wave that was not written.
A running wave of which nothing went for `60` s gets a sign of life, `recordings:alive`, after a look that saw its scheduler alive.

## Boundary to dopflow

`dop-yard` imports only `dopflow.plugin`: `read_wave`, `read_run`, `read_attempt_prompt`, `read_attempt_log`, `read_experiments`, `read_workflow`, `read_journaled_workflow`, `resolve_runs_dir` and their models.
A fact the page needs that the read models lack goes into `dopflow.run_read` first ([ADR-0001](../adr/0001-architecture.md), Y1).
