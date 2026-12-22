# CLI

`dop-yard` provides one command, installed as the script `dop-yard` and mounted as `dop yard` inside the `dop` platform CLI through the `dop.commands` entry point.
It serves the page until `Ctrl-C` stops it.

## Usage

```bash
dop-yard [WAVE] [--runs-dir <dir>] [--policy <path>] [--workflow <path>] [--port <n>] [--open]
dop-yard --version
```

## Argument

- `WAVE`: a wave run id, or a unit run id for its wave (default: the running wave, else the latest one).
  Without `WAVE`, every poll reads the running or latest wave again, so the page moves on to the next wave when one starts.

## Options

- `--runs-dir <dir>`: the runs directory to read (default: `paths.runs` of the policy, resolved from the current directory as `dop` resolves it).
- `--policy <path>` / `-p`: the `policy.yaml` to read `paths.runs`, the experiments and the workflow view's routing from, read again on every request (default: `$DOP_POLICY`, else the first of `~/.config/dop/policy.yaml` and `~/.config/dopflow/policy.yaml` that exists).
- `--workflow <path>` / `-w`: a workflow file to show in the [workflow view](workflow-view.md) at `/workflow`; a path that names no file ends the command before it serves.
- `--port <n>`: the port on `127.0.0.1` (default `8765`; `0` picks a free one).
- `--open` / `--no-open`: open the page in the default browser (default `--no-open`).
- `--version`: print the installed version and exit.

## Output

The command prints one line, `dop-yard: http://127.0.0.1:<port>/  (runs: <dir>; Ctrl-C stops)`, and logs no requests.
With `--workflow`, the address it prints is the workflow view's, `http://127.0.0.1:<port>/workflow`.
A port in use ends the command with an `OSError` (`Address already in use`) before it prints that line.

## Several views

Each `dop-yard` process serves one runs directory; start one per directory on its own port.
`?run=<id>` in the address shows another wave of the same runs directory without a restart.
