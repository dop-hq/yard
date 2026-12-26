# dop-yard

`dop-yard` draws a `dop flow` wave as a train graph over a departure board and opens each attempt's input, output and session, read-only.
Its workflow view shows a workflow for review.
It uses dopflow's terms for what a run is, and its own terms for how the page shows it.

## Language

### From dopflow

**Wave**:
One `dop run` of the scheduler: a wave run whose journal holds its own steps (pick, pool, land) and that starts a unit run per unit of work.

**Unit run**:
The run of one unit (a task, or a group of tasks) inside a wave, with its own journal and its own walk through the pool's flow.

**Attempt**:
One execution of one step for one task in one run, named by its attempt reference `<run>/<task>/<step>#<attempt>`.
A start that continues an interrupted attempt folds into it.

**Loop round**:
An `on_fail` or `on_findings` edge taken after an attempt, sending the lane back to an earlier step or calling a flow, counted against the edge's `max`.

**Experiment / arm**:
A deterministic A/B comparison and one of its variants: policy.yaml assigns a task its arm by the hash of the task id and routes the task's nodes on the arm's account, model and flow, or a workflow picks the arm itself through an `experiment.<name>` output.
`dop compare` sets the arms side by side across runs.

**Measured cost / estimated cost**:
The cost the runner reports, and dopflow's estimate from the reported tokens and the policy's price; the page shows them apart, the estimate under `≈`.

### On the page

**Lane**:
One line of the train graph and one row of the departure board: the wave itself, or one unit run.
A unit that a later wave run picks up again shows its earlier run as a lane of its own.

**Train graph**:
The plot of every lane over time against the steps: a lane's attempt is a segment on its step's row, the link between two attempts is the lane's move to the next step.

**Timetable**:
The column left of the train graph: the flows and their steps in the order the wave walks them, each step with its rule letters, its kind and access, and the count of lanes running or waiting on it.

**Lane tag**:
The lane's name at the end of its line, set apart from its neighbours; a failed or parked lane also gets a large end mark.

**Now line**:
The vertical line at the current time while the wave runs.

**Departure board**:
The table under the train graph with one row per lane.

**Follow**:
Choosing a lane (a board row, or a segment of the graph) so the board turns into the lane's drawer, the graph highlights the lane, and a whole-wave range narrows to the followed lane.

**Peek**:
Hovering or focusing a board row: the graph highlights that lane without following it.

**Drawer**:
The followed lane's view: its attempts as a list, and the input, output and session tabs of the chosen attempt.

**Session log**:
The log of an agent attempt as the harness adapter's log reader structures it, or the raw lines of the log when no reader for its harness is installed.

**Experiment strip**:
The rows over the departure board, one per experiment the wave's lanes sit in, with one button per arm.

**Arm filter**:
The pressed arm of the experiment strip: the graph and the board dim every unit lane of the other arms.

**Range**:
The time window the graph shows: the whole wave, the last hour, the last 15 minutes, or the followed lane's span.

### In the hosted yard

**Hosted yard**:
The public web page and its Convex functions in `hosted/`, beside the local view and with premises of its own (ADR-0002).

**Account**:
A WorkOS user on a hosted yard, who sends waves with `dop-yard push` or `dop-yard follow` and is the only one who sees them there (ADR-0003); a wave without an account is public.

**Operator's account**:
The account that `YARD_OPERATOR` names; it has the larger quota.

**Recording**:
The metadata of one wave that may leave the machine, as `dop-yard --export` prints it for an ended one; its source is `recorded` for a wave that ran and `simulated` for demo data written by a script.

**Following a wave**:
`dop-yard follow` sending a running wave to an account as it changes (ADR-0005); choosing a lane on the page is **Follow**.

**Change**:
The part of a recording that the yard does not hold yet: new and changed lanes and attempts, and the content of attempts that ended.

**Running wave**:
A wave without an end, which the hosted page shows at the **present**, the latest moment it can stand at.

**Sign of life**:
What `follow` sends for a running wave when nothing of it went for about a minute: that `follow` runs and saw the wave's scheduler alive (ADR-0007).

**Quiet**:
A running wave of which neither a change nor a sign of life arrived for `5` minutes; the hosted page says since when and stops counting.

**Replay**:
A recording played on the hosted page with a compressed clock, so a wave of an hour or more passes in about two minutes.

**Moment**:
The point of the wave's own time a replay stands at.

**Wave summary**:
The hosted page's result line: lanes landed and parked, the wave's duration and its cost.

### In the workflow view

**Workflow view**:
The page at `/workflow` that shows one workflow, from a file or from the copy a run journaled, for review before a run or after a change.

**Ablauf**:
The workflow view's BPMN view: one lane per flow, its steps as tasks, `when` as a diamond, loops as dashed arrows, called flows as bold boxes, and the ends a run can reach.

**Fork**:
Where an Ablauf lane splits into rows after a step that writes an output with an `enum`: one row per set of values the later steps run for, between a split and a join gateway.
The rows of a fork can be an experiment's arms, as with `experiment.plan`, or the values of any other enum output.

**Fahrplan**:
The workflow view's grid of steps down and outputs across, marking which step writes and which reads each output, and the outputs nobody reads.

**Kursbuch**:
The workflow view's book: one chapter per flow with its lane, its step table and its rules spelled out, then the outputs, the routing and the findings.

**Rule letter**:
The letter that names one rule (`when`, `on_fail`, `on_findings`) of one step; in the workflow view it is the same in every view and spelled out in the panel and the Kursbuch.

**Panel**:
The workflow view's right column: the chosen step, flow or output, else the workflow; it folds into a strip at the right edge.
