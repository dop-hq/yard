# Reading the workflow view

The workflow view shows one dopflow workflow for review, before you run it or after you change it.
It answers what each flow and step does, what runs where, which rules apply and where a task can end, what flows between the steps, what an agent step is told, and what `dop validate` says.

![The workflow view of a sample workflow in the Ablauf view, the step review chosen](../assets/workflow.png)

## Opening it

- `dop yard --workflow <path>` serves the view of that workflow file at `/workflow` and prints that address.
- In the live view, the `Workflow` link over the timetable opens the workflow the wave journaled, at `/workflow?run=<id>`.

A journaled workflow is the copy the run took when it started, and its prompts are read from the directory of the file it was copied from.
When that file has changed since, a notice says so: the flows, steps and rules are the run's, the prompts are the file's as it is now.

The routing comes from the policy the command reads (`--policy`), without a quota probe.

## Top bar

- The workflow's name, and its file, or the run that journaled it with a link back to the live view of that run.
- `Flows`, `Steps`, `Errors` and `Warnings`: the counts, the findings as `dop validate` reports them.
- `Board`: the task provider the workflow reads its tasks from.
- `Routing`: `policy` when a policy was read, else `none`.

A notice under the tabs says when `dop validate` refuses the workflow, when the policy does not read, and when a journaled workflow's file has changed.

Red marks an error and the failed end, amber the parked end, green the landed end; a warning and an output nobody reads show in ink and board blue.

## Three views on one selection

The tabs switch between three views of the same workflow, and the workflow's description stands beside them.
A step, a flow or an output chosen in one view stays chosen in the others, and the panel on the right shows it.

### Ablauf

Each flow is one lane, drawn in BPMN notation: a start event, the steps as tasks in order, and an end event.

- A diamond on the arrow into a step marks its `when`: the step runs only when the condition holds.
- A dashed arrow over the lane goes back to an earlier step on `on_fail` or `on_findings`, with its `max`, `resume` and `stagnation`.
- A bold box under a step is a flow or module that its edge calls, with the end event its failure leads to.
- End events under a step show where its edges end the run: red `failed`, amber `parked`.
- A pool step carries three bars, and under it `a lane per task` or, when several tasks form a unit, `a lane per unit` and `runs <flow> per task`; a subflow step has a bold border.
- When several tasks form a unit, a frame with three horizontal bars encloses the flow a pool or an arm runs: it runs once per task of the unit, one task after the other in dependency order, and it ends with `task done` and where the next task or the landing follows.
- The land flow ends in a green `landed`; a flow a pool runs for single tasks ends with `lane done`, a called flow with `back to the caller`.
- A `switch` step draws a split gateway (a diamond with an `×`) with its `by` output above it, one way per case flow labelled with the values that lead there, each way a bold box that opens that flow's lane, and a join gateway where the ways meet at the next step.
  Choosing the split gateway shows the switch step and its ways in the panel; choosing a case flow's box opens its lane.
- A padlock marks a step that takes a lock, a red dot a step with an error, a ring a step with a warning.
- A cylinder over the lane is the task board, named with the workflow's task provider.
  A dotted arrow runs from it down to each step that reads what the provider fills, such as `{{task.title}}`, `{{unit.id}}` or a pool's `wave.units`, and up to it from each step that writes to it: a `file-tasks` step, or a step that can park its task.
- In a flow that runs for one task, an end event says what the board gets there, such as `board: todo +parked`, from `tasks.transitions`; an end with no transition configured writes nothing and says nothing.

[How the workflow view draws a workflow](workflow-drawing.md) lists which key of the workflow makes each of these elements.
Letters beside the diamonds and arrows name the rules; the same letter stands for the same rule in every view, and the panel spells it out.
A lane's head names the flow, its step count and what it is to the other flows: the entry, the flow a pool runs once per task with how a unit's tasks share a lane, the land flow, a called flow, the flow of an experiment arm, or a flow nothing reaches.
A flow nothing reaches and a flow only an edge calls start folded; the chevron folds and unfolds any lane, and choosing a step unfolds its flow.

### Fahrplan

The steps run down the left side, flow by flow.
Across run first, on a tinted ground, the names the task provider fills that a step reads, and `→ board` for the steps that write to the board; then the workflow's outputs, in the order they are first written.

- A filled dot: the step writes the output.
- A ring: the step reads it in a prompt, a command or a board text.
- A diamond: the step reads it in a condition (`when`, a switch's `by`, a pool's `items`, an edge's `when`).
- A dashed ring around a dot: nobody reads the output, which `dop validate` warns about.

The key stands over the step column.

A module's prompt counts for every step that uses the module.
Clicking an output's name shows who writes it and every place that reads it.

### Kursbuch

The workflow as a book: its description and the flows it runs, then one chapter per flow, then the board, the outputs, the routing and the findings.

- A chapter opens with the flow's description and its lane, then a table of its steps with what each does, its type and module, its access and the outputs it writes.
- A step's findings stand in its row.
- Under the table, each rule of the flow is spelled out beside its letter, and each pool says how it runs its tasks.

The board chapter says which task provider the tasks come from, which tasks a wave admits, how tasks form units, when a task waits for another's paths, and what the workflow writes to the board on each run event: the status, the labels added and removed, and the comment template.

The contents rail on the left stays in place, marks the chapter you read, jumps to each chapter and counts its steps, errors and warnings.

## Panel

Without a choice, the panel shows the workflow: its description, entry and land flow, the findings that belong to no step, the flows in run order with their descriptions, the board with what the workflow writes to it on each run event, the experiments, and `dop validate` and `dop plan` for the workflow file to copy.

For a step, the panel shows:

- its flow, place, type, module, access, lock, session and `requires`;
- its description, or its module's when the step has none, saying so;
- what `dop validate` says about it;
- its rules in words, and that a failure fails the run where no `on_fail` catches it;
- what it reads from the board, by name and where, and the outputs it reads, with the step that writes each and where it reads it;
- what it writes to the board, if anything;
- the outputs it writes, with who reads each, or that nobody does;
- for an agent step, its prompt and resume prompt folded, with the file, its length and the names it reads, and its placeholders marked when opened;
- for an `exec` step, its command;
- for a `switch` step, its `by` output, optional `default`, and each case flow with the values that lead there;
- for a pool step, how it runs its tasks: where its units come from, how tasks form a unit, how many lanes run at once and in which order, that its flow runs once per task of a unit one after the other, when a unit or task lands, and what a failing or parking task stops;
- for an agent step, its routing per tier: the route, the accounts in order with harness, model and effort, `opt-in` and `not automatic` marked, and the experiments that apply with their arms.

For a flow, the panel shows its description, what it is to the other flows, its findings and its steps.
For an output, it shows who writes it and every place that reads it, or why it needs no reader.

`Hide` at the panel's top left folds the panel into a strip at the right edge, so the views take the width.
The strip reads `Detail` with the choice, such as `Detail · wave/wave-walk`, and pressing it opens the panel again.
The browser keeps the panel folded or open for the next visit; choosing a step keeps it as it is.

## Keys and the address

- A task in the Ablauf view takes the focus, and `Enter` or `Space` chooses it.
- `←` and `→` move between the tabs.
- `Esc` clears the choice and shows the workflow in the panel.
- The address keeps the view and the choice after `#` (`view`, `step=<flow>/<step>`, `flow`, `output`), so a link opens the same view.

## Narrow screens

Under `900` px the panel moves under the view and does not fold, the Ablauf and Fahrplan views scroll sideways, the contents rail turns into a row of chapters, and the Kursbuch tables hide `Access` and `Writes`.
Choosing a step, a flow or an output scrolls to the panel, and `Back to the <view>` returns to the choice.
