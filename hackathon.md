# Hackathon log

- **Project:** dop-yard
- **Event:** Build Break
- **What it does:** Read-only local web view of dopflow waves (train graph, timetable, departure board, attempt drawer) and workflows for review (Ablauf, Fahrplan, Kursbuch).
- **Live app:** not deployed
- **Repo:** https://github.com/dop-hq/yard
- **Frontend:** not deployed
- **Convex deployment:** not deployed
- **Components:** none
- **Partner stack:** none yet
- **Convex features:** none yet
- **Auth:** none
- **AI models:** none
- **Started:** 2026-12-18T14:49:29Z
- **Last updated:** 2026-12-22T17:42:36Z

## Partner evidence

None yet.

## Log

### 2026-12-18 - 364f05e
Built the initial read-only local web view for dopflow waves: a loopback HTTP server, CLI entry point (`dop-yard` / `dop yard`), wave and attempt payload builders reading through `dopflow.plugin`, and a vanilla HTML/CSS/JS live view with a train graph, timetable, departure board, experiments strip, and attempt drawer (`src/dop_yard/cli.py`, `src/dop_yard/model.py`, `src/dop_yard/server.py`, `src/dop_yard/static/index.html`, `src/dop_yard/static/app.js`, `src/dop_yard/static/app.css`).

### 2026-12-19 - 42e1834
Added the workflow view (`/workflow`, `/api/workflow`, and `--workflow`) for reviewing a workflow file or a journaled wave workflow in Ablauf, Fahrplan, and Kursbuch modes with a step detail panel, and added rerun and park exit code display to the live view (`src/dop_yard/cli.py`, `src/dop_yard/model.py`, `src/dop_yard/server.py`, `src/dop_yard/static/workflow.html`, `src/dop_yard/static/workflow.js`, `src/dop_yard/static/workflow.css`, `src/dop_yard/static/app.js`).

### 2026-12-19 - 358461a
Folded the workflow view's detail panel into a collapsible strip at the right edge and added fork rendering in Ablauf where an enum output splits a flow's steps (`src/dop_yard/static/workflow.html`, `src/dop_yard/static/workflow.js`, `src/dop_yard/static/workflow.css`).

### 2026-12-19 - 83e69ba
Added switch-step rendering in Ablauf as a split and join with one branch per case flow (`src/dop_yard/static/workflow.js`, `src/dop_yard/static/workflow.css`, `tests/test_workflow_view.py`).

### 2026-12-20 - working tree
Added optional `started_at` disambiguation to `/api/attempt`, `attempt_payload`, and the live view's attempt selection and URL hash (`at`) so restarted runs that record the same `(node_id, attempt, task_id)` more than once load the exact attempt (`src/dop_yard/model.py`, `src/dop_yard/server.py`, `src/dop_yard/static/app.js`, `tests/test_yard.py`).

### 2026-12-22 - 48c1753
Published at `dop-hq/yard` under the MIT license, with the earlier history squashed into e74deab; the commit ids in the entries above are not part of the public history. The publication includes the `started_at` change above. dopflow and its harness adapters now resolve from `github.com/dop-hq/flow`, so an install from GitHub can find them (`LICENSE`, `pyproject.toml`, `README.md`).
