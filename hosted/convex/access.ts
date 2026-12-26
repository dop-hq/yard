import { ConvexError, v } from "convex/values";
import { env, type MutationCtx, type QueryCtx, query } from "./_generated/server";
import { ACCOUNT, OPERATOR } from "./limits";

// Whose waves a visitor reads and writes (ADR-0003): an account its own, everybody else the public
// ones, which have no owner. The owner always comes from the token, never from an argument.

type Ctx = QueryCtx | MutationCtx;

/** The WorkOS user id of whoever calls, admitted or not. A token made for another application of the
 * same WorkOS environment counts as none. */
export async function signedIn(ctx: Ctx): Promise<string | null> {
  const identity = await ctx.auth.getUserIdentity();
  return identity?.client_id === env.WORKOS_CLIENT_ID ? identity.subject || null : null;
}

const admitted = (user: string): boolean =>
  env.YARD_ACCOUNTS === "everyone" || (env.YARD_ACCOUNTS ?? "").split(",").some((id) => id.trim() === user);

export const isOperator = (user: string): boolean => user === env.YARD_OPERATOR;

/** The account whose waves this visitor reads; undefined stands for the public ones. */
export async function reader(ctx: Ctx): Promise<string | undefined> {
  const user = await signedIn(ctx);
  return user !== null && admitted(user) ? user : undefined;
}

/** The account that sends a wave, or asks what of one arrived. */
export async function writer(ctx: Ctx): Promise<string> {
  const user = await signedIn(ctx);
  if (user === null) throw new ConvexError("sign in first");
  if (!admitted(user)) throw new ConvexError(`this yard does not take waves of your account yet; its id is ${user}`);
  return user;
}

/**
 * The WorkOS client to sign in with, for the page and the command line; null without a sign-in.
 * `open` says whether everyone may keep waves here, so `dop-yard login` can say so before the sign-in.
 */
export const client = query({
  args: {},
  returns: v.union(v.object({ id: v.string(), open: v.boolean() }), v.null()),
  handler: async () => {
    if (env.WORKOS_CLIENT_ID === "none") return null;
    return { id: env.WORKOS_CLIENT_ID, open: env.YARD_ACCOUNTS === "everyone" };
  },
});

/** The visitor's own account: null when they are not signed in. */
export const me = query({
  args: {},
  returns: v.union(
    v.object({ user: v.string(), admitted: v.boolean(), stored: v.number(), quota: v.number() }),
    v.null(),
  ),
  handler: async (ctx) => {
    const user = await signedIn(ctx);
    if (user === null) return null;
    const account = await ctx.db
      .query("accounts")
      .withIndex("by_user", (q) => q.eq("user", user))
      .unique();
    const { stored } = isOperator(user) ? OPERATOR : ACCOUNT;
    return { user, admitted: admitted(user), stored: account?.stored ?? 0, quota: stored };
  },
});
