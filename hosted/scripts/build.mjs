// Builds the hosted page into dist/: the script and the style with a content hash in their names, so
// a deployment may cache them for good, and index.html naming them. Reads CONVEX_URL (or the
// VITE_CONVEX_URL that the static hosting CLI sets) and SENTRY_DSN from the environment, else from
// hosted/.env.local and .env.local of the repository. SENTRY_DSN may be missing. WORKOS_CLIENT_ID, which
// makes it the page of a private yard, comes from the environment only: scripts/private.mjs sets it.

import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { policy, tokens } from "./page.mjs";

const hosted = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const local = resolve(hosted, "../src/dop_yard/static");
const dist = resolve(hosted, "dist");
const workos = process.env.WORKOS_CLIENT_ID ?? "";

for (const file of [resolve(hosted, ".env.local"), resolve(hosted, "../.env.local")]) {
  try {
    process.loadEnvFile(file); // a variable that is already set stays
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
const convex = process.env.VITE_CONVEX_URL || process.env.CONVEX_URL;
if (!convex) throw new Error("no CONVEX_URL: run `npx convex dev --once` in hosted/ first, or set it");
const dsn = process.env.SENTRY_DSN ?? "";
const release = `dop-yard-hosted@${execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: hosted }).toString().trim()}`;

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
const css = tokens(await readFile(resolve(local, "app.css"), "utf8")) + (await readFile(resolve(hosted, "web/page.css"), "utf8"));
const { metafile } = await build({
  absWorkingDir: hosted,
  entryPoints: { app: "web/main.ts", page: "virtual:page.css" },
  plugins: [
    {
      name: "page-css",
      setup(b) {
        b.onResolve({ filter: /^virtual:page\.css$/ }, () => ({ path: "page.css", namespace: "page" }));
        b.onLoad({ filter: /.*/, namespace: "page" }, () => ({ contents: css, loader: "css", resolveDir: local }));
      },
    },
  ],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  outdir: "dist",
  entryNames: "[name]-[hash]",
  assetNames: "[name]-[hash]",
  loader: { ".woff2": "file" },
  define: {
    CONVEX_URL: JSON.stringify(convex),
    SENTRY_DSN: JSON.stringify(dsn),
    RELEASE: JSON.stringify(release),
    WORKOS_CLIENT_ID: JSON.stringify(workos),
  },
  metafile: true,
  logLevel: "warning",
});
const outputs = Object.keys(metafile.outputs).map((path) => path.replace(/^dist\//, ""));
const named = (pattern) => {
  const found = outputs.find((path) => pattern.test(path));
  if (!found) throw new Error(`the build wrote no ${pattern}`);
  return `/${found}`;
};
const page = (await readFile(resolve(hosted, "web/index.html"), "utf8"))
  .replace("%CSP%", policy(convex, dsn, workos))
  .replace("%CSS%", named(/^page-.*\.css$/))
  .replace("%JS%", named(/^app-.*\.js$/));
await writeFile(resolve(dist, "index.html"), page);
await copyFile(resolve(local, "fonts/OFL.txt"), resolve(dist, "OFL.txt"));
const size = Math.round(Object.values(metafile.outputs).reduce((all, { bytes }) => all + bytes, 0) / 1024);
console.log(`dist/: ${outputs.length + 2} files, ${size} KiB; Convex ${convex}; Sentry ${dsn ? "on" : "off, no SENTRY_DSN"}; ${workos ? "private, sign-in with WorkOS" : "no sign-in"}`);
