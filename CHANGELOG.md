# Changelog

Release notes for `dop-yard` are generated from commit messages (see [CONTRIBUTING.md](CONTRIBUTING.md#commit-form) for the commit format and [AGENTS.md](AGENTS.md) for the present-tense rule).

During `0.x`, minor versions may change the command's options or the JSON of the HTTP endpoints; every such change is noted here.

## Unreleased

### Running waves

- Only one `dop-yard follow` of a user reads a runs directory: a second one ends with exit code `1` before it asks or sends anything of the yard, names the directory and the PID of the running one, and prints `kill <pid>` to copy. A refused one keeps no lock, and one that finds the running one ending starts. A runs directory that was moved, or a new one with the device and inode of a removed one, is free for a new `follow` while the running one does not read it. The lock lies in `~/.local/state/dop-yard/follow` and ends with the process; a `follow` of an earlier version is not seen ([ADR-0008](docs/adr/0008-one-follow.md)).
- The hosted page shows a running wave of your account at the present moment and moves on as changes arrive: elapsed times count on, the slider goes back and `Now` returns, and the end summary shows when the wave ends. After `5` minutes without news it says since when and stops counting ([ADR-0006](docs/adr/0006-running-waves.md)).
- A step that runs for a long time and changes nothing reads as `Running`: while the wave's scheduler is alive, `dop-yard follow` sends a sign of life when nothing went for about a minute, and the page says `Quiet` only when neither a change nor a sign of life arrived for `5` minutes ([ADR-0007](docs/adr/0007-sign-of-life.md)).
- **For a deployment of the hosted yard:** it gets the function `recordings:alive`, and the table `tallies` two optional fields and an index, with its next deployment; no variable and no data migration is needed. An older `follow` goes on working with it.
- **For a deployment of the hosted yard:** it gets the functions `waves:attempts` and `waves:pulse` and a new index on the table `attempts` with its next deployment; no variable and no data migration is needed.
- `dop-yard follow` never replaces a `[name]` in a park reason on your account with the name it stands for while the task is parked with the same reason, and a `follow` that starts with another `--details` or `--hide` does not send an unchanged `interrupted` or `failed` wave again for its park reasons alone. A reason that goes with the replacements of both keeps the words between two hidden names.
- `dop-yard follow` sends each running wave to your account as it changes, and its final state when it ends ([ADR-0005](docs/adr/0005-follow.md)). It sends new and changed lanes and attempts, and with `--details` the content of each attempt once it ended.
- A followed wave whose content fills what one wave may take still ends on the yard with all its lanes and attempts: the yard stops content `2 MB` short of the limit, also for an earlier `follow`. Where rows find no room beside stored content, as after a `push --details` that filled the wave, the yard drops content for them. The input, error and outputs of an attempt count against its share of bytes as its session does, so `push --details` and `--export --details` cut them in a wave of many attempts.
- `~/.config/dop/yard.toml` gives `follow` and `push` their runs directories, details and names to hide; details can be on for named directories only, and the command line wins. `push` takes `--no-details`.
- **For a deployment of the hosted yard:** it gets the functions `recordings:change`, `recordings:held` and `recordings:unfinished` and the table `tallies` with its next deployment; no variable and no data migration is needed.

### Posts to X

- **Breaking for a deployment of the hosted yard:** it needs the Convex variable `WORKOS_API_KEY`; a yard that does not post sets it to `none` before its next deployment.
- `dop-yard post add` keeps the text on standard input as a draft on the yard; `--local` only prints it. The yard's operator posts each draft by hand or has the yard send it to X through WorkOS Pipes ([ADR-0004](docs/adr/0004-posts.md)).
- The hosted page has three views, Flow, Retros and Posts; visitors try the last two with invented data.
- `dop-yard post evaluation <file.json>` keeps the named figures of an evaluation and the learnings on standard input for the operator.
- The notifier `post`, named in `policy.yaml` as `notifiers: [post]`, leaves a draft for each wave that landed.

### Fixed

- The hosted page's pane of an ended attempt without content keeps its text while its wave runs, instead of showing `Loading.` at every change and sign of life.
- `--export --details`, `push --details` and `follow --details` work when your user name is a word of the recording's own, such as `max`, `runner`, `node` or `claude`: it is searched for in run ids, task ids, lane labels, pools, names of the workflow, loop targets and park kinds, and a refusal names the field.
- `dop-yard follow` sends what `dop resume` adds to a wave that was sent as `interrupted` or `failed`, with the content of the attempts that ran again, also when the resume started and ended between two looks or while no `follow` ran. A `follow` that starts compares the `interrupted` and `failed` waves among your account's `20` latest with their journals, and sends only those that differ; the hosted yard needs no deployment for it.
- The hosted page's replay of a wave that arrives while the page is hidden or shows retros or posts waits until you see it, instead of running unseen.
- The view and `--export` read the waves of the current dopflow, whose journals hold `when_evaluated` events. `dop-yard` needs dopflow's plugin contract 4.5; `uv sync` installs it in a checkout, and an installed `dop-yard` is installed again.
- `/api/wave` and `/api/attempt` carry `last_event_at` for each run and attempt, and a wave no scheduler runs, its lanes and its open attempts end with that event, waits and resumed starts included.
- The hosted yard's headline counts `closed` lanes as stopped and reports `everything landed` only when the wave has current lanes and every one is `ok`.

### Security

- A hidden name is replaced whatever white space stands between its words, in composed and decomposed Unicode, and as one with a name it overlaps, in content, park reasons and the refusal of a post. Where `dopflow` cut an error to its end, the rest of a name at its start is replaced too.

- `dop-yard follow` sends nothing of a runs directory in whose path a symlink came to stand after its start, sends a wave that started before it did and that no scheduler runs only when your account holds it with the same start, and keeps a removed wave away also after a login as another account and back.

- `dop-yard follow` sends to the yard you are signed in at when it starts, and to no other: after a `login` at another yard it ends with exit code `1` and names both, instead of sending the running wave there, with `--details` the prompts, outputs and sessions too. `push` keeps to the yard it started with too, also while it still reads the wave. A new `login` at the same yard goes on as before; a `follow` that you or a supervisor start afterwards sends to the new yard ([ADR-0009](docs/adr/0009-one-yard.md)).

- A hidden name that the `160`-character cut of a park reason runs through no longer goes out in part with `push`, `follow` or `--export --details`: the reason ends in `[name]…`. What your account already holds is replaced when the wave is pushed again, or when a `follow` sends its lane.

- `readHash` in the live view accepts only `input`, `output` and `session` as the `tab` hash parameter, and the local server sends a `Content-Security-Policy` header that blocks inline scripts and foreign hosts.

### Changed

- A deployment of the hosted yard needs the Convex variables `WORKOS_CLIENT_ID`, `WORKOS_ISSUER`, `YARD_ACCOUNTS` and `YARD_OPERATOR`; a yard without accounts sets the first two to `none` and the others to `nobody` before its next deployment.
- `dop-yard` has commands; without one it is `view`, so every earlier call means what it did.

### Added

- `dop-yard login`, `push`, `remove` and `logout`: keep ended waves in an account at the hosted yard, where only you see them. `push` sends metadata, and prompts, outputs and sessions only with `--details`. An account has a quota, and its oldest waves go when it is full.
- The hosted yard signs in with WorkOS AuthKit and shows an account its own waves, each at its end first; everybody else sees the demo.
- The hosted yard offers the stored waves to choose from when it holds more than one.

- `dop yard` (also `dop-yard`): a read-only web view of a wave on 127.0.0.1. The train graph draws every lane over time against the workflow's steps, the timetable spells out each step's rules in its tooltip, the departure board lists one row per lane, and following a lane opens its drawer with each attempt's input (the prompt as sent), output (findings and outputs) and session (the harness's log reader, else the raw log).
- The server answers only requests whose `Host` names the loopback.
- Experiments: when lanes sit in arms of a policy experiment or of an `experiment.<name>` output, a strip over the departure board shows each arm's lanes, landings, median time and cost against the policy's `min_samples_per_arm`, with `dop compare <experiment>` to copy; pressing an arm dims the other arms' lanes in the graph and on the board. The board gains an `Arm` column and the drawer the attempt's and lane's arms. `--policy` now also names the policy whose experiments the page reads.
- The workflow view: `dop yard --workflow <path>` shows a workflow file at `/workflow`, and the live view's `Workflow` link shows the workflow a wave journaled, with a notice when its file has changed since. Three views on one selection: Ablauf draws each flow as a BPMN lane with its conditions, loops, calls and ends; Fahrplan marks which step writes and reads each output and the outputs nobody reads; Kursbuch reads the workflow as a book of flows with their rules spelled out. The panel shows a step's description, rules, reads and writes, `dop validate` findings, folded prompt and routing from the policy, and for a pool how it runs its tasks: a lane per unit, its flow once per task. The board part names the task provider, the intake, how tasks form units and what the workflow writes to the board on each run event. Ablauf draws the board as a data store with dotted arrows to the steps that read the task and from the steps that write to the board, and each end of a task's flow says what the board gets; when several tasks form a unit, a frame marks the flow a pool runs as running once per task of the unit, one task after the other; Fahrplan gives the names the provider fills columns of their own. `GET /api/workflow[?run=<id>]` serves it; it needs dopflow's plugin contract 3.10.
- Ablauf draws a `type: switch` step as a split gateway with `by` over it, one way per case flow labelled with its values and opening that flow's lane, meeting at a join gateway before the next step. It reads `by`, `cases` and `default` from `StepRead` in dopflow's plugin contract 3.11 and drops the fork inference from `runs_for`.
- The workflow view's panel folds into a strip at the right edge with `Hide` and opens again from the strip, which names the choice; the browser keeps the fold.
- `dop-yard [WAVE] --export` prints the recording of an ended wave as JSON: the metadata the hosted yard may show, copied field by field, without prompts, logs, outputs, errors, accounts or paths. `--details` adds prompts, outputs and sessions for a wave that may be public and replaces paths, addresses, keys and the names given with `--hide`. A park reason that holds a credential stays behind in both; `docs/reference/cli.md` names the forms of credentials, keys and paths the patterns cover.
- The hosted yard (`hosted/`): a public page on Convex that replays the recording of a wave in two minutes, made for a phone. It shows the lanes with the reason of a parked one, the train graph, and the wave's duration and cost, opens each attempt's input, output and session when the recording holds them, and reports its own errors to Sentry when a DSN is configured. The local view stays as it was.
- A wave no scheduler runs, as after a crash, shows its unfinished lanes and attempts as `interrupted`, ending with their last event, in the view and in the export.
- The export names plain names such as `implement_v2`, says which rule a refused name breaks, and gives every unit run a lane, also after a pool ran again or a task passed through two pools.
- Storing a recording again keeps the earlier version on the page until the last part of the new one arrived.
- A docs site (`zensical.toml`, `docs/`) with the architecture, the view, the CLI, the HTTP endpoints and ADR-0001.
