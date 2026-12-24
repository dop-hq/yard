# HTTP

The server answers `GET` on `127.0.0.1` with two pages, their assets and three JSON endpoints.
Each response carries `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and a `Content-Security-Policy` that allows scripts, fonts and fetches only from `'self'`, inline styles and `data:` images, and denies framing, `<base>` tags and form actions (`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`).

## Routes

| Route | Answers |
|---|---|
| `/`, `/index.html` | the live view |
| `/workflow`, `/workflow.html` | the [workflow view](workflow-view.md) |
| `/static/<asset>` | `app.css`, `app.js`, `workflow.css`, `workflow.js` and the three font files of `ASSETS`, nothing else under `static/` |
| `/api/wave[?run=<id>]` | the wave as the page draws it |
| `/api/attempt?run=<id>&node=<flow>/<step>&attempt=<n>[&task=<id>][&started_at=<ts>]` | one attempt whole |
| `/api/workflow[?run=<id>]` | a workflow as dopflow reads it for review |

## `/api/wave`

`run` names a wave run or a unit run of it; without `run`, the wave the command named, else the running wave, else the latest one.
The answer is an object:

- `now`: the server's time, ISO 8601 in UTC; the page measures running attempts against it.
- `live`: whether a scheduler runs this wave now.
- `wave`: the wave run with its attempts.
- `units`: each unit with its id, pool, tasks, start order, last unit run id, lane and status.
- `runs`: each unit run with its attempts, including earlier runs of a unit.
- When `live` is false, an unfinished run has the status `interrupted` and a `finished_at` of its last event, the wave run that of the whole wave; an open attempt is `interrupted` with an `ended_at`, also in `/api/attempt`, and a unit left `running` or `waiting` takes its run's status.
- `workflow`: the wave's workflow, its flows and their steps with rules, or `null` when the copy the wave journaled is gone or no longer parses.
- `experiments`: the experiments of the policy the command read, by name, each with `applies_to`, `enabled`, `hypothesis`, `min_samples_per_arm` and its `arms` (`account`, `weight`, `model`, `flow`); `{}` without a policy.
- `experiments_error`: why `experiments` is empty although a policy was given, else `null`.

Each run carries `experiments`, its tasks' arms as `{<task>: {<experiment>: <arm>}}`: the arm policy.yaml assigned and the latest value of each `experiment.<name>` output, as `dop report` lists them.
Each run and each attempt carries `last_event_at`, the time of the last event in the run's journal or of the attempt.
Each attempt carries `experiment` and `arm`, the policy experiment and arm that routed it, `null` when none applied.

An attempt here carries no `outputs`, no `cmd`, and its `error` cut to `400` characters; `findings` counts the entries of its `*.findings` outputs and `output_keys` names its outputs.
Without any wave in the runs directory, the answer is `{"empty": true, "runs_dir": "<dir>"}`.

## `/api/attempt`

The answer is an object:

- `now`: the server's time.
- `attempt`: the attempt's read model whole, with `outputs`, `cmd` and the full `error`.
- `prompt`: the prompt as sent, or `null` when the run directory holds none.
- `log`: `null` without a log, else `harness`, `steps` (the log reader's structured steps, or `null` without a reader), `lines` (the last `4000` raw lines when `steps` is `null`) and `lines_left_out`.

## `/api/workflow`

`run` names a run whose journaled workflow to read; without `run`, the file `--workflow` named.
No parameter names a path: the server reads only the workflow file the command named and the copies runs journaled.
The answer is `now` and the fields of dopflow's `WorkflowFileRead`:

- `path`, `sha256`: the file read, the copy for a run.
- `run_id`, `source_path`, `source_changed`: for a journaled workflow, the run, the file it was copied from, and whether that file differs from the copy now.
- `valid`: whether `dop validate` accepts the workflow.
- `workflow`: its name, entry, land flow, description, flow descriptions and flows with their steps, read leniently so an invalid workflow still shows; a `switch` step carries `by`, `cases` and `default`.
- `flow_order`, `unreached`: the flows in the order a run reaches them, then the flows nothing reaches.
- `modules`: each module with its description, access, `requires`, command, prompt and resume prompt with their text, its placeholders, outputs, and the steps that use or call it.
- `outputs`: each output with the modules and steps that write it, every place that reads it, and `unread` or why it needs no reader (`exempt`).
- `issues`: `dop validate`'s errors and warnings, each with the flow, step or module it concerns.
- `policy`, `policy_error`, `routes`, `experiments`: the policy read, why it does not read, each agent module's routing per tier, and the policy's experiments.

## Refusals

- `403` with a JSON `error` when the `Host` header names anything other than `127.0.0.1`, `localhost` or `[::1]`, with or without a port, so a page that rebinds its own domain to the loopback reads nothing.
- `404` with a JSON `error` for any other path, an asset outside `ASSETS`, a run id with `/`, `\`, `..` or `.`, a run or attempt that does not exist, an `attempt` that is not a number, and `/api/workflow` without a workflow file, with a run that journaled none, or for a file that holds no YAML mapping.
- The server answers no other method than `GET`, through Python's default `501`.
