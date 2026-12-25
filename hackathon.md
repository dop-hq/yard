# Hackathon log

- **Project:** dop-yard
- **Event:** Build Break
- **What it does:** Shows waves of coding agents run by dopflow: a read-only local web view (train graph, timetable, departure board, attempt drawer, workflow review) and a public page, made for a phone, that replays a recorded wave with its lanes, duration and cost; whoever signs in there sees the waves they sent from the command line. Keeps each wave\'s retro and drafts short posts about what it taught.
- **Live app:** https://original-dinosaur-861.convex.site
- **Repo:** https://github.com/dop-hq/yard
- **Frontend:** Convex static hosting
- **Convex deployment:** https://original-dinosaur-861.convex.cloud
- **Components:** @convex-dev/static-hosting
- **Partner stack:** convex, workos, sentry
- **Convex features:** schema, tables, indexes, queries, mutations (public and internal), realtime queries, scheduled functions, registered component, actions
- **Auth:** WorkOS
- **AI models:** none
- **Started:** 2026-12-18T14:49:29Z
- **Last updated:** 2026-12-25T13:11:41Z

## Partner evidence

- **Convex:** stores recordings of waves in indexed tables, serves them through public queries that the page subscribes to, takes the public demo in through internal mutations and the waves of an account through authenticated ones that count its quota, deletes in scheduled functions, and hosts the page through the static hosting component (`hosted/convex/schema.ts`, `hosted/convex/waves.ts`, `hosted/convex/recordings.ts`, `hosted/convex/accounts.ts`, `hosted/convex/convex.config.ts`, `hosted/web/main.ts`)
- **WorkOS:** AuthKit signs people in on the page, and its device flow on the command line; Convex checks the token and takes the owner of a wave from it. The published page admits the author's account only for now, everybody else sees the demo (`hosted/convex/auth.config.ts`, `hosted/convex/access.ts`, `hosted/web/signin.ts`, `src/dop_yard/account.py`). Posting to X goes through WorkOS Pipes, so the yard holds no X credential: built and tested against stubs, switched off on the published page, never run against X (`hosted/convex/posts.ts`)
- **Sentry:** reports the errors of the hosted page's own code, without user data, cookies, locale or replay content; on in the published page, off in a build without a DSN (`hosted/web/errors.ts`, `hosted/web/main.ts`, `hosted/scripts/build.mjs`)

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

### 2026-12-22 - 9e4b677
Gave a hosted page its own premises beside the local view, which stays offline and read-only (`docs/adr/0002-hosted-yard.md`). `dop-yard --export` prints the recording of an ended wave: an allowlist of metadata without prompts, logs, commands, errors or paths (`src/dop_yard/recording.py`). Convex stores recordings and returns one to the page; tests run the functions without a deployment. Convex features: schema, indexes, query, internal mutations, static hosting component (`hosted/convex/schema.ts`, `hosted/convex/waves.ts`, `hosted/convex/recordings.ts`, `hosted/tests/waves.test.ts`).

### 2026-12-22 - 86fd239
Built and deployed the hosted yard: a page that replays a wave of an hour and a half in two minutes, with the lanes, the reason a lane is parked, the train graph, and the wave's duration and cost (`hosted/web/replay.ts`, `hosted/web/draw.ts`, `hosted/web/main.ts`, `hosted/scripts/build.mjs`). Sentry receives the page's own errors; a test error from the live page arrived (`hosted/web/errors.ts`). The wave shown is demo data and labelled so: a script writes its journals, because the one real wave run for the demo failed in its review step (`tests/simulated_wave.py`, `hosted/demo/recording.json`).

### 2026-12-23 - 43e92d9
The hosted page opens each attempt with its input, output and session, on a phone and on a desktop (`hosted/web/draw.ts`, `hosted/web/main.ts`). The content comes from a second Convex query when an attempt is opened, and leaves the machine only when the operator exports with `--details`, which replaces paths, addresses, keys and given names (`src/dop_yard/details.py`, `hosted/convex/waves.ts`). A wave larger than one command line is stored in parts (`hosted/scripts/store.mjs`, `hosted/convex/recordings.ts`). A failed wave now says so in the headline.

### 2026-12-24 - 58e35dd
A recording now survives the waves that go wrong. A wave whose scheduler died exports its unfinished lanes and attempts as interrupted, ending with their last event, and every unit run gets a lane, also after a pool ran twice (`src/dop_yard/stopped.py`, `src/dop_yard/recording.py`). Storing a recording again keeps the earlier version on the page until the last part of the new one has arrived (`hosted/convex/recordings.ts`, `hosted/convex/waves.ts`); tests run the exports of eight such waves through the Convex functions (`hosted/tests/waves.test.ts`). The hosted headline counts interrupted and closed lanes and says that everything landed only when it did (`hosted/web/draw.ts`). `--details` recognizes many more forms of credentials, keys and paths, and a park reason that holds a credential stays on the machine (`src/dop_yard/credentials.py`, `src/dop_yard/details.py`). The local view sends a Content-Security-Policy (`src/dop_yard/server.py`).

### 2026-12-24 - a6c956b
The hosted yard has accounts, so an operator can look at their own waves from a phone. `dop-yard login`, `push`, `remove` and `logout` work like the sign-in of `gh`: a code to confirm in any browser, then ended waves go to the account, as metadata unless `--details` asks for prompts, outputs and sessions (`src/dop_yard/account.py`, `src/dop_yard/cli.py`). WorkOS AuthKit signs people in on the page and on the command line; every Convex function takes the owner from the checked token, never from an argument (`hosted/convex/auth.config.ts`, `hosted/convex/access.ts`, `hosted/web/signin.ts`). An account has a quota and a monthly allowance, and its oldest waves go when it is full (`hosted/convex/limits.ts`, `hosted/convex/accounts.ts`, `hosted/convex/recordings.ts`). Visitors see the demo as before, and the page asks WorkOS for nothing until somebody signs in. Tests cover two accounts with the same wave, tokens of another application, the quota and the renewal of a session (`hosted/tests/access.test.ts`, `tests/test_account.py`). Convex features: public mutations with authentication, scheduled functions.

### 2026-12-25 - a7a0163
The page has three views now: Flow replays the waves, Retros shows each wave evaluation with its figures and learnings, and Posts turns a learning into a short post with the length X counts, to copy or to send through WorkOS Pipes. The operator of the yard sees their own; visitors try Retros and Posts on invented data that stays in the page (`hosted/web/desk.ts`, `hosted/web/retro.ts`, `hosted/web/demo-desk.ts`, `hosted/convex/posts.ts`, `hosted/convex/evaluations.ts`). A wave that lands drafts its own post from its figures (`src/dop_yard/notifier.py`). The published page has no key for posting, and no post has been sent to X from it. Convex features: actions, scheduled functions.
