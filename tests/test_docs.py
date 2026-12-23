"""Repository documentation, contributor files, and reference-page style checks."""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
REFERENCE = DOCS / "reference"
PAGES = ["architecture.md", "view.md", "workflow-view.md", "workflow-drawing.md", "cli.md", "http.md", "hosted.md"]
SITE_PAGES = ["contributing/documentation.md"]
_SECOND_SENTENCE = re.compile(r"[.!?] +[A-Z`]")
_LIST_NUMBER = re.compile(r"^\s*\d+\. ")
_CODE_SPAN = re.compile(r"`[^`]*`")
_LINK_TARGET = re.compile(r"\]\([^)]*\)")
_LINK = re.compile(r"\]\(")
_SNIPPET = re.compile(r"<!-- --8<-- \[start:(\w+)\] -->\n(.*?)<!-- --8<-- \[end:\1\] -->", re.DOTALL)


def _prose_lines(text: str) -> list[str]:
    lines: list[str] = []
    fence_len = 0
    for line in text.splitlines():
        stripped = line.lstrip()
        ticks = len(stripped) - len(stripped.lstrip("`"))
        if fence_len == 0 and ticks >= 3:
            fence_len = ticks
            continue
        if fence_len > 0:
            if ticks >= fence_len and not stripped[ticks:].strip():
                fence_len = 0
            continue
        if line.strip() and not line.startswith(("#", "|", "<!--", "![")):
            lines.append(line)
    return lines


def _nav_pages(nav: list[object]) -> list[str]:
    pages: list[str] = []
    for entry in nav:
        if isinstance(entry, str):
            pages.append(entry)
        elif isinstance(entry, dict):
            for value in entry.values():
                pages.extend(_nav_pages(value) if isinstance(value, list) else [value])
    return pages


def test_readme_points_to_every_reference_page_and_stays_short() -> None:
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    for page in PAGES:
        assert f"docs/reference/{page}" in readme
    assert "docs/adr/0001-architecture.md" in readme
    assert len(_prose_lines(readme)) <= 60


def test_readme_snippets_exist_and_hold_no_links() -> None:
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    snippets = dict(_SNIPPET.findall(readme))
    assert set(snippets) == {"intro", "quickstart"}
    for name, body in snippets.items():
        assert not _LINK.search(body), f"README snippet {name} holds a link"


def test_reference_pages_put_one_sentence_per_line() -> None:
    for path in [REFERENCE / page for page in PAGES] + [DOCS / page for page in SITE_PAGES]:
        for line in _prose_lines(path.read_text(encoding="utf-8")):
            bare = _LINK_TARGET.sub("]", _CODE_SPAN.sub("x", _LIST_NUMBER.sub("", line)))
            assert not _SECOND_SENTENCE.search(bare), f"{path.name}: more than one sentence: {line}"


def test_nav_lists_every_page_under_docs() -> None:
    config = tomllib.loads((ROOT / "zensical.toml").read_text(encoding="utf-8"))
    nav = set(_nav_pages(config["project"]["nav"]))
    pages = {p.relative_to(DOCS).as_posix() for p in DOCS.rglob("*.md")}
    assert nav == pages


def test_agents_and_claude_md_import() -> None:
    agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    assert "docs/adr/0001-architecture.md" in agents
    assert "CONTEXT.md" in agents
    assert "Present tense" in agents
    assert "zensical build --strict" in agents
    claude = [line.strip() for line in (ROOT / "CLAUDE.md").read_text(encoding="utf-8").splitlines()]
    assert "@AGENTS.md" in claude


def test_contributing_covers_workflow_commit_form_and_versioning() -> None:
    text = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
    lower = text.lower()
    for needle in ("uv sync", "uv run pytest", "uv run ruff", "0.x", "CHANGELOG"):
        assert needle in text
    for needle in ("subject", "unwrapped", "trailer", "pull request", "issue", "minor"):
        assert needle in lower


def test_contributing_links_stay_absolute_or_anchors() -> None:
    text = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
    for target in re.findall(r"\]\(([^)]*)\)", text):
        assert target.startswith(("https://", "#")), f"CONTRIBUTING.md links {target}"


def test_security_md_states_the_loopback_limits_and_private_reporting() -> None:
    lower = (ROOT / "SECURITY.md").read_text(encoding="utf-8").lower()
    for needle in ("127.0.0.1", "host", "other users", "private vulnerability reporting", "public issue"):
        assert needle in lower


def test_changelog_notes_commit_generation_and_unreleased_section() -> None:
    text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    assert "commit messages" in text.lower()
    assert re.search(r"^##\s+\[?Unreleased\]?", text, re.MULTILINE)
