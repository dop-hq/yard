import staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineApp } from "convex/server";

// The hosted page owns the root; an HTTP route of the app itself would live under /api.
const app = defineApp({ httpPrefix: "/api" });
app.use(staticHosting, { httpPrefix: "/" });

export default app;
