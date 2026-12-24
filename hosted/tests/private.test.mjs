// @vitest-environment node
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

// Runs scripts/private.mjs as a whole, with stand-ins for `convex`, `npm` and `uv` that write down how
// they were called and answer from files. A stand-in reaches no deployment.

let hosted;
const log = () => (existsSync(join(hosted, "log")) ? readFileSync(join(hosted, "log"), "utf8").trim().split("\n") : []);
const write = (name, text) => writeFileSync(join(hosted, name), text);

function standIn(path, body) {
  writeFileSync(
    join(hosted, path),
    `#!${process.execPath}
const fs = require("node:fs"), at = (name) => ${JSON.stringify(hosted)} + "/" + name, args = process.argv.slice(2);
const note = (what) => fs.appendFileSync(at("log"), what + " @" + process.env.CONVEX_DEPLOYMENT + "\\n");
${body}`,
  );
  chmodSync(join(hosted, path), 0o755);
}

/** Say what the deployment's variables are; null makes every look at them fail. */
const deployment = (variables) => write("variables.json", JSON.stringify(variables));

function run(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(hosted, "scripts/private.mjs"), ...args], {
    encoding: "utf8",
    env: {
      PATH: `${join(hosted, "bin")}${delimiter}${process.env.PATH}`,
      INIT_CWD: hosted,
      FOLLOW_PAUSE_MS: "10",
      CONVEX_DEPLOYMENT: "prod:public",
      CONVEX_DEPLOY_KEY: "public-key",
    },
  });
  return { status, text: stdout + stderr };
}

beforeEach(() => {
  hosted = join(mkdtempSync(join(tmpdir(), "yard-")), "hosted");
  for (const folder of ["bin", "node_modules/.bin"]) mkdirSync(join(hosted, folder), { recursive: true });
  cpSync(resolve("scripts"), join(hosted, "scripts"), { recursive: true });
  cpSync(resolve("demo/recording.json"), join(hosted, "recording.json"));
  standIn(
    "node_modules/.bin/convex",
    `const held = JSON.parse(fs.readFileSync(at("variables.json"), "utf8"));
if (process.env.CONVEX_DEPLOY_KEY) { console.error("a foreign key"); process.exit(9); }
if (!held) { console.error("not signed in"); process.exit(1); }
if (args[0] === "env" && args[1] === "list") console.log(Object.keys(held).join("\\n"));
else if (args[0] === "env" && args[1] === "get") console.log(held[args[2]]);
else if (args[0] === "env") {
  note(args.join(" "));
  fs.writeFileSync(at("variables.json"), JSON.stringify({ ...held, [args[2]]: args[3] }));
} else note(args.filter((arg) => !arg.startsWith("{")).join(" ") + " " + (JSON.parse(args.at(-1)).wave?.run_id ?? ""));`,
  );
  standIn("bin/npm", `note("npm " + args.join(" "));`);
  // the wave a runs at the first look; at the second it has ended, and b runs
  standIn(
    "bin/uv",
    `const looks = fs.existsSync(at("looks")) ? 1 : 0; fs.writeFileSync(at("looks"), "");
note("uv " + args.slice(args.indexOf("dop-yard")).join(" "));
const asked = args.find((arg) => arg === "a" || arg === "b") ?? (looks ? "b" : "a");
if (!looks || asked === "b") { console.error("Invalid value: wave " + asked + " still runs; export it"); process.exit(2); }
const recording = JSON.parse(fs.readFileSync(at("recording.json"), "utf8"));
console.log(JSON.stringify({ ...recording, wave: { ...recording.wave, run_id: asked } }));`,
  );
  write(".env.private.local", "CONVEX_DEPLOYMENT=dev:mine\nCONVEX_URL=https://mine.convex.cloud\nWORKOS_CLIENT_ID=client_1\n");
  write(".env.local", "CONVEX_DEPLOYMENT=dev:public\n");
  deployment({ YARD_READERS: "user_1", WORKOS_CLIENT_ID: "client_1" });
});
afterEach(() => rmSync(resolve(hosted, ".."), { recursive: true, force: true }));

test("a new deployment is closed first, then deployed to", () => {
  deployment({});
  expect(run("deploy")).toMatchObject({ status: 1, text: expect.stringContaining("YARD_READERS is not set") });
  expect(log()).toEqual([]);
  expect(run("readers", "nobody").status).toBe(0);
  expect(run("deploy").status).toBe(0);
  expect(log()).toEqual([
    "env set YARD_READERS nobody --prod @dev:mine",
    "env set WORKOS_CLIENT_ID client_1 --prod @dev:mine",
    "npm run deploy @dev:mine",
  ]);
});

test("a recording goes to the production of the private yard", () => {
  expect(run("store", "recording.json").status).toBe(0);
  expect(log()[0]).toMatch(/^run --prod recordings:store \S+ @dev:mine$/);
  expect(log().every((line) => line.startsWith("run --prod recordings:") && line.endsWith(" @dev:mine"))).toBe(true);
});

test.each([[[]], [["a"]]])("follow %j stores the wave it waited for, not one that started since", (wave) => {
  const { status, text } = run("follow", ...wave, "--runs-dir", "/runs");
  expect(text).toContain("the wave a still runs");
  expect(status).toBe(0);
  const calls = log();
  expect(calls[0]).toBe(`uv dop-yard ${wave.length ? "a " : ""}--runs-dir /runs --export @prod:public`);
  expect(calls[1]).toBe("uv dop-yard a --runs-dir /runs --export @prod:public");
  expect(calls[2]).toBe("run --prod recordings:store a @dev:mine");
});

test.each([[["readers", "nobody"]], [["deploy"]], [["store", "recording.json"]], [["follow"]]])(
  "%j leaves a public yard alone",
  (args) => {
    deployment({ YARD_READERS: "everyone", WORKOS_CLIENT_ID: "none" });
    expect(run(...args)).toMatchObject({ status: 1, text: expect.stringContaining("this yard is public") });
    deployment({}); // the public yard before it says so
    write(".env.private.local", "CONVEX_DEPLOYMENT=dev:public\nCONVEX_URL=x\nWORKOS_CLIENT_ID=client_1\n");
    expect(run(...args)).toMatchObject({ status: 1, text: expect.stringContaining("names the deployment of .env.local") });
    expect(log()).toEqual([]);
  },
);

test("a deployment that does not answer is left alone", () => {
  deployment(null);
  for (const args of [["readers", "nobody"], ["deploy"]]) {
    expect(run(...args)).toMatchObject({ status: 1, text: expect.stringContaining("nothing was done") });
  }
  expect(log()).toEqual([]);
});
