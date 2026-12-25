import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { env, internalAction, internalMutation, internalQuery, type MutationCtx, mutation, query } from "./_generated/server";
import { isOperator, signedIn } from "./access";
import { postFields, state } from "./postFields";
import { MAX_WEIGHT, weight } from "./text";

// Posts to X (ADR-0004). A draft comes from the operator's command line; nothing is sent before the
// operator approved its exact text. WorkOS Pipes holds the X token. Only the operator reads or writes.

const PIPES = "https://api.workos.com/data-integrations/x-com";
const X_POSTS = "https://api.x.com/2/tweets";
const MAX_CHARS = 2000;
const SHOWN = 30;
/** After this long, a post that is still on its way counts as unknown. */
const STALE_MS = 10 * 60 * 1000;

async function operator(ctx: MutationCtx): Promise<string> {
  const user = await signedIn(ctx);
  if (user === null || !isOperator(user)) throw new ConvexError("only the operator of this yard writes posts");
  return user;
}

function checkText(text: string): void {
  if (!text.trim()) throw new ConvexError("a post has a text");
  if (text.length > MAX_CHARS) throw new ConvexError(`a draft holds at most ${MAX_CHARS} characters`);
}

async function own(ctx: MutationCtx, id: Id<"posts">): Promise<Doc<"posts">> {
  const user = await operator(ctx);
  const post = await ctx.db.get("posts", id);
  if (!post || post.owner !== user) throw new ConvexError("there is no such post");
  return post;
}

/** Only a post that certainly did not go out may change or go. */
function checkOpen(post: Doc<"posts">): void {
  if (post.state !== "draft" && post.state !== "failed") {
    throw new ConvexError(`this post is ${post.state} and stays as it is`);
  }
}

export const draft = mutation({
  args: { key: v.string(), kind: postFields.kind, text: v.string() },
  returns: v.object({ state, changed: v.boolean() }),
  handler: async (ctx, { key, kind, text }) => {
    const owner = await operator(ctx);
    if (!/^[\w.:-]{1,120}$/.test(key)) throw new ConvexError("a key has at most 120 letters, digits and `_.:-`");
    checkText(text);
    const old = await ctx.db
      .query("posts")
      .withIndex("by_owner_and_key", (q) => q.eq("owner", owner).eq("key", key))
      .unique();
    if (!old) {
      await ctx.db.insert("posts", { owner, key, kind, text, state: "draft" });
      return { state: "draft" as const, changed: true };
    }
    if (old.state !== "draft" && old.state !== "failed") return { state: old.state, changed: false };
    await ctx.db.patch("posts", old._id, { kind, text, state: "draft", note: undefined });
    return { state: "draft" as const, changed: true };
  },
});

/** Whether this yard can send to X; false for everybody but the operator. */
export const sends = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const user = await signedIn(ctx);
    return user !== null && isOperator(user) && env.WORKOS_API_KEY !== "none";
  },
});

/** Note a post that the operator published by hand; its key stays taken. */
export const markPosted = mutation({
  args: { id: v.id("posts") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const post = await own(ctx, id);
    if (post.state === "posted" || post.state === "posting") throw new ConvexError(`this post is ${post.state}`);
    await ctx.db.patch("posts", id, { state: "posted", note: "by hand" });
    return null;
  },
});

/** The operator's latest posts, newest first; null for everybody else. */
export const list = query({
  args: {},
  returns: v.union(
    v.null(),
    v.array(v.object({ ...postFields, _id: v.id("posts"), _creationTime: v.number() })),
  ),
  handler: async (ctx) => {
    const user = await signedIn(ctx);
    if (user === null || !isOperator(user)) return null;
    return await ctx.db
      .query("posts")
      .withIndex("by_owner", (q) => q.eq("owner", user))
      .order("desc")
      .take(SHOWN);
  },
});

export const edit = mutation({
  args: { id: v.id("posts"), text: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, text }) => {
    checkOpen(await own(ctx, id));
    checkText(text);
    await ctx.db.patch("posts", id, { text, state: "draft", note: undefined });
    return null;
  },
});

export const remove = mutation({
  args: { id: v.id("posts") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    checkOpen(await own(ctx, id));
    await ctx.db.delete("posts", id);
    return null;
  },
});

/** Send the post. `text` is what the operator saw; another text than the stored one is not sent. */
export const approve = mutation({
  args: { id: v.id("posts"), text: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, text }) => {
    const post = await own(ctx, id);
    checkOpen(post);
    if (post.text !== text) throw new ConvexError("the text has changed since you read it");
    if (weight(text) > MAX_WEIGHT) throw new ConvexError(`X takes at most ${MAX_WEIGHT} characters`);
    if (env.WORKOS_API_KEY === "none") throw new ConvexError("this yard cannot post to X; post it by hand");
    const attempt = (post.attempt ?? 0) + 1;
    await ctx.db.patch("posts", id, { state: "posting", note: undefined, attempt });
    await ctx.scheduler.runAfter(0, internal.posts.send, { id });
    await ctx.scheduler.runAfter(STALE_MS, internal.posts.finish, {
      id,
      attempt,
      state: "unknown",
      note: "no answer arrived; look on X before you do anything",
    });
    return null;
  },
});

export const due = internalQuery({
  args: { id: v.id("posts") },
  returns: v.union(v.null(), v.object({ text: v.string(), owner: v.string(), attempt: v.number() })),
  handler: async (ctx, { id }) => {
    const post = await ctx.db.get("posts", id);
    return post?.state === "posting" ? { text: post.text, owner: post.owner, attempt: post.attempt ?? 0 } : null;
  },
});

/** Note how a post on its way ended; a post that already ended keeps its state. */
export const finish = internalMutation({
  args: { id: v.id("posts"), attempt: v.number(), state, note: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, attempt, state: end, note }) => {
    const post = await ctx.db.get("posts", id);
    if (post?.state === "posting" && post.attempt === attempt) await ctx.db.patch("posts", id, { state: end, note });
    return null;
  },
});

const pipes = (path: string, body: Record<string, string>): Promise<Response> =>
  fetch(`${PIPES}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.WORKOS_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

/** The operator's X token, or the reason there is none. Nothing was sent to X when this fails. */
async function token(user: string): Promise<{ token: string } | { why: string }> {
  try {
    const response = await pipes("token", { user_id: user });
    if (!response.ok) return { why: `WorkOS gave no X token (status ${response.status})` };
    const answer = await response.json();
    const found = answer?.access_token?.access_token;
    if (answer?.active && typeof found === "string") return { token: found };
    return { why: `the X account is not connected (${String(answer?.error ?? "inactive")})` };
  } catch {
    return { why: "WorkOS cannot be reached" };
  }
}

/** Send once. An answer that leaves open whether X took it ends as `unknown`, and is never retried. */
export const send = internalAction({
  args: { id: v.id("posts") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const post = await ctx.runQuery(internal.posts.due, { id });
    if (!post) return null;
    const end = (to: "posted" | "failed" | "unknown", note: string) =>
      ctx.runMutation(internal.posts.finish, { id, attempt: post.attempt, state: to, note });
    const got = await token(post.owner);
    if ("why" in got) {
      await end("failed", got.why);
      return null;
    }
    try {
      const response = await fetch(X_POSTS, {
        method: "POST",
        headers: { Authorization: `Bearer ${got.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text: post.text }),
      });
      if (response.status === 201) {
        const answer = await response.json();
        await end("posted", String(answer?.data?.id ?? ""));
      } else if (response.status >= 400 && response.status < 500) {
        await end("failed", `X refused it (status ${response.status})`);
      } else {
        await end("unknown", `X answered with status ${response.status}; look there before you do anything`);
      }
    } catch {
      await end("unknown", "the connection to X broke; look there before you do anything");
    }
    return null;
  },
});

/** For `npx convex run posts:connect`: the address at which the operator connects the X account. */
export const connect = internalAction({
  args: {},
  returns: v.string(),
  handler: async () => {
    if (env.WORKOS_API_KEY === "none" || env.YARD_OPERATOR === "nobody") {
      throw new ConvexError("set WORKOS_API_KEY and YARD_OPERATOR first");
    }
    const response = await pipes("authorize", { user_id: env.YARD_OPERATOR });
    const answer = await response.json();
    if (!response.ok || typeof answer?.url !== "string") {
      throw new ConvexError(`WorkOS gave no address (status ${response.status})`);
    }
    return answer.url;
  },
});
