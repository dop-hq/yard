import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { isOperator } from "./access";
import { ACCOUNT, ACCOUNTS, type Limits, MAX_WAVES, megabytes, OPERATOR } from "./limits";

// Counts what each account keeps and sends, and refuses what goes over (convex/limits.ts).

export const limitsOf = (user: string): Limits => (isOperator(user) ? OPERATOR : ACCOUNT);

const month = (): string => new Date().toISOString().slice(0, 7);

export async function accountOf(ctx: MutationCtx, user: string): Promise<Doc<"accounts">> {
  const by = () =>
    ctx.db
      .query("accounts")
      .withIndex("by_user", (q) => q.eq("user", user))
      .unique();
  const found = await by();
  if (found) return found;
  await ctx.db.insert("accounts", { user, stored: 0, month: month(), sent: 0, waves: 0 });
  return (await by()) as Doc<"accounts">;
}

async function totals(ctx: MutationCtx): Promise<Doc<"totals">> {
  const found = await ctx.db.query("totals").first();
  if (found) return found;
  await ctx.db.insert("totals", { stored: 0, month: month(), sent: 0 });
  return (await ctx.db.query("totals").first()) as Doc<"totals">;
}

const grown = (held: { stored: number; month: string; sent: number }, sent: number, stored: number) => ({
  stored: held.stored + stored,
  month: month(),
  sent: (held.month === month() ? held.sent : 0) + sent,
});

/** Count `sent` bytes that an account sends, and the `stored` bytes it keeps more for them, which are
 * fewer when they replace something. What it keeps may pass its quota until its wave is complete. */
export async function charge(ctx: MutationCtx, user: string, sent: number, stored = sent): Promise<void> {
  const own = limitsOf(user);
  const account = await accountOf(ctx, user);
  const next = grown(account, sent, stored);
  if (next.sent > own.sent) {
    throw new ConvexError(`your account has sent its ${megabytes(own.sent)} for this month`);
  }
  await ctx.db.patch("accounts", account._id, next);
  if (isOperator(user)) return;
  const all = await totals(ctx);
  const sum = grown(all, sent, stored);
  if (sum.stored > ACCOUNTS.stored || sum.sent > ACCOUNTS.sent) {
    throw new ConvexError("this yard is full at the moment; your earlier waves are still here");
  }
  await ctx.db.patch("totals", all._id, sum);
}

/** Note a new wave of an account, and whether parts of it are still on their way. */
export async function arrive(ctx: MutationCtx, user: string, wave: Id<"waves">, more: boolean): Promise<void> {
  const account = await accountOf(ctx, user);
  await ctx.db.patch("accounts", account._id, { waves: account.waves + 1, coming: more ? wave : undefined });
}

/** Note a new wave that is complete at once, and leave a `push` that is on its way alone. */
export async function added(ctx: MutationCtx, user: string): Promise<void> {
  const account = await accountOf(ctx, user);
  await ctx.db.patch("accounts", account._id, { waves: account.waves + 1 });
}

export async function complete(ctx: MutationCtx, user: string): Promise<void> {
  await ctx.db.patch("accounts", (await accountOf(ctx, user))._id, { coming: undefined });
}

/** Give back what a wave took that the account no longer keeps. What it sent stays counted. */
export async function release(ctx: MutationCtx, user: string, wave: Id<"waves">, bytes: number): Promise<void> {
  const account = await accountOf(ctx, user);
  await ctx.db.patch("accounts", account._id, {
    stored: Math.max(0, account.stored - bytes),
    waves: Math.max(0, account.waves - 1),
    coming: account.coming === wave ? undefined : account.coming,
  });
  if (isOperator(user)) return;
  const all = await totals(ctx);
  await ctx.db.patch("totals", all._id, { stored: Math.max(0, all.stored - bytes) });
}

/** How far an account is over what it may keep, in bytes and in waves; 0 or less when it is not. */
export async function excess(ctx: MutationCtx, user: string): Promise<{ bytes: number; waves: number }> {
  const { stored, waves } = await accountOf(ctx, user);
  return { bytes: stored - limitsOf(user).stored, waves: waves - MAX_WAVES };
}
