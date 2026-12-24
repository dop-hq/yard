# The hosted yard

The hosted yard is a web page that replays the recording of a wave on a phone or a desktop, without the machine the wave ran on.
It lies in `hosted/`, runs on [Convex](https://docs.convex.dev), and is no part of the `dop-yard` package.
[ADR-0002](../adr/0002-hosted-yard.md) says what it may store and show.
A yard is public, or [private](#a-private-yard) behind a sign-in.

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
- `waves:show` returns one recording: the wave that `run_id` names, else the one that started last.
- `waves:list` returns the stored waves, the latest first and at most `50`, without their content.
- `waves:detail` returns what one attempt read and wrote, when the page opens it.
- `waveAt` in `web/replay.ts` works out what the wave looked like at a moment, without anything that happened later.

## The page

- **Choice:** with more than one stored wave, a list of them with start, workflow and status; choosing one puts it into the address.
- **Source line:** `Demo data` for a simulated wave or `Recording` for one that ran, and how much faster than the wave the page plays it.
- **Summary:** what the wave does or how it ended, the lanes that landed, the elapsed time or the duration, and the cost.
- **Lanes:** one row per lane with its state, time, cost and last loop; a stopped lane stands first, and a parked one shows its reason; the last row holds the wave's own steps.
- **Attempt:** its start, duration, tokens, cost and findings, and three tabs: Input (the prompt or command), Output (error, exit code, declared outputs) and Session.
- **Train graph:** each lane as a line through the workflow's steps over time, as in the [live view](view.md).
- **Replay bar:** pause, play, replay, and a slider over the wave's time.

Pressing a lane follows it: the graph dims the others and the row lists the lane's attempts.
Pressing an attempt opens it, over the whole page on a phone and under the graph on a desktop.
While the attempt still runs in the replay, only its input shows.
`Esc` closes the attempt, then lets the lane go.
A recording without content shows the attempt's metadata and says that the rest is missing.

A replay takes two minutes; a wave shorter than that plays at its own pace.
It starts when the page opens, except in a private yard, which shows the ended wave first, and stands still while the page is hidden.
Under `900` px the lanes stand above the graph and the page scrolls; from there on the graph fills the left side.

| Parameter | Shows |
|---|---|
| `?wave=<run id>` | that wave instead of the latest |
| `?at=<share>` | the wave paused at a share of its time between `0` and `1` |
| `?at=end` | the ended wave |

## Set up

The commands run in `hosted/` and need Node 22 or later and a Convex account.

```bash
npm install
npx convex dev --once                       # creates your development deployment, and stops at the unset variables
npx convex env set YARD_READERS everyone
npx convex env set WORKOS_CLIENT_ID none
npx convex dev --once                       # updates it
npm test && npm run typecheck               # need no deployment
```

`npx convex dev` writes the deployment's address to `hosted/.env.local`, which git ignores.

| Variable | Read from | Meaning |
|---|---|---|
| `CONVEX_URL` | the environment, else `hosted/.env.local` | the deployment the page asks; the build needs it |
| `SENTRY_DSN` | the environment, else `.env.local` of the repository | where the page reports its errors; without it the page reports nowhere |

Both end up in the published script: a visitor can read the DSN, which only lets them send events.

The deployment itself holds two variables, which `npx convex env set` writes, with `--prod` for production:

| Variable | Value |
|---|---|
| `YARD_READERS` | `everyone`, or the WorkOS user ids of the readers, separated by commas |
| `WORKOS_CLIENT_ID` | the WorkOS client that signs the readers in, or `none` |

Neither has a default: Convex refuses a deployment that lacks one.

## Store a recording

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

## A private yard

A private yard shows waves that are not public, to the readers it names ([ADR-0003](../adr/0003-private-yard.md)).
It is the same code in a Convex project of its own.

```mermaid
sequenceDiagram
    participant P as the page
    participant W as WorkOS
    participant C as Convex
    P->>W: sign in
    W-->>P: access token
    P->>C: waves:show with the token
    C->>C: signature, then YARD_READERS
    C-->>P: the wave, or "this yard is private"
```

1. Set `YARD_READERS` to `everyone` and `WORKOS_CLIENT_ID` to `none` on the production deployment of the public yard, so the commands below recognize and refuse it.
2. Create a Convex project for it, beside the one of the public yard, and note its development deployment and the address of its production deployment.
3. In WorkOS, turn AuthKit on, and add the page's address (`https://<name>.convex.site/`) as a redirect URI and as a sign-out redirect, and `https://<name>.convex.site` as an allowed origin.
4. Write `hosted/.env.private.local`, which git ignores:

    ```bash
    CONVEX_DEPLOYMENT=dev:<name of the development deployment>
    CONVEX_URL=https://<name>.convex.cloud
    WORKOS_CLIENT_ID=client_...
    ```

5. Close the production deployment, and deploy to it:

    ```bash
    npm run private -- readers nobody
    npm run private -- deploy
    ```

6. Open the page, sign in, and run `npm run private -- readers <id>` with the user id it names; the open page then shows the yard.

| Command | Does |
|---|---|
| `npm run private -- readers <ids>` | names the readers by their WorkOS user ids, separated by commas, in `YARD_READERS`, and sets `WORKOS_CLIENT_ID` |
| `npm run private -- deploy` | deploys the functions and the page |
| `npm run private -- store recording.json` | stores a recording |
| `npm run private -- follow [wave] [options]` | waits until the wave has ended, exports it with the options of `dop-yard`, and stores it |

Each command names its target and exits with `1` when the deployment is open to everyone, lacks a variable, names another WorkOS client than the file, or is the deployment of `hosted/.env.local`; `readers` sets the last two itself.
`follow` finds the runs as `dop-yard` does, from the folder the command starts in, so from elsewhere it needs `--runs-dir <path>`.
Without a wave it takes the one that runs now, and keeps to it when another one starts.
It looks once a minute, and stores the reasons of parked lanes that the export repeats without asking again.
A reader stays signed in on a device until they sign out; the page keeps the address's `wave` and `at` through the sign-in.

## Error reports

`web/errors.ts` starts Sentry when the build knows a `SENTRY_DSN`.
It turns off every category of data the SDK collects beside the error (user data, cookies, headers, bodies, query parameters), and leaves out breadcrumbs, session tracking and the visitor's locale and time zone.
The page's Content-Security-Policy lets it connect to its deployment and to the host of the DSN only; the page of a private yard also to `api.workos.com`.
