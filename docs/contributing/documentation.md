# Writing the docs

This page guides every agent and human whose change touches what `dop-yard` does or how it is documented.
A change is documented when every behaviour it adds or alters is described on its page in the same commit and the strict build passes.

## Steps

1. Identify every page your change affects in [Where a change is documented](#where-a-change-is-documented).
   Done when every added, renamed, or removed option, route, payload field, view element, or premise has its target page open.
2. Update each affected page in present tense following [Style](#style).
   Done when a reader of the page alone predicts the new behaviour, defaults and failure modes included.
3. Check whether an abstract concept on any touched page needs a diagram under [Diagrams](#diagrams).
   Done when every multi-part read path or interaction has an accurate Mermaid diagram beside complete prose.
4. Run all verification commands under [Checks](#checks).
   Done when `pytest`, `ruff`, `mypy`, and `zensical build --strict` all exit `0`.

## Where a change is documented

| The change touches | Document it in |
|---|---|
| a module, the read path, polling, or the boundary to dopflow | `docs/reference/architecture.md` |
| what the page shows or how it responds: the graph, timetable, board, drawer, keys, address, or a breakpoint | `docs/reference/view.md`, and `DESIGN.md` when a token or a visual rule changes |
| which workflow key makes which element of the workflow view | `docs/reference/workflow-drawing.md` |
| a CLI argument, option, default, or printed line | `docs/reference/cli.md`, and `README.md` Quickstart when new users run it |
| a route, a payload field, a header, or a refusal | `docs/reference/http.md` |
| the hosted yard: its page, functions, build or publishing | `docs/reference/hosted.md`, and ADR-0002 before a new field |
| a term the page or the docs use | `CONTEXT.md` |
| a premise in ADR-0001 | a new ADR under `docs/adr/`, added to `nav` in `zensical.toml` and `README.md` |
| anything a user notices | `CHANGELOG.md` as well as its reference page |

A fact the page shows that comes from a new read model field is also documented in dopflow, in the docstring of `dopflow.run_read` and its `CHANGELOG.md`.

What each place holds:

| Place | Holds | On the site |
|---|---|---|
| `docs/reference/` | how `dop-yard` behaves now | yes |
| `docs/adr/` | architecture decisions with their context | yes |
| `docs/contributing/` | contributor setup and documentation workflow | yes |
| `docs/assets/` | screenshots of the view, taken from a simulated wave | yes |
| `README.md` | overview (`<= 60` prose lines) pointing at `docs/reference/` | `intro` and `quickstart` snippets on `docs/index.md` |
| `DESIGN.md` | the visual world, its tokens and rules | no |

## Style

- Write in English, one sentence per line, on every page under `docs/reference/` and on this page.
- `tests/test_docs.py` enforces the one-sentence-per-line rule automatically.
- State facts plainly in present tense: what the page shows, what a route answers, and what the server refuses.
- State target behaviour positively; pair any hard guardrail with the positive action.
- List options as `` `--option`: what it does (default `x`). ``
- Wrap every identifier, option, route, field, key, command, path, and status code in backticks.
- Use the canonical terms from `CONTEXT.md` (`wave`, `unit run`, `attempt`, `lane`, `train graph`, `timetable`, `departure board`, `drawer`, `follow`, `peek`, `range`).
- Name what the page shows by the label the page prints, such as `Last loop` or `Followed lane`.

## Screenshots

- Take a screenshot from a simulated wave, never from a real project's runs: task names, prompts and logs of a real wave stay on its machine.
- Take it at `1440x900` and save it as PNG under `docs/assets/`.

## Diagrams

A diagram explains an abstract concept with three or more interacting parts or state transitions.
Leave flat key lists and single steps as prose or tables.

| The concept is | Draw a |
|---|---|
| modules and the read path | `flowchart TB` |
| a request or poll sequence | `sequenceDiagram` |

- Write diagrams in Mermaid inside a fenced `mermaid` block so GitHub and Zensical both render them.
- Introduce each diagram in one sentence and keep the surrounding prose complete without the diagram.
- Keep each diagram to at most 12 nodes and label nodes with real identifiers and `CONTEXT.md` terms.

## Links and includes

- Link between doc pages with relative `.md` paths such as `[HTTP](http.md#refusals)`.
- Link to repository files outside `docs/` with absolute GitHub URLs (`https://github.com/dop-hq/yard/blob/main/<path>`) so links remain valid both standalone and when mounted under `docs/yard/` in the unified `dop` platform site.
- `docs/index.md` includes `README.md:intro` and `README.md:quickstart` through `--8<--` snippets; keep those two sections free of markdown links.
- `docs/contributing/index.md` includes `CONTRIBUTING.md` verbatim; keep every link in `CONTRIBUTING.md` absolute or an anchor.
- Add every new tracked page under `docs/` to `nav` in `zensical.toml`.

## Checks

```bash
uv run --group docs zensical build --strict   # fails on broken links or anchors
uv run --group docs zensical serve            # preview at http://localhost:8000
uv run pytest tests/test_docs.py -q           # enforces style, nav, README, and snippet rules
```
