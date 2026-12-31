# CLI

`dop-yard` shows a wave, and keeps waves in an [account at a hosted yard](#an-account-at-a-hosted-yard); it is installed as the script `dop-yard` and mounted as `dop yard` inside the `dop` platform CLI through the `dop.commands` entry point.
Without a command it is `view`, which serves the page until `Ctrl-C` stops it, unless `--export` prints a recording instead.

## Usage

```bash
dop-yard [WAVE] [--runs-dir <dir>] [--policy <path>] [--workflow <path>] [--port <n>] [--open]
dop-yard [WAVE] [--runs-dir <dir>] --export > recording.json
dop-yard --version
dop-yard login
dop-yard push [WAVE] [--runs-dir <dir>] [--details | --no-details]
dop-yard follow [--runs-dir <dir>]... [--details | --no-details] [--every <seconds>]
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

## An account at a hosted yard

These five commands and [`post add`](#posts) are the only ones that reach the network ([ADR-0003](../adr/0003-accounts.md), [ADR-0005](../adr/0005-follow.md)).

| Command | Does |
|---|---|
| `dop-yard login [--yard <url>]` | shows an address and a code to confirm in the browser of any device, and keeps the session; an account is made there on the first visit |
| `dop-yard push [WAVE]` | sends an ended wave to your account and prints its address (default: the latest wave) |
| [`dop-yard follow`](#following-running-waves) | sends each running wave to your account as it changes, and its final state when it ends |
| `dop-yard remove <run id>` | deletes that wave from your account; `--all` deletes every wave |
| `dop-yard logout` | ends the session; the waves stay |

- `push` sends what `--export` prints, and takes `--runs-dir`, `--policy`, and `--details` with `--hide`, which add [the content of attempts](#the-content-of-attempts).
  `--no-details` keeps the content back when the [settings](#settings) turn it on.
  With several runs directories in the settings, `push` takes `WAVE` from the one that holds it, and without `WAVE` the wave that started last.
- A wave that you sent before is replaced.
- When the account is full, its oldest waves go, and `push` names them; the [limits](hosted.md#accounts) are the yard's.
- The session lies in `~/.config/dop/yard-session.json`, readable for you only; it belongs to one yard, and is renewed when it has to be.
- `push` and `follow` send to the yard you are signed in at when they start, and to no other ([ADR-0009](../adr/0009-one-yard.md)).
  After a `login` at another yard, a `push` under way, also one that still reads the wave, sends nothing there and ends with exit code `1`, and so does a running [`follow`](#following-running-waves).
  A `push` whose wave has arrived whole leaves out what your account holds instead.
- `login` takes the yard of the project unless `--yard` names another one, which must use `https`, and asks before it signs in there.
- A command that the yard or WorkOS refuses writes the reason to standard error and exits with `1`; so does `remove` for a wave the account does not hold.

## Following running waves

```bash
dop-yard follow [--runs-dir <dir>]... [--policy <path>] [--details | --no-details] [--hide <word>]... [--every <seconds>]
```

`follow` runs until `Ctrl-C` stops it, and needs a sign-in.

- It finds the wave that a scheduler runs in each runs directory, without being told its id, sends what changed at every look, and sends its final state when it ends; then it goes on with the next wave.
  A wave that started and ended between two looks is sent as well; one that ended before `follow` started is not, unless your account still holds it as running, or as `interrupted` or `failed` and it changed since.
  Of a wave that started before `follow` did and that no scheduler runs, the account has to hold the same start: one that it only names is left out, and standard error says so.
- A wave that was sent as ended and that `dop resume` takes further goes again, also when the resume started and ended between two looks: at every look `follow` sees whether the journals of the waves it sent as ended were written, without reading them.
- When it starts, `follow` compares with its journals each wave that your account holds as `interrupted` or `failed` among its `20` latest, so a resume that ran while no `follow` did arrives as well.
  A wave whose lanes, attempts and totals are as your account holds them is not sent, also not for content that your account lacks.
  A park reason that differs from the held one only by `[name]` replacements is no such change, whether this `follow` hides more names or fewer, as with another `--details` or `--hide` than the wave was sent with.
- While a task is parked with the same reason, that reason never shows a name again that your account holds as `[name]`: where only names differ, `follow` sends it with the replacements of both.
  Every word that neither hides stays, one `[name]` stands for two replaced parts that overlap.
  Where the held `[name]`s fit the reason in more than one way, `follow` takes the fit that agrees most with the names it hides, so it shows nothing that your account does not show already.
  A task that parks again with another reason sends the new one, with the names this `follow` hides.
- An attempt that the resume continued sends its content again.
- `--runs-dir <dir>`: a runs directory, once or more (default: the [settings](#settings), else `paths.runs` of the policy).
- `--policy <path>` / `-p`: the `policy.yaml` to read `paths.runs` from; it wins over the settings' `runs`.
- `--details` / `--no-details`: add [the content of attempts](#the-content-of-attempts), each attempt's once after it ended (default: the settings, else not).
- `--hide <word>`: with details, a name to replace, besides your user name and the settings' `hide`.
- `--every <seconds>`: how often to look (default `15`, at least `1`).
- It sends the lanes and attempts that are new or differ; the tokens and cost of what still runs go when it ended.
- While a scheduler runs the wave and nothing of it went for `60` s, it sends a sign of life with the run id alone, so the page reads a long step as `Running` ([ADR-0007](../adr/0007-sign-of-life.md)).
  A sign that does not arrive is named once on standard error, and the next one goes a minute later.
  With `--every` above `240`, the page reads `Quiet` between two looks.
- It writes and locks nothing in a runs directory, so it never holds up or fails a run.
- Only one `follow` of a user reads a runs directory ([ADR-0008](../adr/0008-one-follow.md)); see [One follow per runs directory](#one-follow-per-runs-directory).
- When the network or the yard fails, it says so once on standard error and tries again, less often the longer it fails; then it asks the yard what arrived, and sends the rest.
  The same holds after a restart, so nothing that arrived goes twice.
- A session that ended is named; after `dop-yard login` at the same yard in another terminal, also as another account, `follow` goes on.
- After `dop-yard login --yard <url>` at another yard, `follow` sends nothing there: it ends with exit code `1` at its next look or call, and writes both yards to standard error.
  Starting it again approves the yard you are signed in at then, content included as `--details` or the [settings](#settings) say.
  A supervisor that restarts it does that too, so stop its service before a `login` at a yard that must not get your waves.
- A wave that you [remove](#an-account-at-a-hosted-yard) while it is followed stays removed until `follow` starts again, also after a `login` as another account and back.
  A running wave that `follow` learned was removed goes to no account any more.
- A wave without an end that no scheduler runs, as after a stop or a crash, is sent as `interrupted` at the second look.
- The content of an attempt takes at most `60000` bytes for the first one and less for each later one, so a wave's contents stay within what `push` keeps.
- The yard takes content up to `2 MB` short of [what one wave may take](hosted.md#accounts); when it refuses more, `follow` says so once, and the wave's lanes, attempts and end go on without content.
- The [page](hosted.md#running-waves) shows a wave while it runs.

It prints the runs directories it reads, a line with the wave's address when it starts to follow one, and one when it has sent it whole.

### One follow per runs directory

A `follow` holds a lock on each of its runs directories for as long as it lives.
A second one that names one of them, also under another spelling such as a relative path, a symlink, a trailing slash or a second path to the same directory, ends with exit code `1` before it asks or sends anything of the yard.
It writes to standard error which directory is taken and by which PID, and the line that ends that process:

```text
dop-yard: another follow reads /home/me/projects/toy/.dopflow/runs already, PID 4242; end it with:
kill 4242
```

- With several runs directories, one that is taken ends the whole command; `follow`s on different directories run side by side.
  A refused `follow` keeps no lock, so another one can start on its free directories.
- A directory that a running `follow` no longer reads is free, although it has that `follow`'s device and inode: after a move, `follow` starts on the new path, and so it does on a new directory that the file system gave the device and inode of a removed one.
  The running `follow` keeps its other directories.
- To tell, `follow` looks at the path that the running one reads, which lies beside its PID.
  When that path still is the same directory, also through a link, or cannot be read or looked at, the directory stays taken.
- The lock ends with the process however it ends, also with `Ctrl-C`, `SIGTERM`, `SIGKILL` or a crash, so there is no file to remove.
  When the running `follow` ends while a second one reads its PID, the second one starts.
- A supervisor that restarts a `follow` after exit code `1` takes over once the other one ends.
  A supervisor that runs the named process may start it again after the `kill`.
- `follow` reads the directory that a symlink names when it starts; after the link moves, a restarted `follow` reads the new one.
- When a symlink comes into the path of a runs directory while `follow` runs, in its place or in that of a folder above it, `follow` sends nothing of it, names it once on standard error, and goes on once the symlink is gone.
  It looks at the path before it reads and before each call that sends what it read.
- On a case-insensitive file system, such as `/mnt/c` under WSL, another case of a name is the same directory, unless that directory did not exist when the running `follow` started, or that `follow` started on a moved or new directory while another one still held its device and inode.
- When the runs directory of a running `follow` is moved aside and made anew, that `follow` reads the new one and holds it by its path alone, so a second `follow` through a bind mount or another case of the name starts beside it; restart the running `follow` to hold the new directory under every path.
- The locks lie in `~/.local/state/dop-yard/follow`, a folder with mode `0700` in the home of your user database entry; `HOME` and `XDG_*` do not move it, so a service and a shell find the same one.
- `follow` ends with exit code `1` and the reason when the folder or a file in it is a symlink or belongs to somebody else, when the user database has no home for the user, or when no lock can be taken there.
- When the PID of the running `follow` cannot be read, the message says so and prints no `kill` line.
- The lock does not reach another user or machine, and a `follow` of a version without it is not seen.

## Settings

`follow` and `push` read their defaults from `~/.config/dop/yard.toml`, when there is one.

```toml
runs = ["~/projects/toy/.dopflow/runs", "~/projects/app/.dopflow/runs"]
details = ["~/projects/toy"]
hide = ["acme"]
```

| Key | Meaning |
|---|---|
| `runs` | the runs directories to read |
| `details` | `true`, `false` (default), or directories such as repositories: content goes with the waves of the runs directories inside them, and no others |
| `hide` | names that never leave the machine: replaced in park reasons and content, and a wave with one anywhere else is [not sent](#hidden-names) |

- Paths are absolute, `~` included.
- The file names no yard: `details` holds for the yard you are signed in at when `follow` or `push` starts.
- A command line option wins over the file: `--runs-dir`, `--policy`, `--details` and `--no-details`; `--hide` adds to `hide`.
- A repository whose policy puts its runs outside it gets content only when the directory that holds them is named.
- A file that does not read, or holds an unknown key or a value of another kind, ends the command with exit code `2` before anything is sent.
- `dop-yard` never writes the file.

## Posts

`dop-yard post add [--kind wave|learning|feature] [--key <key>] [--local]` reads the text of a post from standard input.

- It keeps the text as a draft on the yard of your sign-in.
  Only the yard's operator may, and approves it on the yard's page before it goes to X.
- `--key` names what the post is about, such as `wave:<run id>`.
  A new text replaces the draft of the same key; a key whose post is on its way, posted or unknown stays as it is.
  Without `--key`, the key comes from the text.
- A text with a path, an address, a key or your user name is refused.
- `--local` sends nothing and prints the text, to post by hand.
- `--hide <word>`, and each line of `~/.config/dop/post-hide`, names what no post or learning may hold, such as a private project.

`dop-yard post evaluation <file.json>` keeps the figures of an evaluation and the learnings on standard input, one a line, which only the yard's operator reads.
`dop-yard post evaluation --name <name>` keeps learnings without a file, such as those of a session.
Of the file, only these figures of its `summary` leave the machine: runs, tasks, run time, time from start to end, tokens and their cache share, review rounds, checked criteria, open findings, resumes, denials and limit waits.

With `notifiers: [post]` in `policy.yaml`, a wave that landed leaves a draft with its figures under the key `wave:<run id>`.
What the sending process says goes to `~/.local/state/dop/yard-post.log`.

## The recording

`--export` prints what of a wave may leave the machine ([ADR-0002](../adr/0002-hosted-yard.md)): the wave, its workflow's flows and steps, one lane per unit run and per unit that has none, and every attempt with its times, state, runner, tokens, cost, number of findings and loop.
Every unit run is a lane, so every attempt belongs to a lane, also after a pool ran again or a task passed through two pools.
A run is marked `earlier` when a unit or a later run covers each of its tasks; the latest run of a task counts as a lane of its own, also when the pool has since run with other tasks.
In a wave that ended without finishing, as after a crash, unfinished runs, their lanes and their open attempts are `interrupted` and end with their last event.
It holds no prompt, command, output, error, account, lane name, commit or path.
A parked lane carries the kind and the reason of its park; a reason that looks like it holds a path, an address, a host, a file name or a credential is left out as `null`.
A reason that speaks of a credential by its name, such as `password`, `token` or `DB_PASS`, or that holds one of the [covered forms](#covered-forms), is left out too, with or without `--details`.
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
| `[path]` | Windows drive paths and UNC paths |
| `[address]`, `[host]` | mail addresses, also with `%40` for the `@`, IP addresses other than the loopback |
| `[key]` | the credentials and keys among the [covered forms](#covered-forms), long hashes |
| `[name]` | your user name and every word given with `--hide`; one of up to three letters only as a whole word |

A prompt keeps `12000` characters, any other text `4000`, and an attempt's content `90000` bytes, less in a wave of many attempts; what is left out is marked.
Half those bytes are for the first steps of the session.
The input, error and outputs get what the steps that fit there leave, cut to one length so short ones stay whole, and further steps follow while there is room.
A session of a harness without a log reader stays behind.
Standard error says how many attempts have content and what was replaced.
The patterns know no meaning: names of people, customers and projects that you do not `--hide` go out, and so does source code.

### Hidden names

A hidden name is replaced in the park reasons as well as in the content.
With `--details` your user name counts as one; without it, a park reason that holds your user name goes out as it is.
It is found whatever its case, with `ß` written as `ss` or the other way round, in composed or decomposed Unicode, and with any white space between its words, such as a line break or two spaces; names that overlap are replaced as one.
`dopflow` cuts a long error to its end before it hands it to the next step, so only the rest of a name may stand at the start of such a text: right behind `dopflow`'s `[... truncated: …]` line, that rest is replaced too.
A text that something else cut, such as a long line in a tool's output, can keep a part of a name.
A park reason is cut to `160` characters, and of a name that the cut runs through, the part before it is replaced too, so the reason ends in `[name]…`.
Elsewhere a replacement would tear the recording apart, so the command ends with exit code `2` and names the field, such as `lanes[0].tasks[0]`.
It searches every text whose words come from outside: run ids, task ids, lane labels, pools, the names of the workflow, its flows and its steps, loop targets and the kind of a park.
A word given with `--hide` or in the settings' `hide` may stand nowhere else in the recording either, such as in a runner, a status or the name of a field.
Your user name is not searched for there, so a user such as `max`, `runner` or `claude` can export.
A name of more than three letters is also found inside a longer word, so the user `lane` cannot export a workflow with a step `build-lanes`.

### Covered forms

Both exports know one list of credential names and key formats.
A character that does not print but is white space, such as a carriage return, counts as a space, and any other one is dropped before the rules apply.

- Names: those that hold `password`, `passwd`, `passphrase`, `pwd`, `secret`, `token`, `credential`, `dsn`, `signature`, `apikey`, `accesskey`, `privatekey`, `accountkey` or a `_key` or `-key` part, and those that end in `pass`, such as `DB_PASS` or `PGPASS`.
- Assignments to such a name: `=`, `:`, `:=` and `=>`, also behind a subscript such as `os.environ["DB_PASSWORD"]` or a type annotation such as `password: str =`, and YAML block scalars (`|`, `>`).
- Keys by their prefix or shape: `sk-`, `pk-`, `rk-`, `ghp_`, `gho_`, `ghs_`, `ghu_`, `ghr_`, `github_pat_`, `glpat-`, `glrt-`, `xox?-`, `xapp-`, `AKIA`, `ASIA`, `AIza`, `ya29.`, `1//0`, `GOCSPX-`, `eyJ`, `hf_`, `npm_`, `pypi-AgEI`, `whsec_`, `shpat_`, `lin_api_`, `sntrys_`, `sntryu_`, `dop_v1_`, `SG.`, `AGE-SECRET-KEY-1`.
- Private key blocks, PGP ones included, bearer and `Authorization` values, and user and password in a URL.
- Paths: `/home`, `/Users`, `/root`, `~` and `~user`, `/mnt` with the Windows user names under `/mnt/<drive>/Users`, `/media`, `/run/media`, `/Volumes`, `/run/user`, `/tmp`, `/var`, `/private`, `/opt`, `/srv`, Windows drive paths and UNC paths.

Other forms can pass, such as `--password <value>`, `curl -u <user>:<password>`, netrc and XML entries, cookies, a key of an unlisted format, or a user name with spaces in a place no rule expects one.
In a shell command with several nested quotes a part of a credential can stay.

```bash
dop-yard <wave> --export --details --hide <word> --hide <word> > recording.json
```

## Several views

Each `dop-yard` process serves one runs directory; start one per directory on its own port.
`?run=<id>` in the address shows another wave of the same runs directory without a restart.
