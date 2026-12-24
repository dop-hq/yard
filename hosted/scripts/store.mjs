// Stores a recording: `npm run store -- <recording.json> [--prod]`. Takes `-` for standard input.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parts } from "./parts.mjs";

const [file, ...flags] = process.argv.slice(2);
if (!file || flags.some((flag) => flag !== "--prod")) {
  console.error("usage: npm run store -- <recording.json> [--prod]");
  process.exit(2);
}
const convex = fileURLToPath(new URL("../node_modules/.bin/convex", import.meta.url));
const recording = JSON.parse(readFileSync(file === "-" ? 0 : resolve(process.env.INIT_CWD ?? ".", file), "utf8"));
const calls = parts(recording);
for (const [i, { call, args }] of calls.entries()) {
  try {
    execFileSync(convex, ["run", ...flags, call, JSON.stringify(args)], { stdio: ["ignore", "ignore", "inherit"] });
  } catch {
    console.error(`part ${i + 1}/${calls.length} failed; the page keeps the version it showed before, so store it again`);
    process.exit(1);
  }
  console.log(`${i + 1}/${calls.length} ${call}`);
}
console.log(`stored ${recording.wave.run_id}: ${recording.lanes.length} lanes, ${recording.attempts.length} attempts, ` +
  `${recording.details?.length ?? 0} with content`);
