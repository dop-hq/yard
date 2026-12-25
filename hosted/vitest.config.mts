import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    css: true, // else a stylesheet imports as an empty text
    env: { WORKOS_CLIENT_ID: "client_1", YARD_ACCOUNTS: "everyone", YARD_OPERATOR: "user_operator", WORKOS_API_KEY: "sk_test" },
    include: ["tests/**/*.test.ts"],
    server: { deps: { inline: ["convex-test"] } },
  },
});
