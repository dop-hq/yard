"""`dop-yard`, also mounted as `dop yard` through the `dop.commands` entry point."""

from __future__ import annotations

import json
import os
import webbrowser
from pathlib import Path
from typing import Annotated

import typer
from dopflow.plugin import resolve_runs_dir

from dop_yard import __version__
from dop_yard.details import Scrubber
from dop_yard.recording import recording
from dop_yard.server import make_server

POLICY_ENV = "DOP_POLICY"
POLICY_PATHS = (Path.home() / ".config" / "dop" / "policy.yaml", Path.home() / ".config" / "dopflow" / "policy.yaml")

app = typer.Typer(
    name="yard",
    help="Serve a live, read-only view of a dopflow wave, and a view of a workflow for review, on 127.0.0.1.",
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


@app.command()
def yard(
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
        scrub = Scrubber([Path.home().name, *(hide or [])]) if with_details else None
        try:
            data = recording(directory, wave, scrub)
        except (LookupError, ValueError) as exc:
            raise typer.BadParameter(str(exc), param_hint="--export") from exc
        typer.echo(json.dumps(data, ensure_ascii=False, indent=1))
        for lane in data["lanes"]:
            if lane["park"] and lane["park"]["reason"]:
                typer.echo(f"free text in the recording, {lane['label']}: {lane['park']['reason']}", err=True)
        if scrub is not None:
            taken = ", ".join(f"{n} {kind}" for kind, n in sorted(scrub.counts.items()) if n) or "nothing"
            typer.echo(f"holds prompts, outputs and sessions of {len(data['details'])} attempts", err=True)
            typer.echo(f"replaced {taken}; read the rest before you publish it", err=True)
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


def main() -> None:
    """Entry point of the `dop-yard` script."""
    app()
