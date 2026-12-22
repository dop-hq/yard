# How the workflow view draws a workflow

The workflow view draws only what the workflow file declares, as `dopflow.plugin` reads it (`read_workflow`, `read_journaled_workflow`).
It knows no flow, step, module or output by name: every element below follows from a key of the workflow, the policy or `dop validate`.
This page lists those rules; [Reading the workflow view](workflow-view.md) says how to read the result.

## Where the facts come from

| The view reads | from |
|---|---|
| flows, steps, `when`, edges, pools, subflows, switches (`by`, `cases`, `default`), locks, descriptions | `WorkflowRead` and `StepRead` |
| modules, their type, access, prompts, commands and outputs with their `enum` | `ModuleRead` |
| who writes and who reads each output | `OutputRead` |
| the order a run reaches the flows, and the flows nothing reaches | `flow_order`, `unreached` |
| the task provider, intake, units and board writes | `BoardRead` |
| findings | `dop validate`, as `IssueRead` |
| routing and experiments | the policy the command names |

The view evaluates no condition and parses no workflow text.
Arranging, drawing and filtering these facts is the view's own work: which lane comes first, how wide a box is.

## Lanes

| The workflow declares | Ablauf draws |
|---|---|
| a flow under `flows:` | a lane, in the order a run reaches the flows, then the flows nothing reaches |
| `entry` | the lane head `entry: dop run starts here`, and the end `run done` |
| `scheduler.land` | the lane head `lands each lane`, and a green `landed` end |
| a step `type: pool` with `run: <flow>` | on that flow's head `runs once per task`, and the end `lane done` |
| a step `type: subflow` with `run: <flow>` | on that flow's head `run by <step>`, and the end `back to the caller` |
| a step `type: switch` naming `<flow>` in `cases` or `default` | on that flow's head `switched by <step> when <by> is <values>`, and the end `back to the caller` |
| an edge with `call: <flow>` | on that flow's head `called by <step>`, and the end `back to the caller` |
| a policy experiment arm with `flow:` | on that flow's head `flow of the arm <arm> in the experiment <name>` |
| a flow nothing reaches, or one only an edge calls | the lane starts folded |
| `tasks.units` that forms units of several tasks | a frame round the flow a pool or an arm runs: once per task of the unit, one task after the other |

## Steps

| The workflow declares | Ablauf draws |
|---|---|
| a step | a task box with the step id, and its type and access from the step or its module |
| `type: pool` | three bars in the box, and under it `a lane per task` or `a lane per unit` with `runs <flow> per task` |
| `type: subflow` | a box with a bold border |
| `type: switch` | a split gateway with `by` over it, one labelled way per case flow opening that flow's lane, and a join gateway before the next step |
| `lock` on the step or its module | a padlock |
| a `dop validate` error or warning at the step or its module | a red dot or a ring |

## Rules

| The workflow declares | Ablauf draws |
|---|---|
| `when:` | a diamond on the arrow before the step |
| an `on_fail` or `on_findings` edge with `goto` | a dashed arrow back over the lane with `≤max`, and `resume` and `stagnation` where set |
| an edge with `call` | a bold box under the step for what it calls, then a `failed` end, or `parked` with `park: true` |
| an edge whose last round fails the run | a red `failed` end under the step |
| an `on_findings` edge with `exhausted: pass` and no `fail_severity` | no end: the flow goes on |

Every `when`, `on_fail` and `on_findings` takes a letter, counted through the whole workflow in flow order (`a`, `b`, … `z`, `aa`).
The same letter names the same rule in Ablauf, Fahrplan, Kursbuch and the panel.

## The board

| The workflow declares | Ablauf draws |
|---|---|
| a step that reads a name the task provider fills (`task.*`, `unit.*`, `wave.units`, `wave.landed_tasks`) in its prompt, command, `requires`, `when` or labels | the board as a cylinder over the lane, and a dotted arrow down to the step |
| a `file-tasks` step, or a module that declares `task.park` | a dotted arrow up from the step to the board |
| `tasks.transitions` | at the end of a flow that runs for one task, what the board gets there, such as `board: todo +parked` |

## Switches

A `type: switch` step reads `by`, `cases` and `default` from `StepRead`.
Ablauf groups the values that name the same flow into one way, adding any remaining enum values of `by` to `default`'s way (or `default` when no enum is declared).
It draws a split gateway (a diamond with an `×`) with `by` above it, one way per case flow labelled with its values and a bold box that opens that flow's lane, and a join gateway where the ways meet before the next step.
Choosing the split gateway opens the switch step in the panel, listing `by`, `default`, its ways, its rules and any `dop validate` findings.

## Fahrplan

| The workflow declares | Fahrplan marks |
|---|---|
| an output a step's module declares | a filled dot in the step's row |
| a `{{placeholder}}` for the output in a prompt, command or board text | a ring |
| the output in a `when`, a switch's `by` or an edge condition | a diamond |
| an output nothing reads, unless it is optional, recorded or an `experiment.<name>` output | a dashed ring and an ink head |
| a name the task provider fills, or a write to the board | a column of its own on a tinted ground before the outputs |

## Kursbuch

Each flow is a chapter in run order, with its lane drawn as in Ablauf, its steps in the order of the file, and every rule spelled out beside its letter.
The outputs, the routing from the policy and the findings follow as chapters of their own.
