import staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineApp } from "convex/server";
import { v } from "convex/values";

// The hosted page owns the root; an HTTP route of the app itself would live under /api.
const app = defineApp({
  httpPrefix: "/api",
  // Who may read (ADR-0003). Neither has a default, so a deployment that does not say it is refused
  // instead of opening its waves to everyone.
  env: {
    YARD_READERS: v.string(), // `everyone`, or the WorkOS user ids of the readers, separated by commas
    WORKOS_CLIENT_ID: v.string(), // the WorkOS client that signs them in, or `none`
  },
});
app.use(staticHosting, { httpPrefix: "/" });

export default app;
