---
version: 1
slug: "src-dop_yard-static-index-html"
primary_target: "src/dop_yard/static/index.html"
related_targets: []
---

# Live wave view (`dop yard`)

Scope: the live, read-only web view of one wave run and its unit runs. Mode: Operate. The static workflow view (nodes, descriptions, rules) is a separate surface that follows later.

Audience and job: the solo operator checks in on a wave that runs for minutes to hours, sees where every lane stands, why it waits or loops, and hooks into one lane to read each attempt's input, output and session as the adapter reports it. Read-only; every action stays a `dop` command.

Constraints: ADR-0001 P1 (session interior only through the adapter's LogReader), P4 (explicit command, 127.0.0.1, writes nothing); no network, no CDN; measured and estimated cost kept apart; attempt references read `<run>/<task>/<node>#<attempt>`, runner beside.

Unresolved: the static view's shape; whether the view later shows a wave other than the running or latest one.

## Direction contract

THESIS: Time is the axis of a wave. Every lane is one line through the flow's steps over time, so loops, waits and stalls read at a glance with many lanes; it refuses the node graph with status badges that cannot tell twelve lanes apart.

OWN-WORLD: Station timetable and departure board. Deep board blue shell (#14215a) with yellow for the followed lane and destinations, white timetable sheet for the graph, ink #121620, hairline step rules, state colours green/amber/red only where they carry state. Barlow Semi Condensed (self-hosted, DIN-like signage lettering) for all UI, tabular figures; mono only for prompts, commands and logs. Rule conditions as timetable footnote marks beside a step, spelled out in the step's tooltip.

STORY: The operator opens the page, sees the wave's progress and every lane's position, spots the lane that loops or waits, follows it, opens an attempt and reads what went in, what came out and what the session did, then types the `dop` command the page shows if they want to act.

FIRST VIEWPORT: Board-blue top bar: dopflow, workflow, wave id, live/ended state, lanes landed/total, cost, elapsed. Upper half full width: the train graph, y axis the timetable column (steps grouped by flow, footnote marks), x axis time to a now line, one line per lane, attempts as dots. Lower half: the departure board, one sortable row per lane; following a lane turns it into that lane's drawer: attempts left, the open attempt's Input / Output / Session tabs right.

FORM: Train graph on timetable rows with a departure board drawer; position: fusion of round-2 roll (timetable and departure board, candidate 4) and my top-ranked pick (Marey train graph), chosen by the user with the drawer layout; seed:007e0ccd3477de9a (degraded roll, no challengers).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
