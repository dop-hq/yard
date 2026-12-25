import { ConvexClient } from "convex/browser";
import { api } from "../convex/_generated/api";
import { mount, state } from "./retro";
import { report, startErrorReporting } from "./errors";
import { authenticate, remember, session, signIn } from "./signin";

// The operator's retro page (ADR-0004): sign-in, then retro.ts draws it. The bundle holds no content.

declare const CONVEX_URL: string;
declare const SENTRY_DSN: string;
declare const RELEASE: string;

startErrorReporting(SENTRY_DSN, RELEASE);

const root = document.getElementById("desk") as HTMLElement;
const client = new ConvexClient(CONVEX_URL);

async function enter(): Promise<void> {
  const workos = await client.query(api.access.client, {});
  if (!workos) return state(root, "This yard has no sign-in.");
  const authkit = await session(workos.id);
  if (!authkit.getUser()) return state(root, "These are the operator's notes.", "Sign in", () => signIn(authkit, "retro"));
  remember(true);
  authenticate(client, authkit);
  const signOut = () => {
    remember(false);
    authkit.signOut({ returnTo: `${location.origin}/` });
  };
  let drawn = false;
  client.onUpdate(api.posts.list, {}, (posts) => {
    if (drawn) return;
    if (posts === null) return state(root, "Only the operator of this yard has retros here.", "Sign out", signOut);
    drawn = true;
    mount(root, client, signOut);
  }, report);
}

enter().catch((error) => {
  report(error);
  state(root, "The page could not be loaded. Reload to try again.");
});
