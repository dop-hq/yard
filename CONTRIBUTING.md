# Contributing to dop-yard

Thank you for contributing to `dop-yard`.
Read [AGENTS.md](https://github.com/dop-hq/yard/blob/main/AGENTS.md) and the architectural premises in [ADR-0001](https://github.com/dop-hq/yard/blob/main/docs/adr/0001-architecture.md) (Y1–Y5 and the placement test) before making changes.

## Setup

`dop-yard` requires Python 3.12+ and [`uv`](https://docs.astral.sh/uv/). The test suite runs the pages' JavaScript, so it also needs [Node](https://nodejs.org) 22 or later as `node` on the `PATH`. `uv sync` takes [dopflow](https://github.com/dop-hq/flow) and its harness adapters from their Git repository; the [README](https://github.com/dop-hq/yard/blob/main/README.md#installation) shows how to work against a local checkout.

```bash
uv sync --group docs
```

Verify your environment:

```bash
uv run dop-yard --version
uv run dop-yard --runs-dir <a runs directory> --open
```

## Checks

Work test-first: add a failing test for the missing behaviour, then implement the change that makes it pass.

A test builds its own wave journal under `tmp_path` and never reads the host's runs, policy or logs.

Run the test suite, linter, formatter check, type checker, and strict docs build before opening a pull request:

```bash
uv run pytest -q && uv run ruff check src tests && uv run ruff format --check src tests && uv run mypy && uv run --group docs zensical build --strict
```

The type checker is `mypy` in strict mode over `src/` and `tests/` (configured under `[tool.mypy]` in `pyproject.toml`).

A change under `hosted/` needs its own checks as well; [the hosted yard](https://github.com/dop-hq/yard/blob/main/docs/reference/hosted.md#set-up) shows the setup:

```bash
npm --prefix hosted test && npm --prefix hosted run typecheck
```

A change to the page is checked in a browser as well, at `1440x900` and `390x844`, against a real or simulated wave, and against [DESIGN.md](https://github.com/dop-hq/yard/blob/main/DESIGN.md).

## Documentation

Code comments, docstrings, docs, and ADRs are written in English and in the present tense (see [AGENTS.md](https://github.com/dop-hq/yard/blob/main/AGENTS.md)).
Where a change is documented, the page style, diagrams, and links follow [Writing the docs](https://github.com/dop-hq/yard/blob/main/docs/contributing/documentation.md).

The docs build into a site with [Zensical](https://zensical.org) from `docs/` and `zensical.toml`; its tools live in the `docs` dependency group:

```bash
uv run --group docs zensical serve            # preview at http://localhost:8000
uv run --group docs zensical build --strict   # check: fails on a broken page link or anchor
```

The built site goes to `site/`, which git ignores.

## Commit form

Release notes are generated from commit messages, so every commit follows this structure:

1. **Subject:** one line, imperative mood, at most 72 characters, no trailing period, and no task ID in the subject.
2. **Blank line**, then the **body**:
   - State what changed (named by what the code does now, not by a task or PR number), why it changed, and what it means for existing users (a changed option, a changed JSON field, or noting explicitly when nothing changes for them).
   - Write each paragraph as a single **unwrapped** line without hard line breaks; separate paragraphs with a blank line. Use plain text, without markdown headings.
3. **Blank line**, then optional **trailers** (`Key: value`), such as `Task: TASK-0123`, `Fixes: #42`, or `Breaking-Change: ...`.

Example:

```text
Answer only requests addressed to the loopback

The server checks the Host header against 127.0.0.1, localhost and [::1] and answers 403 otherwise, so a web page that rebinds its own domain to 127.0.0.1 cannot read prompts or session logs through the browser.

Nothing changes for an operator who opens the URL the command prints.
```

## Proposing a change

- **Bug fixes and small improvements:** open a pull request directly, with tests and passing checks.
- **New features or changes to the view, the CLI or the HTTP endpoints:** open an issue first to discuss the design and check it against [ADR-0001](https://github.com/dop-hq/yard/blob/main/docs/adr/0001-architecture.md) (Y1–Y5 and the placement test).
- **A fact the page needs from a run:** add it to `dopflow.run_read` in dopflow first (Y1), then use it here.
- **Premise changes:** any change that breaks or amends a premise in ADR-0001 requires a new ADR under `docs/adr/`.

## Versioning

`dop-yard` follows semantic versioning and is currently in `0.x`:

- During `0.x`, a **minor** version (`0.y.0`) may change the command's options or the JSON of the HTTP endpoints. Every such change must include a `CHANGELOG.md` entry explaining what changed.
- **Patch** versions (`0.x.z`) contain backwards-compatible fixes and documentation updates.
- `dop-yard` depends on the `dopflow.plugin` read API; raising the lowest `dopflow` it needs is noted in `CHANGELOG.md`.
