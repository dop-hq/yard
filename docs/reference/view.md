# Reading the view

The page has a top bar, the train graph with its timetable, and under a splitter the departure board, which turns into a lane's drawer when you follow the lane.
Every state shows in words as well as in colour, and colour marks state only: amber is waiting or parked, red is failed, the board blue is running and loop rounds.

![The view on a running wave with two experiments over the board, eight of twelve lanes landed](../assets/yard.png)

## Top bar

- The workflow's name, the wave's run id, and `Live` while the wave runs, else its end state and time.
- `Landed`: the unit lanes that landed, of all unit lanes.
- `Running`: the lanes whose last attempt runs now.
- `Failed · parked`: the unit lanes that failed and that parked.
- `Cost`: the measured cost of the wave and its unit runs, with the estimate beside it under `≈`.
- `Elapsed`: from the wave's start to now, or to its end.

The browser tab's title is `<landed>/<units> · dop yard`, with `●` in front while the wave runs, so a pinned tab shows progress.

## Train graph

Each lane is one line, time runs to the right, and each row is a step.

- A segment on a step's row is one attempt: grey once it ended, thick board blue while it runs, dashed amber while it waits for an account or a lock, red where it failed.
- The thin link between two segments is the lane moving on to its next step.
- An arrow marks a loop round: the lane goes back to an earlier step on `on_fail` or `on_findings`.
- The lane's name stands at the end of its line, moved apart from its neighbours; a failed or parked lane also ends in a large mark with its state.
- While the wave runs, a vertical now line stands at the current time.
- Once the wave has ended, landed lanes fade so the lanes that did not land stand out.
- Hovering a segment shows its attempt: lane, flow, step, attempt reference, runner, state, findings, start, end, duration, cost and the loop it took.
- Clicking a segment follows its lane and chooses that attempt.

The range buttons set the time window: `Whole wave`, `Last hour`, `Last 15 min`, and `Followed lane` while a lane is followed.
Following a lane from the whole-wave range narrows it to the lane's span; closing the drawer restores the range you had.

Row heights shrink, down to `22` px, so a workflow's steps fit the graph's height; below that, the graph scrolls.

## Timetable

The column left of the graph lists the flows in the order the wave walks them, pooled flows first and the land flow next, and each flow's steps in workflow order.
A flow the wave has not entered shows as one collapsed band.
`Workflow` over the column opens the workflow the wave journaled in the [workflow view](workflow-view.md).

- Letters beside a step's name mark its rules: `when`, `on_fail` and `on_findings`.
- Hovering a step, or focusing a step that has rules, shows its tooltip: the flow, the step's kind and access, its `run` and `lock`, and each rule in words beside its letter.
- A step with lanes on it now has a light yellow background and the count of running lanes, and of waiting lanes in amber.
- A step a lane ran that the wave's workflow no longer lists shows its node type and `not in the wave's workflow`.

## Experiments

When lanes of the wave sit in arms of an experiment, a strip over the departure board shows one row per experiment.
An experiment counts when policy.yaml assigns its arm (`dop run` routes the node on the arm's account) or when a workflow picks it through an `experiment.<name>` output.

- The row's head names the experiment and where its arms come from: `policy` with the route key it applies to, or `picked by the workflow`.
- Hovering the name of a policy experiment shows its hypothesis.
- Each arm is a button with its name, the count of its lanes in this wave, and the lanes landed, failed, parked and on the way, the median time of its landed lanes, and its measured cost with the estimate under `≈`.
- For a policy experiment, the count reads `<lanes>/<min_samples_per_arm>`, the samples per arm `dop compare` waits for across runs.
- Hovering an arm of a policy experiment shows what it sets: its account, `model` and `flow`.
- Pressing an arm dims every other unit lane in the graph and on the board, and hides their lane tags; pressing it again clears the filter.
- `dop compare <experiment>` stands at the row's end for copying.

An arm whose `flow` replaces the pool's flow shows as that flow's own block in the timetable.
Arms carry no colour of their own: colour marks state only.
The strip hides while a lane is followed; the lane's arms stand in the drawer's facts, and the filter stays.
When the policy does not read, the strip says why and shows the arms the runs name.

## Departure board

One row per lane: the wave first, then the unit lanes in pool order, an earlier run of a unit right after the unit.
When no scheduler runs the wave, as after a crash, nothing in it runs: an unfinished run, its lane and its open attempts show `interrupted`, and their time ends with their last event.
An attempt that was waiting then still says what it waited for.
A run whose tasks no unit and no later run covers, as after a pool ran again with other tasks, is a lane that counts like a unit's, not an earlier run.

- `#`: the lane's place in the wave, counted across its pools.
- `Lane`: the task or unit, with the task id or the earlier run under it.
- `At step`: the step of the lane's last attempt and its flow.
- `Arm`: the lane's arm in each experiment, in the strip's order, the experiments' names in its tooltip; shown only when the wave has an experiment.
- `State`: `landed`, `running`, `waiting`, `queued`, `failed`, `parked`, `interrupted`, `closed`, `not started` or `ended`, with the first meaningful line of an error under it.
- `Last loop`: the last loop round, as `<from> → <to> <round>/<max>`.
- `Time`: from the lane's first start to its end, or to now.
- `Cost`: the measured cost, with the estimate under it under `≈`.
- `Runner`: the last agent runner of the lane.

A column header sorts by its column, a second click reverses it.
Hovering or focusing a row highlights its lane in the graph (peek); clicking it, or `Enter`, follows the lane.

## Drawer

Following a lane turns the board into the lane's drawer.
Its head names the lane, its state, tasks, run, time and cost, and offers `dop tail <run>` and `dop session log <ref>` for copying.

The left side lists the lane's attempts by flow, each with its step, attempt number, time and what it led to: a wait, findings, a loop round, or a non-zero exit code.
The right side shows the chosen attempt: its reference, runner, state, start, end, duration, tokens, cost, account, `Arm` (the policy arm that routed it, then the lane's other arms), access and `HEAD`, the loop it took, the step's rules, and three tabs.

- `Input`: the prompt as the runner received it, or the command of an `exec` step.
- `Output`: the error and how the attempt ended, the exit code, every declared output, findings as a list with severity and location, and the optional outputs left out.
- `Session`: the log as the harness adapter's log reader structures it, tool calls folded; without a reader for the attempt's harness, its last `4000` raw lines and a note naming the harness.

A running or interrupted attempt opens on `Session`, an ended one on `Output`; while the attempt runs, `Follow the log` keeps the session scrolled to its end.

## Keys and the address

- `↑` and `↓` move between board rows and between attempts; `Enter` or `Space` follows the focused row.
- `←`, `→`, `Home` and `End` move between the drawer's tabs.
- `Esc` closes the drawer and puts the focus back on the lane's row.
- The splitter between graph and board drags, or moves with `↑` and `↓` when focused.
- The address keeps the followed lane, the chosen attempt, the tab and the arm filter after `#` (`lane`, `in`, `node`, `attempt`, `task`, `at`, `tab`, `arm=<experiment>:<arm>`), so a link opens the same view.
- `?run=<id>` shows a given wave instead of the one the command named.

## Narrow screens

Under `900` px the top bar's figures wrap, the experiment strip stacks each row and drops its copy command, the board hides `Arm`, `Last loop` and `Runner`, the drawer stacks its attempts above the chosen attempt, and its copy commands hide.
Under `560` px the timetable narrows to `132` px, the board also hides `At step` and `Cost`, and the experiment strip shows one line per experiment with each arm's name and count, its figures in the arm's accessible name.
