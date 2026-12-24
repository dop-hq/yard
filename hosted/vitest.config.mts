import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    css: true, // else a stylesheet imports as an empty text
    env: { YARD_READERS: "everyone", WORKOS_CLIENT_ID: "none" }, // a public yard, unless a test says otherwise
    include: ["tests/**/*.test.{ts,mjs}"],
    server: { deps: { inline: ["convex-test"] } },
  },
});
