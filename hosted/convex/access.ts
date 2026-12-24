import { ConvexError, v } from "convex/values";
import { env, type QueryCtx, query } from "./_generated/server";

// Who may read this yard (ADR-0003). Every public query but `me` calls `admit` before it reads.

async function reader(ctx: QueryCtx): Promise<{ admitted: boolean; user: string | null }> {
  const user = (await ctx.auth.getUserIdentity())?.subject ?? null;
  if (env.YARD_READERS === "everyone") return { admitted: true, user };
  const readers = (env.YARD_READERS ?? "").split(",").map((id) => id.trim());
  return { admitted: user !== null && user !== "" && readers.includes(user), user };
}

/** Refuse a visitor who may not read this yard. */
export async function admit(ctx: QueryCtx): Promise<void> {
  if (!(await reader(ctx)).admitted) throw new ConvexError("this yard is private");
}

/** Whether the visitor may read, and the id they are signed in with, for the operator to admit. */
export const me = query({
  args: {},
  returns: v.object({ admitted: v.boolean(), user: v.union(v.string(), v.null()) }),
  handler: reader,
});
