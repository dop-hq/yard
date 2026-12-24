# The hosted yard

The hosted yard is a web page that replays the recording of a wave on a phone or a desktop, without the machine the wave ran on.
It lies in `hosted/`, runs on [Convex](https://docs.convex.dev), and is no part of the `dop-yard` package.
[ADR-0002](../adr/0002-hosted-yard.md) says what it may store and show.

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
- `waves:detail` returns what one attempt read and wrote, when the page opens it.
- `waveAt` in `web/replay.ts` works out what the wave looked like at a moment, without anything that happened later.

## The page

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
It starts when the page opens and stands still while the page is hidden.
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
npx convex dev --once                       # creates or updates your development deployment
npm test && npm run typecheck               # need no deployment
```

`npx convex dev` writes the deployment's address to `hosted/.env.local`, which git ignores.

| Variable | Read from | Meaning |
|---|---|---|
| `CONVEX_URL` | the environment, else `hosted/.env.local` | the deployment the page asks; the build needs it |
| `SENTRY_DSN` | the environment, else `.env.local` of the repository | where the page reports its errors; without it the page reports nowhere |

Both end up in the published script: a visitor can read the DSN, which only lets them send events.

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

## Error reports

`web/errors.ts` starts Sentry when the build knows a `SENTRY_DSN`.
It turns off every category of data the SDK collects beside the error (user data, cookies, headers, bodies, query parameters), and leaves out breadcrumbs, session tracking and the visitor's locale and time zone.
The page's Content-Security-Policy lets it connect to its deployment and to the host of the DSN only.
