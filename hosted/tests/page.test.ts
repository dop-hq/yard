import { expect, test } from "vitest";
import appCss from "../../src/dop_yard/static/app.css?raw";
import { policy, tokens } from "../scripts/page.mjs";
import html from "../web/index.html?raw";
import pageCss from "../web/page.css?raw";
import retroCss from "../web/retro.css?raw";
import retroHtml from "../web/retro.html?raw";

test("the page takes fonts and tokens from the local view", () => {
  const css = tokens(appCss);
  expect(css.match(/@font-face/g)).toHaveLength(3);
  const defined = new Set(css.match(/--[\w-]+(?=:)/g));
  const used = new Set(pageCss.match(/(?<=var\()--[\w-]+/g));
  expect([...used].filter((token) => !defined.has(token))).toEqual([]);
});

test("the policy names the deployment, and Sentry only with a DSN", () => {
  const convex = "https://some-animal-1.convex.cloud";
  expect(policy(convex, "")).toContain("connect-src https://some-animal-1.convex.cloud wss://some-animal-1.convex.cloud https://api.workos.com;");
  expect(policy(convex, "https://key@o1.ingest.sentry.io/2")).toContain("https://o1.ingest.sentry.io ");
  expect(policy(convex, "https://key@o1.ingest.sentry.io/2")).not.toContain("key");
});

test("the page loads nothing from another host and holds no inline script or style", () => {
  expect(html.match(/(?:src|href)="https?:[^"]*"/g)).toEqual(['href="https://github.com/dop-hq/yard"']);
  expect(html).not.toMatch(/<style|style="|<script(?![^>]*src=)/);
});

test("the retro page takes the same tokens, holds nothing inline and asks not to be indexed", () => {
  const defined = new Set(tokens(appCss).match(/--[\w-]+(?=:)/g));
  expect([...new Set(retroCss.match(/(?<=var\()--[\w-]+/g))].filter((token) => !defined.has(token))).toEqual([]);
  expect(retroHtml).not.toMatch(/<style|style="|<script(?![^>]*src=)/);
  expect(retroHtml).toContain('name="robots" content="noindex"');
});
