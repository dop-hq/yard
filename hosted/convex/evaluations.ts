import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { isOperator, signedIn } from "./access";
import { figureFields } from "./postFields";

// The operator's evaluations: named figures and what they taught (ADR-0004, X6). Only the operator
// reads or writes; the report they come from stays on the machine.

const MAX_LEARNINGS = 2000;
const SHOWN = 30;
const row = { owner: v.string(), name: v.string(), figures: v.object(figureFields), learnings: v.string() };

export const keep = mutation({
  args: { name: row.name, figures: row.figures, learnings: row.learnings },
  returns: v.null(),
  handler: async (ctx, evaluation) => {
    const owner = await signedIn(ctx);
    if (owner === null || !isOperator(owner)) throw new ConvexError("only the operator of this yard keeps evaluations");
    if (!/^[\w.-]{1,80}$/.test(evaluation.name)) throw new ConvexError("a name has at most 80 letters, digits and `_.-`");
    if (evaluation.learnings.length > MAX_LEARNINGS) {
      throw new ConvexError(`learnings hold at most ${MAX_LEARNINGS} characters`);
    }
    const old = await ctx.db
      .query("evaluations")
      .withIndex("by_owner_and_name", (q) => q.eq("owner", owner).eq("name", evaluation.name))
      .unique();
    if (old) await ctx.db.patch("evaluations", old._id, evaluation);
    else await ctx.db.insert("evaluations", { owner, ...evaluation });
    return null;
  },
});

/** The operator's evaluations, the latest name first; null for everybody else. */
export const list = query({
  args: {},
  returns: v.union(v.null(), v.array(v.object({ ...row, _id: v.id("evaluations"), _creationTime: v.number() }))),
  handler: async (ctx) => {
    const user = await signedIn(ctx);
    if (user === null || !isOperator(user)) return null;
    return await ctx.db
      .query("evaluations")
      .withIndex("by_owner_and_name", (q) => q.eq("owner", user))
      .order("desc")
      .take(SHOWN);
  },
});
