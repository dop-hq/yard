// Runs a command against the private yard that hosted/.env.private.local names, and refuses when its
// production deployment is not closed (ADR-0003):
//   npm run private -- readers <WorkOS user ids, separated by commas>
//   npm run private -- deploy
//   npm run private -- store <recording.json>
//   npm run private -- follow [wave] [options of dop-yard]
// `readers` closes a new deployment, or changes who may read. `follow` waits until the wave has ended, exports it and stores it.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { named, openness, privateEnvironment } from "./target.mjs";

const PAUSE_MS = 60_000;
const hosted = fileURLToPath(new URL("..", import.meta.url));
const asked = process.env.INIT_CWD ?? process.cwd();
const [command, ...rest] = process.argv.slice(2);

function stop(text, code = 1) {
  console.error(text);
  process.exit(code);
}

function environment() {
  try {
    return privateEnvironment(process.env, readFileSync(resolve(hosted, ".env.private.local"), "utf8"));
  } catch (error) {
    return stop(error.code === "ENOENT" ? "no hosted/.env.private.local; docs/reference/hosted.md shows how to set it up" : error.message);
  }
}

const one = ["readers", "store"].includes(command);
if (!["readers", "deploy", "store", "follow"].includes(command) || (one && rest.length !== 1)) {
  stop("usage: npm run private -- readers <ids> | deploy | store <recording.json> | follow [wave] [options of dop-yard]", 2);
}
if (command === "readers" && !named(rest[0])) stop("name the readers by their WorkOS user ids; `everyone` would open the yard", 2);
const env = environment();
const convex = resolve(hosted, "node_modules/.bin/convex");
const variable = (name) => {
  const { status, stdout } = spawnSync(convex, ["env", "get", name, "--prod"], { cwd: hosted, env, encoding: "utf8" });
  return status === 0 ? stdout.trim() : "";
};
const readers = variable("YARD_READERS");
const open =
  command === "readers" && readers !== "everyone" // it closes the deployment itself
    ? null
    : openness(readers, variable("WORKOS_CLIENT_ID"), env.WORKOS_CLIENT_ID);
if (open) stop(`refused, the production deployment of ${env.CONVEX_DEPLOYMENT} is no private yard: ${open}`);
console.log(`private yard: production of ${env.CONVEX_DEPLOYMENT}`);

const set = (name, value) =>
  execFileSync(convex, ["env", "set", name, value, "--prod"], { cwd: hosted, env, stdio: "inherit" });

const store = (file, input) =>
  execFileSync(process.execPath, [resolve(hosted, "scripts/store.mjs"), file, "--prod"], {
    cwd: hosted,
    env: { ...env, INIT_CWD: asked },
    input,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
  });

/** The recording of the wave once it has ended. */
async function ended(options) {
  const project = resolve(hosted, "..");
  for (let waited = false; ; waited = true) {
    const { status, stdout, stderr } = spawnSync(
      "uv",
      ["run", "--quiet", "--project", project, "dop-yard", ...options, "--export"],
      { cwd: asked, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, env: { ...process.env, COLUMNS: "500" } },
    );
    if (status === 0) {
      process.stderr.write(stderr);
      return stdout;
    }
    if (!/still runs/.test(stderr ?? "")) return stop(stderr || "dop-yard did not start");
    if (!waited) console.log("the wave still runs; it is stored once it has ended");
    await sleep(PAUSE_MS);
  }
}

try {
  if (command === "readers") {
    set("YARD_READERS", rest[0]);
    set("WORKOS_CLIENT_ID", env.WORKOS_CLIENT_ID);
  } else if (command === "deploy") execFileSync("npm", ["run", "deploy"], { cwd: hosted, env, stdio: "inherit" });
  else if (command === "store") store(rest[0]);
  else store("-", await ended(rest));
} catch {
  process.exit(1); // the command said why
}
