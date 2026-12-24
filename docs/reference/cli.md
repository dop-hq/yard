# CLI

`dop-yard` provides one command, installed as the script `dop-yard` and mounted as `dop yard` inside the `dop` platform CLI through the `dop.commands` entry point.
It serves the page until `Ctrl-C` stops it, unless `--export` prints a recording instead.

## Usage

```bash
dop-yard [WAVE] [--runs-dir <dir>] [--policy <path>] [--workflow <path>] [--port <n>] [--open]
dop-yard [WAVE] [--runs-dir <dir>] --export > recording.json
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
- `--export`: print the [recording](#the-recording) of an ended wave as JSON and exit, without serving a page.
- `--version`: print the installed version and exit.

## Output

The command prints one line, `dop-yard: http://127.0.0.1:<port>/  (runs: <dir>; Ctrl-C stops)`, and logs no requests.
With `--workflow`, the address it prints is the workflow view's, `http://127.0.0.1:<port>/workflow`.
A port in use ends the command with an `OSError` (`Address already in use`) before it prints that line.

## The recording

`--export` prints what of a wave may leave the machine ([ADR-0002](../adr/0002-hosted-yard.md)): the wave, its workflow's flows and steps, one lane per unit run and per unit that has none, and every attempt with its times, state, runner, tokens, cost, number of findings and loop.
Every unit run is a lane, so every attempt belongs to a lane, also after a pool ran again or a task passed through two pools.
A run is marked `earlier` when a unit or a later run covers each of its tasks; the latest run of a task counts as a lane of its own, also when the pool has since run with other tasks.
In a wave that ended without finishing, as after a crash, unfinished runs, their lanes and their open attempts are `interrupted` and end with their last event.
It holds no prompt, command, output, error, account, lane name, commit or path.
A parked lane carries the kind and the reason of its park; a reason that looks like it holds a path, an address, a host, a file name or a credential is left out as `null`.
The command repeats every reason that goes out on standard error, one line per lane.
The check knows patterns, not meaning, so read the JSON before you publish it: task ids, workflow and step names and park reasons go out as they are.
The command writes no file, and it ends with exit code `2` when there is no such wave, when the wave still runs, or when a name in it is no plain name.
The message names the refused name and the rule it breaks.
A plain name has at most `80` letters, digits, spaces and `._:#()+-`, and looks like no path, URL, address, host or file name and like no key.
A word between `_` or `-` that mixes `12` or more letters and digits counts as a key, unless it is a word followed by a number, so `implement_v2` and `implementation2` are plain names.

## The content of attempts

`--export --details` adds what each attempt read and wrote: the prompt or command, the outputs, the error, the exit code and the session as the harness's log reader reads it.
Use it for a wave that may be public, such as one on a toy repository.

| Replaced by | What |
|---|---|
| `…/<last part>` or `~` | paths under a home, temporary or mounted directory |
| `[address]`, `[host]` | mail addresses, IP addresses other than the loopback |
| `[key]` | known key formats, passwords and tokens in assignments and URLs, private keys, long hashes |
| `[name]` | your user name and every word given with `--hide`; one of up to three letters only as a whole word |

A prompt keeps `12000` characters, any other text `4000`, and an attempt `90000` bytes; what is left out is marked.
A session of a harness without a log reader stays behind.
A hidden name is replaced in the park reasons as well, and the command ends with exit code `2` when one stands in a task id or a name of the workflow.
Standard error says how many attempts have content and what was replaced.
A credential is found by its name, such as `password=`, or by its form; in a shell command with several nested quotes a part of it can stay.
The patterns know no meaning: names of people, customers and projects that you do not `--hide` go out, and so does source code.

```bash
dop-yard <wave> --export --details --hide <word> --hide <word> > recording.json
```

## Several views

Each `dop-yard` process serves one runs directory; start one per directory on its own port.
`?run=<id>` in the address shows another wave of the same runs directory without a restart.
