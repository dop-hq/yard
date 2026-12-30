"""`dop-yard`, also mounted as `dop yard` through the `dop.commands` entry point."""

from __future__ import annotations

import hashlib
import json
import os
import sys
import webbrowser
from pathlib import Path
from typing import Annotated, Any

import typer
from dopflow.plugin import read_wave, resolve_runs_dir
from typer.core import TyperGroup

from dop_yard import __version__, account, follow_lock, posts
from dop_yard import follow as following
from dop_yard import settings as local
from dop_yard.details import Scrubber
from dop_yard.recording import recording
from dop_yard.server import make_server

POLICY_ENV = "DOP_POLICY"
POLICY_PATHS = (Path.home() / ".config" / "dop" / "policy.yaml", Path.home() / ".config" / "dopflow" / "policy.yaml")

VIEW = "view"
# names that no post may hold, such as those of private projects: one a line
HIDDEN = Path.home() / ".config" / "dop" / "post-hide"

HideFromPost = Annotated[
    list[str] | None,
    typer.Option("--hide", metavar="<word>", help=f"A name to refuse, besides your user name and those in {HIDDEN}"),
]


class ViewByDefault(TyperGroup):
    """`dop-yard [<wave>] [options]` means `dop-yard view …`, unless the first word is a command."""

    def parse_args(self, ctx: Any, args: list[str]) -> list[str]:
        if not args or (args[0] not in self.commands and args[0] not in ctx.help_option_names):
            args = [VIEW, *args]
        return super().parse_args(ctx, args)


app = typer.Typer(
    name="yard",
    cls=ViewByDefault,
    help="Serve a live, read-only view of a dopflow wave, and a view of a workflow for review, on 127.0.0.1. "
    "Without a command it is `view`. `login`, `push`, `follow`, `remove` and `logout` keep waves in your "
    "account at a hosted yard, and `post` drafts a post there; nothing else leaves the machine.",
    add_completion=False,
)


def policy_path(policy: Path | None) -> Path | None:
    """The policy file `dop` reads: `--policy`, else `$DOP_POLICY`, else the first that exists of
    `~/.config/dop/policy.yaml` and `~/.config/dopflow/policy.yaml`."""
    if policy is not None:
        return policy
    if env := os.environ.get(POLICY_ENV):
        return Path(env).expanduser()
    return next((p for p in POLICY_PATHS if p.is_file()), None)


@app.command(VIEW)
def view(
    wave: Annotated[
        str | None,
        typer.Argument(help="A wave run id, or a unit run id for its wave; default: the running wave, else the latest"),
    ] = None,
    runs_dir: Annotated[
        Path | None, typer.Option("--runs-dir", help="Runs directory; default: `paths.runs` of the policy")
    ] = None,
    policy: Annotated[
        Path | None,
        typer.Option("--policy", "-p", help="policy.yaml to read `paths.runs`, the experiments and the routing from"),
    ] = None,
    workflow: Annotated[
        Path | None,
        typer.Option("--workflow", "-w", help="A workflow file to review; the command prints the workflow view's URL"),
    ] = None,
    port: Annotated[int, typer.Option("--port", help="Port on 127.0.0.1; 0 picks a free one")] = 8765,
    open_browser: Annotated[
        bool, typer.Option("--open/--no-open", help="Open the page in the default browser")
    ] = False,
    export: Annotated[
        bool,
        typer.Option("--export", help="Print the ended wave's recording for the hosted yard as JSON, then exit"),
    ] = False,
    with_details: Annotated[
        bool,
        typer.Option("--details", help="With --export: add prompts, outputs and sessions; for a public wave"),
    ] = False,
    hide: Annotated[
        list[str] | None,
        typer.Option("--hide", metavar="<word>", help="With --details: a name to replace, besides your user name"),
    ] = None,
    version: Annotated[bool, typer.Option("--version", help="Print the version and exit")] = False,
) -> None:
    """Serve the wave's lanes over time and each attempt's input, output and session, read-only;
    with --workflow, also the workflow for review; with --export, print a recording and serve nothing.

    Binds 127.0.0.1 only, reads files under the runs directory and the workflow's directory, and
    writes nothing. Stop it with Ctrl-C.
    """
    if version:
        typer.echo(f"dop-yard {__version__}")
        return
    policy_file = policy_path(policy)
    directory = runs_dir if runs_dir is not None else resolve_runs_dir(Path.cwd(), policy_file)
    if (with_details or hide) and not export:
        raise typer.BadParameter("--details and --hide belong to --export", param_hint="--details")
    if export:
        scrub = Scrubber(hide or [], user=Path.home().name) if with_details else None
        try:
            data = recording(directory, wave, scrub)
        except (LookupError, ValueError) as exc:
            raise typer.BadParameter(str(exc), param_hint="--export") from exc
        typer.echo(json.dumps(data, ensure_ascii=False, indent=1))
        for lane in data["lanes"]:
            if lane["park"] and lane["park"]["reason"]:
                typer.echo(f"free text in the recording, {lane['label']}: {lane['park']['reason']}", err=True)
        if scrub is not None:
            typer.echo(f"holds prompts, outputs and sessions of {len(data['details'])} attempts", err=True)
            typer.echo(f"replaced {_taken(scrub)}; read the rest before you publish it", err=True)
        return
    if workflow is not None and not workflow.is_file():
        raise typer.BadParameter(f"no workflow file {workflow}", param_hint="--workflow")
    server = make_server(
        directory, port=port, wave=wave, policy=policy_file, workflow=workflow.resolve() if workflow else None
    )
    url = f"http://127.0.0.1:{server.server_address[1]}/{'workflow' if workflow is not None else ''}"
    typer.echo(f"dop-yard: {url}  (runs: {directory}; Ctrl-C stops)")
    if open_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


def _refused(text: str, hide: list[str] | None) -> str | None:
    return posts.private(text, [Path.home().name, *posts.hidden_names(HIDDEN), *(hide or [])])


def _taken(scrub: Scrubber) -> str:
    return ", ".join(f"{n} {kind}" for kind, n in sorted(scrub.counts.items()) if n) or "nothing"


def _failed(exc: account.AccountError) -> typer.Exit:
    typer.echo(f"dop-yard: {exc}", err=True)
    return typer.Exit(1)


def _megabytes(count: float) -> str:
    return f"{count / 1_000_000:.1f} MB"


@app.command()
def login(
    yard: Annotated[str, typer.Option("--yard", metavar="<url>", help="The hosted yard")] = account.YARD,
) -> None:
    """Sign in to your account at a hosted yard, or make one, in the browser of any device."""
    try:
        yard = account.checked_yard(yard)
        if account.is_foreign(yard):
            typer.echo(f"{yard} is not the yard of dop-hq. Whoever runs it can act as you there, and at any", err=True)
            typer.echo("yard that signs in with the same WorkOS client.", err=True)
            typer.confirm("Sign in there?", abort=True, err=True)
        me = account.login(yard, typer.echo)
    except account.AccountError as exc:
        raise _failed(exc) from exc
    typer.echo(f"signed in as {account.printable(str(me['user']))}; the session is in {account.SESSION}")
    if not me["admitted"]:
        typer.echo("this yard takes no waves of your account yet", err=True)


def _settings() -> local.Settings:
    try:
        return local.load()
    except ValueError as exc:
        raise typer.BadParameter(str(exc), param_hint="yard.toml") from exc


def _runs_dirs(given: list[Path], policy: Path | None, settings: local.Settings) -> list[Path]:
    """The runs directories of `--runs-dir`, else of `--policy`, else of the settings, else of the policy
    that `dop` reads."""
    if given:
        found = given
    elif policy is None and settings.runs:
        found = list(settings.runs)
    else:
        found = [resolve_runs_dir(Path.cwd(), policy_path(policy))]
    return list({directory.resolve(): directory for directory in found}.values())


def _holding(directories: list[Path], wave: str | None) -> Path:
    """The directory that holds `wave`, or without one the latest wave."""
    if len(directories) == 1:
        return directories[0]
    latest: list[tuple[str, Path]] = []
    for directory in directories:
        try:
            found = read_wave(directory, wave)
        except LookupError:
            continue
        if found is not None:
            latest.append((found.wave.started_at or "", directory))
    return max(latest, key=lambda one: one[0])[1] if latest else directories[0]


Details = Annotated[
    bool | None,
    typer.Option(
        "--details/--no-details",
        help="Also send prompts, outputs and sessions; they may hold your code. Default: the settings, else not",
    ),
]
Hide = Annotated[
    list[str] | None,
    typer.Option("--hide", metavar="<word>", help="With --details: a name to replace, besides your user name"),
]


def _scrubbers(settings: local.Settings, hide: list[str] | None, content: bool) -> tuple[Scrubber | None, ...]:
    """What replaces the hidden names in the metadata, and what passes over the content when some goes."""
    if hide and not content:
        raise typer.BadParameter("--hide belongs to --details", param_hint="--hide")
    hidden = [*settings.hide, *(hide or [])]
    names = Scrubber(hidden) if hidden else None
    return names, Scrubber(hidden, user=Path.home().name) if content else None


@app.command()
def push(
    wave: Annotated[
        str | None, typer.Argument(help="A wave run id, or a unit run id for its wave; default: the latest")
    ] = None,
    runs_dir: Annotated[
        Path | None, typer.Option("--runs-dir", help="Runs directory; default: the settings, else the policy")
    ] = None,
    policy: Annotated[Path | None, typer.Option("--policy", "-p", help="policy.yaml to read `paths.runs` from")] = None,
    with_details: Details = None,
    hide: Hide = None,
) -> None:
    """Send an ended wave to your account: lanes, steps, times, costs and the reason a task was parked.

    A wave you sent before is replaced. When your account is full, its oldest waves go.

    It sends to the yard you are signed in at when it starts, and to no other.
    """
    settings = _settings()
    directories = _runs_dirs([runs_dir] if runs_dir else [], policy, settings)
    try:  # before the wave is read, which takes a while: a sign-in during it must not move the approval
        yard, _ = account.whoami()  # the start of `push` approves this yard and no other (ADR-0009)
    except account.AccountError as exc:
        raise _failed(exc) from exc
    try:
        directory = _holding(directories, wave)
        content = settings.content(directory) if with_details is None else with_details
        names, scrub = _scrubbers(settings, hide, content)
        data = recording(directory, wave, scrub, names)
    except (LookupError, ValueError) as exc:
        raise typer.BadParameter(str(exc), param_hint="push") from exc
    try:
        url, dropped = account.push(data, yard)
        try:
            me = account.usage(yard)
        except account.Moved:  # the wave has arrived; only what its account holds stays untold
            me = None
    except account.AccountError as exc:
        raise _failed(exc) from exc
    typer.echo(url)
    if scrub is not None:
        typer.echo(f"sent prompts, outputs and sessions of {len(data['details'])} attempts, replaced {_taken(scrub)}")
    if dropped:
        typer.echo(f"removed from the yard to make room: {', '.join(map(account.printable, dropped))}")
    if me is not None:
        typer.echo(f"your account holds {_megabytes(me['stored'])} of {_megabytes(me['quota'])}")


@app.command()
def follow(
    runs_dir: Annotated[
        list[Path] | None,
        typer.Option("--runs-dir", help="Runs directory, once or more; default: the settings, else the policy"),
    ] = None,
    policy: Annotated[Path | None, typer.Option("--policy", "-p", help="policy.yaml to read `paths.runs` from")] = None,
    with_details: Details = None,
    hide: Hide = None,
    every: Annotated[
        float, typer.Option("--every", metavar="<seconds>", min=1, help="How often to look for changes")
    ] = following.POLL_S,
) -> None:
    """Send each running wave to your account as it changes, and its final state when it ends.

    It reads the runs directories and writes nothing there. Only one `follow` reads a runs directory:
    a second one names the running one and ends with exit code 1. Stop it with Ctrl-C.

    It sends to the yard you are signed in at when it starts, and to no other: after a sign-in at
    another yard it ends with exit code 1.
    """
    settings = _settings()
    # resolved once, so follow reads what it locks though a symlink moves; each directory once
    found = [directory.resolve() for directory in _runs_dirs(runs_dir or [], policy, settings)]
    sources = [
        following.Source(directory, settings.content(directory) if with_details is None else with_details)
        for directory in {follow_lock.identity(directory): directory for directory in found}.values()
    ]
    names, scrub = _scrubbers(settings, hide, any(source.content for source in sources))
    try:
        with follow_lock.held([source.runs_dir for source in sources]):  # before anything of the yard
            _follow_sources(sources, names, scrub, every)
    except follow_lock.LockError as exc:
        typer.echo(f"dop-yard: {exc}", err=True)
        raise typer.Exit(1) from exc


def _follow_sources(
    sources: list[following.Source], names: Scrubber | None, scrub: Scrubber | None, every: float
) -> None:
    try:
        yard, _ = account.whoami()  # the start of `follow` approves this yard and no other (ADR-0009)
    except account.AccountError as exc:
        raise _failed(exc) from exc
    for source in sources:
        content = "with prompts, outputs and sessions" if source.content else "metadata only"
        typer.echo(f"following {source.runs_dir}, {content}")
    follower = following.Follower(
        sources,
        say=typer.echo,
        warn=lambda text: typer.echo(f"dop-yard: {text}", err=True),
        yard=account.AccountAt(yard),
        names=names,
        scrub=scrub,
    )
    try:
        following.follow(follower, every)
    except account.Moved as exc:
        typer.echo(f"dop-yard: {exc}; follow ends; start it again to send to {exc.yard}", err=True)
        raise typer.Exit(1) from exc
    except KeyboardInterrupt:
        pass


@app.command()
def remove(
    wave: Annotated[str | None, typer.Argument(help="The run id of a wave in your account")] = None,
    every: Annotated[bool, typer.Option("--all", help="Remove all waves of your account")] = False,
) -> None:
    """Delete a wave, or all of them, from your account at the hosted yard; the runs here stay."""
    if (wave is None) == (not every):
        raise typer.BadParameter("name a wave, or give --all", param_hint="remove")
    try:
        count = account.remove(wave)
    except account.AccountError as exc:
        raise _failed(exc) from exc
    typer.echo(f"removed {count} {'wave' if count == 1 else 'waves'} from the yard")
    if wave is not None and not count:
        raise typer.Exit(1)


@app.command()
def logout() -> None:
    """End the session on this machine; your waves stay in your account."""
    try:
        told = account.logout()
    except account.AccountError as exc:
        raise _failed(exc) from exc
    typer.echo("signed out")
    if not told:
        typer.echo("WorkOS could not be told; the session there ends by itself", err=True)


post_app = typer.Typer(help="Draft posts to X; the operator of the yard approves each on its page.")
app.add_typer(post_app, name="post")


@post_app.command("add")
def post_add(
    kind: Annotated[posts.Kind, typer.Option("--kind", help="What the post tells")] = posts.Kind.LEARNING,
    key: Annotated[
        str | None,
        typer.Option("--key", help="One post per key, so `wave:<id>` never goes out twice; default: from the text"),
    ] = None,
    local: Annotated[bool, typer.Option("--local", help="Send nothing: print the post to publish by hand")] = False,
    hide: HideFromPost = None,
) -> None:
    """Keep the text on standard input as a draft post on the yard you signed in to."""
    text = sys.stdin.read().strip()
    if not text:
        raise typer.BadParameter("give the text on standard input", param_hint="post add")
    if found := _refused(text, hide):
        raise typer.BadParameter(f"the text holds {found}; a post is public", param_hint="post add")
    if local:
        typer.echo(text)
        return
    key = key or f"{kind.value}:{hashlib.sha256(text.encode()).hexdigest()[:16]}"
    try:
        yard, state, changed = account.draft(key, kind.value, text)
    except account.AccountError as exc:
        raise _failed(exc) from exc
    if not changed:
        typer.echo(f"a post with the key {key} is already {state}; nothing changed")
        return
    typer.echo(f"draft kept; see it at {yard}/?view=posts")


@post_app.command("evaluation")
def post_evaluation(
    file: Annotated[
        Path | None, typer.Argument(help="The JSON of an evaluation, with its `summary`", exists=True)
    ] = None,
    name: Annotated[str | None, typer.Option("--name", help="The name of a retro without a file")] = None,
    hide: HideFromPost = None,
) -> None:
    """Keep an evaluation's figures and the learnings on standard input, one a line, on the yard you signed in to.

    Only named figures of the file's `summary` leave the machine."""
    learnings = sys.stdin.read().strip()
    if found := _refused(learnings, hide):
        raise typer.BadParameter(f"the learnings hold {found}", param_hint="post evaluation")
    if (file is None) == (name is None):
        raise typer.BadParameter("give the file of an evaluation, or --name", param_hint="post evaluation")
    figures: dict[str, float] = {}
    if file is not None:
        try:
            figures = posts.figures(json.loads(file.read_text(encoding="utf-8")))
        except (OSError, ValueError, AttributeError) as exc:
            raise typer.BadParameter(f"{file.name}: {exc}", param_hint="post evaluation") from exc
    kept = name or (file.stem if file else "")
    try:
        account.keep_evaluation(kept, figures, learnings)
    except account.AccountError as exc:
        raise _failed(exc) from exc
    typer.echo(f"kept {kept} with {len(figures)} figures")


def main() -> None:
    """Entry point of the `dop-yard` script."""
    app()
