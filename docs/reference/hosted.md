# The hosted yard

The hosted yard is a web page that replays the recording of a wave on a phone or a desktop, without the machine the wave ran on, and shows a wave of an account while it runs.
It lies in `hosted/`, runs on [Convex](https://docs.convex.dev), and is no part of the `dop-yard` package.
[ADR-0002](../adr/0002-hosted-yard.md) says what it may store and show.
It shows a public demo to everyone, and to somebody who signs in the waves of their own [account](#accounts).

## From a wave to the page

```mermaid
flowchart LR
    W["an ended wave"] --> E["dop-yard --export<br/>allowlist"]
    E --> S["npm run store<br/>internal mutations"]
    S --> D[("waves, lanes,<br/>attempts, details")]
    D --> Q["waves:show<br/>public query"]
    Q --> R["waveAt<br/>the wave at a moment"]
    R --> P["the page"]
```

- `dop-yard --export` prints the [recording](cli.md#the-recording) of an ended wave.
- `npm run store` sends it in parts to `recordings:store` and `recordings:append`, which check it and write it to the tables; a recording of the same wave replaces the earlier one once its last part arrived, so a store that fails on the way leaves the earlier one visible; storing it again drops the unfinished version.
- `waves:show` returns one recording: the wave that `run_id` names, else the one that started last; a [running wave](#running-waves) comes without its attempts.
- `waves:list` returns the stored waves, the latest first and at most `20`, without their content.
- `waves:attempts` returns the attempts of one lane of a wave, and `waves:pulse` when the last change or sign of life of a followed one arrived.
- All of them read the waves of the signed-in account, and the public ones for everybody else.
- `waves:detail` returns what one attempt read and wrote, when the page opens it.
- `waveAt` in `web/replay.ts` works out what the wave looked like at a moment, without anything that happened later.

## The page

- **Account:** `Sign in` or `Sign out`; signed in, the page shows the account's waves and how much of its quota they take, or the demo and a hint while it has none.
- **Choice:** with more than one stored wave, or in an account, a list of them with start, workflow and status; choosing one puts it into the address.
- **Source line:** `Demo data` for a simulated wave or `Recording` for one that ran, and how much faster than the wave the page plays it; `Running` or `Quiet` for a wave without an end.
- **Summary:** what the wave does or how it ended, the lanes that landed, the elapsed time or the duration, and the cost.
- **Lanes:** one row per lane with its state, time, cost and last loop; a stopped lane stands first, and a parked one shows its reason; the last row holds the wave's own steps.
- **Attempt:** its start, duration, tokens, cost and findings, and three tabs: Input (the prompt or command), Output (error, exit code, declared outputs) and Session.
- **Train graph:** each lane as a line through the workflow's steps over time, as in the [live view](view.md).
- **Replay bar:** pause, play, replay, and a slider over the wave's time; for a running wave `Now` and the slider.

Pressing a lane follows it: the graph dims the others and the row lists the lane's attempts.
Pressing an attempt opens it, over the whole page on a phone and under the graph on a desktop.
While the attempt still runs in the replay, only its input shows.
`Esc` closes the attempt, then lets the lane go.
A recording without content shows the attempt's metadata and says that the rest is missing.

A replay takes two minutes; a wave shorter than that plays at its own pace.
It starts when the page opens, except in an account, where the ended wave shows first.
When another wave takes the place of the one on the page, that wave starts the same way.
The replay stands still while the page is hidden or shows another view, and one that would start then waits until the flow view is visible.
Under `900` px the lanes stand above the graph and the page scrolls; from there on the graph fills the left side.

| Parameter | Shows |
|---|---|
| `?wave=<run id>` | that wave instead of the latest |
| `?at=<share>` | the wave paused at a share of its time between `0` and `1`; of a running wave, of its time up to now |
| `?at=end` | the ended wave, or the present of a running one |

## Set up

The commands run in `hosted/` and need Node 22 or later and a Convex account.

```bash
npm install
npx convex dev --once                       # creates your development deployment, and stops at the unset variables
npx convex env set WORKOS_CLIENT_ID none
npx convex env set WORKOS_ISSUER none
npx convex env set YARD_ACCOUNTS nobody
npx convex env set YARD_OPERATOR nobody
npx convex env set WORKOS_API_KEY none
npx convex dev --once                       # updates it
npm test && npm run typecheck               # need no deployment
```

`npx convex dev` writes the deployment's address to `hosted/.env.local`, which git ignores.

| Variable | Read from | Meaning |
|---|---|---|
| `CONVEX_URL` | the environment, else `hosted/.env.local` | the deployment the page asks; the build needs it |
| `SENTRY_DSN` | the environment, else `.env.local` of the repository | where the page reports its errors; without it the page reports nowhere |

Both end up in the published script: a visitor can read the DSN, which only lets them send events.

The deployment itself holds four variables, which `npx convex env set` writes, with `--prod` for production:

| Variable | Value |
|---|---|
| `WORKOS_CLIENT_ID` | the WorkOS client that signs people in, or `none` for a yard without accounts |
| `WORKOS_ISSUER` | `issuer` from `https://api.workos.com/user_management/<client id>/.well-known/openid-configuration`, or `none`; it names the default application of the WorkOS environment, which can be another client |
| `YARD_ACCOUNTS` | `everyone`, or the WorkOS user ids that may keep waves, separated by commas |
| `YARD_OPERATOR` | the WorkOS user id with the operator's quota, or `nobody` |
| `WORKOS_API_KEY` | the secret key of the WorkOS environment, to post to X ([retros and posts](#retros-and-posts)), or `none` |

None has a default: Convex refuses a deployment that lacks one.

## Store a public recording

```bash
dop-yard <wave> --export > recording.json   # read it before you store it
npm run store -- recording.json
npx convex run recordings:remove '{"run_id": "<wave>"}'
```

Add `--prod` to `store`, or to `convex run`, to reach the production deployment.
[`--details`](cli.md#the-content-of-attempts) adds prompts, outputs and sessions to the recording, for a wave that may be public.
`demo/recording.json` holds the demo data, which `tests/simulated_wave.py` writes from a wave that never ran.

## Publish

```bash
npm run build                               # writes dist/ for CONVEX_URL
npx @convex-dev/static-hosting upload --dist ./dist --no-spa
```

The build bundles the page with esbuild and puts a content hash into every file name but `index.html`, because the static hosting component lets browsers keep a file without one for hours.
The page takes its fonts and colour tokens from `src/dop_yard/static/app.css`.

`npm run deploy` publishes to production: it deploys the functions, builds the page for the production deployment and uploads it.

## Accounts

An account keeps waves that only it can read ([ADR-0003](../adr/0003-accounts.md)).
[`dop-yard login`, `push`, `follow`, `remove` and `logout`](cli.md#an-account-at-a-hosted-yard) use it from the command line.

```mermaid
sequenceDiagram
    participant D as dop-yard
    participant W as WorkOS
    participant C as Convex
    participant P as the page
    D->>W: login: a code to confirm in a browser
    W-->>D: access token
    D->>C: push: recordings:push with the token
    C->>C: signature, YARD_ACCOUNTS, quota
    P->>W: sign in
    W-->>P: access token
    P->>C: waves:show with the token
    C-->>P: the waves of that account
```

| Limit | An account | The operator | All accounts but the operator's |
|---|---|---|---|
| kept at once | `10 MB` | `200 MB` | `200 MB` |
| sent in a calendar month (UTC) | `15 MB` | `150 MB` | `60 MB` |
| waves | `500` | `500` | |
| one wave | `10 MB` | `14 MB` | |

The sizes are Convex's: about twice the JSON, because every index counts as a copy.
The content of a followed wave stops `2 MB` short of what one wave may take, at `8 MB` for an account and `12 MB` for the operator, so its lanes, attempts and end still arrive.
`convex/limits.ts` holds them and says how they fit into Convex's Free plan.
When a new wave is complete and the account is over its quota, its oldest waves go.
A wave over a limit is refused, and the version sent before stays.

To turn accounts on:

1. In WorkOS, turn on AuthKit and CLI Auth, and add the page's address (`https://<name>.convex.site/`) as a redirect URI and as a sign-out redirect; add `https://<name>.convex.site` to the allowed web origins (CORS) of the application, else the browser may not read the answer of WorkOS and the sign-in fails on the way back.
2. Set `WORKOS_CLIENT_ID` and `WORKOS_ISSUER` on the deployment, and leave `YARD_ACCOUNTS` and `YARD_OPERATOR` at `nobody`; then [publish](#publish).
3. Run `dop-yard login`, which names your user id, and set both variables to it.

Before `YARD_ACCOUNTS` becomes `everyone`, read [what that needs](../adr/0003-accounts.md#before-a-yard-opens-to-everyone).
Until then turn sign-up off in the authentication section of the WorkOS dashboard once your own account exists, because the page offers the sign-in to every visitor.

## Running waves

[`dop-yard follow`](cli.md#following-running-waves) sends a wave while it runs ([ADR-0005](../adr/0005-follow.md)), and the page shows it as it stands ([ADR-0006](../adr/0006-running-waves.md)).
While nothing of the wave changes, `follow` sends a sign of life, so a long step reads as running ([ADR-0007](../adr/0007-sign-of-life.md)).
A `follow` sends to the yard it started with alone ([ADR-0009](../adr/0009-one-yard.md)).

```mermaid
sequenceDiagram
    participant D as dop-yard follow
    participant C as Convex
    D->>C: recordings:unfinished
    D->>C: waves:list
    D->>C: recordings:held, the wave's run id
    C-->>D: what the account holds of it
    D->>C: recordings:change, the workflow and the running wave
    D->>C: recordings:change, new and changed rows
    D->>C: recordings:alive, while nothing changes
    D->>C: recordings:change, the ended wave
```

| Function | Takes | Does |
|---|---|---|
| `recordings:change` | `run_id`, `lanes`, `gone`, `attempts`, `details`, and `head` (source and workflow) or `wave` when they differ | adds or replaces rows by the lane's key and the attempt's lane, flow, step and start, and drops the lanes of `gone` |
| `recordings:alive` | `run_id` | notes on the wave's tally that a sign of life arrived; does nothing for a wave that the account does not hold |
| `recordings:held` | `run_id` | the wave, its workflow, lanes and attempts, and which attempts' content arrived; `null` when the account holds none |
| `recordings:unfinished` | nothing | the run ids of the account's waves without an end, among the `20` latest |
| `waves:list` | nothing | the account's `20` latest waves with their status, as the page offers them |

- Each takes the account from the token, one that the yard admits, as `push` does; `change` refuses a wave that the account does not hold, unless it brings `head` and `wave`, which make one.
- `follow` asks `recordings:unfinished` and `waves:list` when it starts and when the account changes: it looks again at the waves without an end, and at the `interrupted` and `failed` ones, which `dop resume` takes further.
- Of a wave that started before `follow` did and that no scheduler runs, it sends something only when the yard holds it with the same start.
- A change that brings nothing is refused.
- A sign of life reads and writes the wave's tally alone, takes the account from the token as `change` does, counts the tally it writes anew as sent and keeps nothing more.
- A wave of `8` hours sends at most `480` signs, about `0.34 MB` of the account's month; `convex/limits.ts` states it.
- The tally of a wave that was followed before the yard took signs names no account yet, so a sign reaches it from the wave's next change on.
- A change is one transaction: a row that belongs to no lane, a content without its attempt, or a limit that is passed refuses all of it.
- A change that adds content is refused from `2 MB` short of [the wave's size](#accounts), and the same rows without content are taken.
- Rows that find no room beside the stored content, as in a followed wave that `push` filled, take its place: the yard drops as much content as they need, and those attempts show their metadata only.
- Every row counts as sent each time it comes, and as kept by what it adds to the row it replaces.
- A change that brings `wave` or `head`, or the wave's first content, writes the wave with its workflow anew, and all of it counts as sent.
- An attempt that runs again, as after a resume, loses its content.
- The table `tallies` holds what a followed wave counts and when its last change or sign of life arrived, so a change of rows alone leaves the wave with its workflow as it is.
- The same limits hold as for `push`, and a full account drops its oldest waves.

### On the page

- A running wave of the account opens at the present moment, and new steps, landings and parked lanes show without a reload.
- The source line says `Running`; the headline names what runs and what stopped.
- The elapsed time of the wave, its lanes and its open attempts moves with the clock of the visitor's device.
- A step that changes nothing for longer reads `Running` as long as the signs of life of `follow` arrive.
- When neither a change nor a sign of life arrived for `5` minutes, the source line says `Quiet`, the headline says since when, and the times stand at that moment: `follow` stopped, lost the network, was refused, or is older than the sign of life and waits out a long step.
- A lane that runs counts the tokens and cost of its ended attempts.
- The slider goes back to any moment up to now, which shows nothing that happened later, and `Now` returns to the present with one press.
- When the wave ends, the open page shows its end summary; a visitor who looks back stays there, and `Now` leads to the end.
- The page stays on a running wave it opened, also when a later one starts; the list of waves leads to that one.
- No control answers a parked lane or changes a run.

```mermaid
flowchart LR
    C["a change arrives"] --> A["waves:attempts<br/>of the lane it touched"]
    C --> P["waves:pulse"]
    G["a sign of life arrives"] --> P
    C -->|"a lane or the wave differs"| S["waves:show<br/>wave and lanes"]
    A --> W["waveAt<br/>up to the present"]
    P --> W
    S --> W
```

The page reads a running wave in parts, so a change of one attempt does not read the whole wave again; `convex/limits.ts` states what it reads.
A sign of life makes it read two documents anew: the tally, and the account's row that `access:me` reads.
It asks for no content of an attempt that still runs.
The open pane of an ended attempt without content keeps its text while the page asks for the content again, and shows it once it arrived.

## Retros and posts

The page has three views: **Flow** shows the waves, **Retros** and **Posts** hold what they taught and what to say about it ([ADR-0004](../adr/0004-posts.md)).
`?view=retros` and `?view=posts` open one of them.

- **Retros:** every kept evaluation with its figures, per task and against the one before, and its learnings.
  A learning can be edited and turned into a draft.
- **Posts:** the drafts with the length X counts.
  **Copy** takes the text to post by hand, **Mark as posted** keeps its key taken, and **Send to X** shows only on a yard that can post.

The operator of the yard sees their own.
Everybody else sees invented retros and posts, marked as demo data: they live in the page, a reload restores them, and nothing is saved or sent.

To set up posting:

1. Create an app at the X developer console with OAuth 2.0 and buy API credits.
2. In the WorkOS dashboard under Pipes, set up the `x-com` provider with that app's client id and secret and the scopes `tweet.read tweet.write users.read offline.access`.
3. Set the Convex variable `WORKOS_API_KEY`.
4. Run `npx convex run --prod posts:connect` in `hosted/`, open the address and authorise the account that is to post.

With `WORKOS_API_KEY` set to `none`, the yard keeps drafts and sends none.

## Error reports

`web/errors.ts` starts Sentry when the build knows a `SENTRY_DSN`.
It turns off every category of data the SDK collects beside the error (user data, cookies, headers, bodies, query parameters), and leaves out breadcrumbs, session tracking and the visitor's locale and time zone.
The page's Content-Security-Policy lets it connect to its deployment, to `api.workos.com` and to the host of the DSN only.
