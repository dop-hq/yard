---
version: 1
slug: "src-dop-yard-static-workflow-html"
primary_target: "src/dop_yard/static/workflow.html"
related_targets: []
---

# Workflow view (`dop yard --workflow`)

Scope: the read-only page on which a human reviews one dopflow workflow, from a workflow file or from the copy a wave journaled, before running it or after changing it. Mode: Read: the reviewer's success is understanding what the workflow does, and every question they bring is answered by reading, flow by flow.

Audience and job: the solo operator, or a reviewer who knows no YAML, answers six questions: what each flow and step does, what runs where (type, module, access, lock, pool/subflow/land, flow order), which rules apply and where a task can end, what flows between steps (outputs, their readers, outputs nobody reads), what an agent step is told (its prompt template), and what `dop validate` says, at the step it concerns.

Constraints: dop-yard ADR-0001 Y1 (every fact through `dopflow.plugin`: read_workflow, read_journaled_workflow), Y2 read-only, Y3 loopback, no network, runs named by id, a workflow only by the command's own --workflow; vanilla JS without a build step, every dynamic text through esc(). Routing from the policy, deterministic, no quota probe. A journaled workflow says visibly when its prompts no longer match the copy. No print or export.

Unresolved: none at build start; the Kursbuch view spells rules out under its tables, an amendment of DESIGN.md's Footnote Mark Rule the user approved with the hand.

## Direction contract

THESIS: One workflow, three views on the same step selection: Ablauf (BPMN lanes) for order, loops and ends; Fahrplan (steps down, outputs across) for what flows between steps; Kursbuch (one chapter per flow) for reading it as a document. It refuses the single flat graph that hides data flow and the YAML dump that hides structure.

OWN-WORLD: The yard's station timetable world, unchanged: board blue shell #14215a, yellow #ffd23f for the workflow name, the focus ring and the Kursbuch rail's current chapter, pale #fff8db for the selected step, row and column; the active tab is white sheet with board-blue text, white sheet, ink #121620, hairline rules; green/amber/red only on landed/parked/failed ends and on findings. Barlow Semi Condensed for all UI with tabular figures; mono only for prompts, commands, paths and output keys. Rules as workflow-wide footnote letters, the same letter in every view.

STORY: The reviewer opens the page, reads the workflow's description and flow order, sees the flows as BPMN lanes with their loops and ends, picks a step, reads in the side panel what it does, what it reads and writes, its rules spelled out, its routing and its prompt folded, switches to Fahrplan to see who reads an output and which outputs nobody reads, or to Kursbuch to read a flow as a chapter, and finds each `dop validate` finding at the step it concerns.

FIRST VIEWPORT: Board-blue bar: brand, workflow name, its source (path or run id), flows and steps, errors and warnings. A tab row Ablauf · Fahrplan · Kursbuch with the workflow's description. Ablauf: one lane per reached flow, start, tasks, conditional markers, dashed return arrows with footnote letters, call activities, landed/parked/failed end events; unreached and called flows folded below. Right: the selected step's detail panel.

FORM: Three linked views, Ablauf leading; position: round-2 roll (candidate 6, BPMN leads) with Fahrplan (round-1 lead, the data timetable) and Kursbuch kept as tabs, as the user steered; seed:1a6955cd4ef9b777 (degraded roll, no challengers).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
