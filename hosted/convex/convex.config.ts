import staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineApp } from "convex/server";
import { v } from "convex/values";

// The hosted page owns the root; an HTTP route of the app itself would live under /api.
const app = defineApp({
  httpPrefix: "/api",
  // Who may keep waves here (ADR-0003). None has a default: a deployment that lacks one is refused.
  env: {
    WORKOS_CLIENT_ID: v.string(), // the WorkOS client that signs people in, or `none`
    WORKOS_ISSUER: v.string(), // who its tokens say made them: `issuer` of its OpenID configuration, or `none`
    YARD_ACCOUNTS: v.string(), // `everyone`, or the WorkOS user ids that may, separated by commas
    YARD_OPERATOR: v.string(), // the user id of the operator, who has the larger quota, or `nobody`
  },
});
app.use(staticHosting, { httpPrefix: "/" });

export default app;
