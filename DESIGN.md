---
name: dop yard
description: "The read-only views of dopflow, a station timetable world: the live wave as a Marey train graph over a departure board, and a workflow as BPMN lanes, a data timetable and a course book."
colors:
  board: "#14215a"
  board-raised: "#1b2a6c"
  board-high: "#24357f"
  board-line: "#2e4090"
  board-ink: "#eef1fb"
  board-dim: "#b3bde3"
  signal-yellow: "#ffd23f"
  sheet: "#ffffff"
  sheet-alt: "#f4f6fb"
  sheet-band: "#e8ecf6"
  ink: "#121620"
  ink-dim: "#4a5366"
  rule: "#d6dcea"
  hairline-soft: "#eef1f8"
  hot-row: "#fff8db"
  state-ok: "#1d8049"
  state-wait: "#a86a00"
  state-fail: "#c42f27"
  fail-tint: "#fdf1f0"
  state-ok-on-board: "#7fe0a6"
  state-wait-on-board: "#ffc75a"
  state-fail-on-board: "#ff9a8c"
typography:
  headline:
    fontFamily: "Barlow Semi Condensed, Bahnschrift, Arial Narrow, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.2
  title:
    fontFamily: "Barlow Semi Condensed, Bahnschrift, Arial Narrow, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.1
  board-row:
    fontFamily: "Barlow Semi Condensed, Bahnschrift, Arial Narrow, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 500
    lineHeight: 1.35
  body:
    fontFamily: "Barlow Semi Condensed, Bahnschrift, Arial Narrow, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.35
    fontFeature: "tnum"
  label:
    fontFamily: "Barlow Semi Condensed, Bahnschrift, Arial Narrow, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.3
  lane-tag:
    fontFamily: "Barlow Semi Condensed, Bahnschrift, Arial Narrow, system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 500
  mono:
    fontFamily: "ui-monospace, Cascadia Mono, JetBrains Mono, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  chip: "3px"
  control: "6px"
  control-tight: "4px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "20px"
components:
  segmented-button:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink-dim}"
    rounded: "{rounded.control}"
    padding: "5px 12px"
  segmented-button-pressed:
    backgroundColor: "{colors.board}"
    textColor: "{colors.signal-yellow}"
  board-row:
    backgroundColor: "{colors.board}"
    textColor: "{colors.board-ink}"
    typography: "{typography.board-row}"
    padding: "8px 12px"
  board-row-hover:
    backgroundColor: "{colors.board-raised}"
  occupancy-chip:
    backgroundColor: "{colors.board}"
    textColor: "{colors.signal-yellow}"
    rounded: "{rounded.chip}"
    padding: "1px 6px"
  command-chip:
    backgroundColor: "{colors.board-raised}"
    textColor: "{colors.board-ink}"
    typography: "{typography.mono}"
    rounded: "{rounded.control}"
    padding: "4px 6px 4px 10px"
  attempt-current:
    backgroundColor: "{colors.board}"
    textColor: "{colors.board-ink}"
    padding: "6px 14px"
  tooltip:
    backgroundColor: "{colors.board}"
    textColor: "{colors.board-ink}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  view-tab:
    backgroundColor: "{colors.sheet-alt}"
    textColor: "{colors.ink-dim}"
    typography: "{typography.board-row}"
    rounded: "{rounded.control-tight}"
    padding: "9px 18px 8px"
  view-tab-selected:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.board}"
  bpmn-task:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "58px"
  bpmn-task-selected:
    backgroundColor: "{colors.hot-row}"
  error-tag:
    backgroundColor: "{colors.fail-tint}"
    textColor: "{colors.state-fail}"
    rounded: "{rounded.chip}"
    padding: "0 6px"
  warning-tag:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink-dim}"
    rounded: "{rounded.chip}"
    padding: "0 6px"
  contents-rail-entry:
    backgroundColor: "{colors.board}"
    textColor: "{colors.board-ink}"
    padding: "6px 22px"
  contents-rail-entry-current:
    backgroundColor: "{colors.board-raised}"
    textColor: "{colors.signal-yellow}"
---

# Design System: dop yard

## Overview

**Creative North Star: "The Station Timetable"**

A wave is read the way a dispatcher reads a railway: a white timetable sheet carries a Marey train graph (steps down the side, time across, one line per lane), and a deep board-blue departure board below lists every lane as a sortable row. Following a lane turns the board into that lane's drawer. The page is dense, quiet and legible at a glance; colour appears only where it carries state.

A workflow is read in the same world before it runs: under the same board-blue bar, a tab row on the sheet switches between three views of one step selection, and the selected step's detail stands in a panel on the right. Ablauf draws each flow as a BPMN lane, Fahrplan sets steps down and outputs across like a timetable of what flows between steps, and Kursbuch reads the workflow as a course book, one chapter per flow, with a board-blue contents rail.

Lettering is DIN-like signage throughout, with tabular figures so times and costs line up in columns. Monospace is reserved for what the operator could paste or read verbatim: prompts, commands, attempt references and logs.

**Key Characteristics:**
- Two materials: a white timetable sheet for the graph, a board-blue shell for the top bar, the departure board and the drawer head.
- Yellow is the signal: the followed lane, destinations, pressed controls, focus and selection.
- State colours (green, amber, red) appear only on lines, end marks, state words, attempt dots and error findings.
- In the workflow view the board is the bar and the Kursbuch rail; BPMN lanes, the Fahrplan grid and the chapters sit on the white sheet.
- Flat; depth comes from the two materials and hairline rules, not shadows.

## Colors

Board blue and white paper, with one signal yellow and three state colours that each have a sheet and an on-board variant.

### Primary
- **Departure Board Blue** (`board`): the top bar, the departure board, the drawer head, pressed segmented buttons, the running line, the now line, footnote marks and the followed lane on the sheet. In the workflow view it also draws every BPMN stroke (task boxes, flow and loop arrows, conditions, neutral ends), the Fahrplan's marks, the selected tab's text, the Kursbuch rail and its chapter title. `board-raised`, `board-high` and `board-line` are its hover, control and divider steps; `board-ink` and `board-dim` are its text.

### Secondary
- **Signal Yellow** (`signal-yellow`): the followed lane's halo, the "at step" destination on the board, pressed and sorted controls, the drawer's lane name, the live dot, focus outlines and text selection. In the workflow view: the workflow name in the bar and the current Kursbuch chapter in the rail.

### Neutral
- **Timetable Sheet** (`sheet`, `sheet-alt`, `sheet-band`): the graph's ground, alternating step rows, flow bands and the drawer body.
- **Ink** (`ink`, `ink-dim`): text and finished attempt lines; `ink-dim` for meta, axis labels and lane tags.
- **Hairline Rule** (`rule`): every divider on the sheet.
- **Soft Hairline** (`hairline-soft`): the lighter rule between rows inside a table or list: Fahrplan rows, Kursbuch step tables, the panel's output and route lists, the frame round a chapter's lane.
- **Occupied Row** (`hot-row`): a step row and its graph band while a lane sits on it; in the workflow view, the selected step (its BPMN box, Fahrplan row, Kursbuch row), the selected output's Fahrplan column and the selected flow's lane name.
- **Error Tint** (`fail-tint`): the ground of an error and nothing else: an error tag, an error finding, a Kursbuch row whose step has an error, an error notice.

### Named Rules
**The State-Only Colour Rule.** Green means landed or completed, red means failed or an error, amber means waiting or parked, and nothing else. Amber never marks a loop, a warning or a severity. On the blue board use the `-on-board` variant of the same state. The workflow view has no running lanes, so there red marks errors only (a `dop validate` error, a routing or policy error, a missing prompt file) and the failed end, amber the parked end only, and green the landed end only; an end that is neither (lane done, run done) is a board-blue ring.

**The Quiet Warning Rule.** A `dop validate` warning and an output nobody reads are set in ink and board blue, never in a state colour: an outlined tag (sheet ground, `ink-dim` text, `rule` hairline), a hollow board-blue ring dot on the step, a dashed board-blue ring round the Fahrplan write mark, the word "Warning" in board blue in a finding. Only errors take red and the `fail-tint` ground.

**The Loop Is Blue Rule.** A loop round is drawn in board blue with an arrowhead, never in a state colour: a loop is movement, not a state.

## Typography

**Display Font:** Barlow Semi Condensed 400/500/600, self-hosted woff2 (with Bahnschrift, Arial Narrow)
**Label/Mono Font:** the system monospace stack, for prompts, commands, attempt references and logs only

**Character:** Station signage: condensed, upright, figures in tabular columns. No uppercase tracking labels; hierarchy comes from weight and size.

### Hierarchy
- **Headline** (600, 22px): the open attempt's step name in the drawer; empty-state heading. The workflow view sets its headings larger and in one step each: the Kursbuch title 30px in board blue, the panel heading 26px (20px in mono for an output key), a Kursbuch chapter 24px.
- **Title** (600, 17–20px): brand, workflow name and the top bar's figures.
- **Board row** (500–600, 16px): lane name, at-step and state on the departure board.
- **Body** (400–500, 15px, 1.35): step names, timetable, drawer facts. Log prose caps at 110–120ch.
- **Label** (500, 12–13px): column heads, axis ticks, meta lines, sub-lines under a board value; the workflow panel's section heads (600, 13px, `ink-dim`, a rule above).
- **Lane tag** (500, 11.5px; 600 when followed, failed or parked): lane ids on the graph.

### Named Rules
**The Mono Is Verbatim Rule.** Monospace appears only on text the operator copies or reads as-is: prompts, `dop` commands, `<run>/<task>/<node>#<attempt>` references, logs. Everything else is Barlow.

**The Footnote Mark Rule.** A step rule (loop limit, gate, condition) is a lowercase footnote letter in board blue (600) beside the step name. Rules are never badges or icons. The live view letters each step's rules from a and spells them out in the step's tooltip, which hovering the step or focusing it opens; no list of rules takes height under the timetable. The workflow view letters the rules once for the whole workflow (a, b, … z, aa), so one letter names one rule on the Ablauf, in the Fahrplan's step column, in the Kursbuch and in the panel; there the panel's Rules list and each Kursbuch chapter's footnotes spell every rule out beside its letter. A BPMN mark (the `when` diamond, the pool bars, the padlock) shows that a step has a condition, a pool or a lock; the rule itself is still read from its letter.

**The Arm Rule.** An experiment's arms never get a hue of their own: colour marks state only. An arm is a button in the experiment strip over the board, board-raised at rest and signal yellow when pressed; pressing it dims the other arms' lanes the way peek does. An arm's own flow shows as its own block in the timetable.

## Layout

Three grid rows fill the viewport without page scroll: the 52px top bar, an optional notice, and the yard. The yard splits into the graph (56% by default, resizable between 22% and 80% by a keyboard-focusable splitter) and the board or drawer below. The graph is a two-column grid: the timetable column (272px; 180px under 900px; 132px under 560px) and the plot.

Step rows fit the pane: each step row takes between 22px and 36px so the whole flow shows without scrolling where it can; under 32px a row drops its meta line. Spacing steps are 4, 8, 12 and 20px; the sheet and the board share a 20px left inset.

Under 900px the top bar wraps its figures to a second line, the legend and hint hide, low-priority board columns hide, and the drawer stacks attempts above the detail.

The workflow view fills the viewport the same way: the 52px bar, a 46px tab row on `sheet-alt` with the workflow's description right-aligned beside the tabs (13px, `ink-dim`, one line, ellipsised), optional notices, and the desk. The desk is two columns, the views and a 420px panel, split by a hairline; each scrolls on its own. `Hide` at the panel's top left folds it into a 44px `sheet-alt` strip whose vertical label, board blue at 600, reads `Detail · <choice>` and opens the panel again; under 900px the panel never folds. Ablauf lanes are as wide as their steps and scroll sideways under sticky lane heads and legend; a task box is 58px high and 118–140px wide, sized so the longest flow fits where it can. The Fahrplan's step column (300–360px) and header row are sticky; each mark cell is 30px wide in 32px rows. The Kursbuch is a 230px board rail beside the sheet (28px 40px inset), chapters up to 1100px, prose held to 72ch and footnotes set in two columns of at least 340px.

Under 900px the workflow page scrolls as a whole: the tab description hides, the panel stacks below the views behind a 2px board-blue rule and gains a Back button, the Kursbuch rail becomes one horizontal row of flows, and the Fahrplan step column narrows to 210px.

## Elevation & Depth

Flat. Depth is the change of material (board blue against white sheet) and 1px hairlines. The one shadow is the tooltip's soft board-tinted drop; the live dot and running head pulse, and all motion stops under reduced motion. The workflow view casts no depth shadow; `box-shadow` there serves only as a 1px inset outline, the rail's current-entry edge and the focus ring. Hover and tab changes ease over 160ms (`cubic-bezier(0.16, 1, 0.3, 1)`), a lane's fold chevron turns over 200ms.

## Shapes

Square by default. In the live view, controls, command chips, tooltips, findings and log entries take a 6px corner; occupancy chips and skeleton bars 3px; attempt dots and the live dot are circles. On the graph, attempts are straight horizontal strokes (3–3.5px), the moves between steps are thin diagonals, and a lane's end is a square mark: 7px when landed, 10px when failed or parked.

The workflow view takes a tighter 4px corner (`control-tight`) on its tabs (top corners only), the panel's Hide, Back and Overview buttons, command fields and finding boxes; the prompt fold keeps 6px, tags and fact chips 3px. Its BPMN shapes follow the notation: a start is a thin ring, a task a 6px-cornered box, a condition a small diamond on the arrow before its step, a call a bold-stroked box, an end a thick ring, and Fahrplan marks are 11px dots, rings and diamonds.

## Components

### Train graph
- **Lines:** finished attempts in ink at reduced opacity, the running attempt in board blue with a pulsing head, waiting in dashed amber, failed in red.
- **Lane tags:** a lane's task id sits at the end of its line like a train number, haloed in sheet white. Failed and parked lanes add the state word in its state colour. In a crowded spot the followed lane wins, then stopped lanes; the rest drop their tag.
- **Landed lanes recede:** after the wave ends, landed lanes fade (lines to 0.3, end marks to 0.6) so what still needs the operator stands out.
- **Follow and peek:** the followed lane gets a yellow halo and a board-blue line while others drop to 0.16. Hovering or focusing a board row highlights its lane the same way without following it.

### Departure board
- Board-blue table with sticky column heads; the sorted head turns yellow. Rows lighten to `board-raised` on hover and show an inset yellow ring on focus; arrow keys move between rows.
- **Cost:** the measured cost stands alone; the ≈ estimate from tokens sits dimmed on its own line below it, never added in.

### Drawer
- Head on the board: back button, the lane name in yellow, the copyable `dop` command chips in mono.
- Body on the sheet: an attempt list on the left (the current attempt filled board blue), the open attempt's Input / Output / Session tabs on the right with a 3px board-blue underline on the selected tab.

### Segmented control
- Joined buttons with a 1px rule border and 6px outer corner; the pressed button is board blue with yellow text.

### View tabs
- Ablauf · Fahrplan · Kursbuch as folder tabs on the `sheet-alt` row: `ink-dim` at rest, board text on `sheet-band` on hover; the selected tab is white sheet with a rule border, board text at 600, and opens into the sheet below. Arrow keys move between tabs. The workflow's description sits to their right.

### Ablauf (BPMN lanes)
- One lane per flow, its head a fold button (chevron, flow name at 600 in board blue) followed by its step count and roles in `ink-dim` and any finding tags; unreached and called flows start folded.
- A lane runs start ring → task boxes → end, joined by board-blue arrows. A task box is white with a 1.5px board stroke, the step id at 600 14px and its kind line at 11.5px `ink-dim`; a call step strokes 3px, an unreached step is dashed. Inside the box: three bars bottom-left for a pool, a padlock top-left for a lock, and top-right a red dot for an error or a hollow board ring for a warning.
- A `when` is a diamond on the arrow before its step with its rule letter above it. A loop back (`on_fail`, `on_findings`) is a dashed board-blue arrow over the lane with its letter and `≤max` (and resume, stagnation). What hangs below a step joins it by a dashed `ink-dim` trunk: the flow a pool runs per unit, a called flow as a bold box that opens that lane, and the ends it can reach as landed, parked or failed rings with their letters. A flow's own end is a board-blue ring labelled lane done or run done.
- A fork is a split gateway after the step that writes its output, a 26px white diamond with a 1.5px board stroke and an `×`, the output above it in 11.5px mono `ink-dim` and on each way its values at 500 in board blue; each set of steps takes a row of its own, a lower row with its own dotted board bus above its loops, and the ways meet at a join gateway of the same shape.
- Hover lightens a box to `sheet-alt`; the selected step fills `hot-row`. A legend under the lanes names every mark.

### Fahrplan (outputs between steps)
- A grid of steps down and outputs across: flow bands in `sheet-band` with the flow name in board blue, step rows with the id at 600 and its kind dimmed, output keys set vertically in mono at the head. The key sits in the header cell above the step column: a filled board dot writes, a ring reads in a prompt, command or board text, a diamond reads in a condition, a dashed ring round the dot means nobody reads it. An unread output's head turns ink at 600.
- Selecting a step fills its row in `hot-row`, selecting an output its column.

### Kursbuch (course book)
- A sticky board-blue contents rail: flows in run order, then reference entries, each with its step count and error count in `state-fail-on-board`; the current chapter is `board-raised` with yellow text and a 3px yellow inset at its leading edge.
- The sheet opens with the workflow name in board blue, its description and the run line of flows in order. Each chapter is the flow name at 24px with its roles, its description, its BPMN lane framed by soft hairlines, then a step table (number, step, what it does with its findings, kind, access and lock, writes in mono) under a 2px board-blue head rule, then the chapter's rules as footnotes under a rule: letter in board blue, step id, rule in words.

### Workflow panel
- The selection's detail: under the Back and Overview button row, an h2 (the step, flow, output or workflow name) then one meta line in `ink-dim` that places it ("flow · step 3 of 6", "an output"), never a label above the heading. Then fact chips (3px, rule border; the first board-bordered), the description, and sections under 13px section heads: rules spelled out beside their letters, ends, findings, reads and writes, routing, commands and the prompt in a fold.
- Findings are boxes: an error on `fail-tint` with "Error" in red, a warning on `sheet-alt` with a rule border and "Warning" in board blue.

### Hosted yard
- The hosted page (`hosted/web/`) stands in the same world and takes its tokens and fonts from `static/app.css`: board blue for the bar, the summary, the lanes and the replay bar, white sheet for the graph.
- Phone first: under 900px the summary and the lanes stand above the graph, stopped lanes first, so the answer shows without scrolling; from 900px on the graph takes the left side and a 440px board the right.
- The source line under the bar is `board-high` with the kind of recording in yellow. It never hides.
- The replay bar stays at the bottom within reach of the thumb: one yellow button, a slider and the wave's time; every control is at least 44px high.
- A lane's row unfolds its attempts in place. An open attempt has a board-blue head and a sheet body with the tabs Input, Output and Session: over the whole page on a phone, the lower 58% beside the lanes on a desktop.
- The page has no tooltip and no hover-only content.

## Do's and Don'ts

### Do:
- **Do** keep a poll from taking focus, open log entries or a text selection away: rebuilds restore the focused control and open `<details>`, and pause while the operator selects text.
- **Do** show measured and estimated cost apart: the estimate is dimmed, prefixed ≈, and on its own line on the board.
- **Do** end a failed or parked lane with the larger mark and a labelled tag.
- **Do** use yellow for focus everywhere (2px outline plus a board-blue ring).
- **Do** use one rule letter for one rule across all of the workflow view's views and spell it out beside its letter in the panel and the Kursbuch.
- **Do** put the panel's heading first and place it with a meta line under it.

### Don't:
- **Don't** use amber for anything but waiting or parked.
- **Don't** set a warning or an unread output in a state colour; it is ink and board blue.
- **Don't** draw a loop in a state colour; it is board blue with an arrowhead.
- **Don't** set UI text in monospace, or verbatim text in Barlow.
- **Don't** add shadows, gradients or cards to the sheet; separate with hairlines and the board/sheet change.
