import { createClient, LoginRequiredError } from "@workos-inc/authkit-js";
import type { ConvexClient } from "convex/browser";
import { report } from "./errors";

// Signs a visitor in with WorkOS AuthKit (ADR-0003). Convex checks the token and answers with the waves
// of its account; the page only carries it there.

type AuthKit = Awaited<ReturnType<typeof createClient>>;
const RETRIES = 4;

/** The parameters of the page's address that a sign-in brings back; `state` is a visitor's input. */
export function keptSearch(state: unknown): string {
  const search = (state as { search?: unknown } | null | undefined)?.search;
  const asked = new URLSearchParams(typeof search === "string" ? search : "");
  const kept = new URLSearchParams();
  for (const name of ["wave", "at"]) {
    const value = asked.get(name);
    if (value !== null) kept.set(name, value);
  }
  return kept.size ? `?${kept}` : "";
}

const RETRO = "retro.html";

/** Where a sign-in ends. WorkOS always comes back to `/`; `state` may name the one other page. */
export function landing(state: unknown): string {
  return (state as { page?: unknown } | null | undefined)?.page === "retro" ? `/${RETRO}` : `/${keptSearch(state)}`;
}

/** The visitor's session, taken up again or completed when the page comes back from WorkOS. */
export const session = (clientId: string): Promise<AuthKit> =>
  createClient(clientId, {
    redirectUri: `${location.origin}/`,
    // WorkOS can set its session cookie for a domain of ours only, and a yard on convex.site has none;
    // so the refresh token stays in the browser's storage, else every reload would sign the visitor out
    devMode: true,
    onRedirectCallback: ({ state }) => {
      const to = landing(state);
      if (to.startsWith(`/${RETRO}`)) location.replace(to);
      else history.replaceState(null, "", to);
    },
  });

const SIGNED_IN = "dop-yard:signed-in";

/** Whether WorkOS has just sent the visitor back. */
export const returning = (): boolean => new URLSearchParams(location.search).has("code");

/** Whether to ask WorkOS for a session before the page shows anything: somebody signed in here
 * before, or comes back from WorkOS. Everybody else gets the demo without a request to WorkOS. */
export function expected(): boolean {
  if (returning()) return true;
  try {
    return localStorage.getItem(SIGNED_IN) !== null;
  } catch {
    return false; // a browser may refuse its storage; the demo needs none
  }
}

export function remember(signedIn: boolean): void {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN, "1");
    else localStorage.removeItem(SIGNED_IN);
  } catch {
    // then the next visit starts without a sign-in
  }
}

export const signIn = (authkit: AuthKit, page?: "retro"): Promise<void> =>
  authkit.signIn({ state: { search: location.search, page } });

/** Hand the session's access token to Convex, and a fresh one whenever Convex asks. */
export function authenticate(client: ConvexClient, authkit: AuthKit): void {
  client.setAuth(async ({ forceRefreshToken }) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await authkit.getAccessToken({ forceRefresh: forceRefreshToken });
      } catch (error) {
        if (error instanceof LoginRequiredError) return null;
        if (attempt === RETRIES) {
          report(error);
          return null;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt)); // the phone may be offline
      }
    }
  });
}
