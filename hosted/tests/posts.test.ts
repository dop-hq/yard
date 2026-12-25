import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { hasLink, weight } from "../convex/text";

const modules = import.meta.glob("../convex/**/*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const yard = () => convexTest({ schema, modules });
type Yard = ReturnType<typeof yard>;
const as = (t: Yard, subject: string) => t.withIdentity({ subject, client_id: "client_1" });
const operator = (t: Yard) => as(t, "user_operator");
/** Run what is due now, not the expiry ten minutes later. */
const settle = async (t: Yard) => {
  await vi.advanceTimersByTimeAsync(1);
  await t.finishInProgressScheduledFunctions();
};
const post = { key: "wave:1", kind: "wave" as const, text: "3 tasks landed" };

/** WorkOS and X; `x` answers the post, and throws to break the connection. */
function outside(x: () => Response, workos: object = { active: true, access_token: { access_token: "t" } }) {
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    if (url.startsWith("https://api.workos.com/")) return Response.json(workos);
    sent.push(init.body);
    return x();
  });
  return sent;
}
const taken = () => Response.json({ data: { id: "42" } }, { status: 201 });

async function drafted(t: Yard) {
  await operator(t).mutation(api.posts.draft, post);
  const [row] = (await operator(t).query(api.posts.list, {}))!;
  return { id: row!._id, text: row!.text };
}
const stateOf = async (t: Yard) => (await operator(t).query(api.posts.list, {}))![0]!.state;

test("only the operator writes and reads posts", async () => {
  const t = yard();
  const { id, text } = await drafted(t);
  const other = as(t, "user_other"); // admitted, as everyone is here
  await expect(other.mutation(api.posts.draft, post)).rejects.toThrow("only the operator");
  await expect(other.mutation(api.posts.approve, { id, text })).rejects.toThrow("only the operator");
  await expect(t.mutation(api.posts.remove, { id })).rejects.toThrow("only the operator");
  expect(await other.query(api.posts.list, {})).toBeNull();
});

test("an approved post goes out once, and its key stays taken", async () => {
  const t = yard();
  const sent = outside(taken);
  const approved = await drafted(t);
  await operator(t).mutation(api.posts.approve, approved);
  await expect(operator(t).mutation(api.posts.approve, approved)).rejects.toThrow("posting");
  await settle(t);
  expect(sent).toEqual([JSON.stringify({ text: post.text })]);
  expect(await stateOf(t)).toBe("posted");
  const again = await operator(t).mutation(api.posts.draft, { ...post, text: "resumed" });
  expect(again).toEqual({ state: "posted", changed: false });
  await expect(operator(t).mutation(api.posts.remove, { id: approved.id })).rejects.toThrow("posted");
});

test("a text that changed since it was read is not sent", async () => {
  const t = yard();
  const sent = outside(taken);
  const read = await drafted(t);
  await operator(t).mutation(api.posts.draft, { ...post, text: "something else" });
  await expect(operator(t).mutation(api.posts.approve, read)).rejects.toThrow("changed since");
  expect(sent).toEqual([]);
});

test.each([
  ["X refuses it", () => new Response("", { status: 403 }), "failed"],
  ["X fails", () => new Response("", { status: 503 }), "unknown"],
  ["the connection breaks", () => { throw new Error("reset"); }, "unknown"],
])("when %s the post ends as %s and is not retried", async (_, x, end) => {
  const t = yard();
  const sent = outside(x);
  await operator(t).mutation(api.posts.approve, await drafted(t));
  await settle(t);
  expect(sent).toHaveLength(1);
  expect(await stateOf(t)).toBe(end);
});

test("without a connected X account nothing reaches X", async () => {
  const t = yard();
  const sent = outside(taken, { active: false, error: "not_installed" });
  await operator(t).mutation(api.posts.approve, await drafted(t));
  await settle(t);
  expect(sent).toEqual([]);
  expect(await stateOf(t)).toBe("failed");
});

test("a post that stays on its way ends as unknown", async () => {
  const t = yard();
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  await operator(t).mutation(api.posts.approve, await drafted(t));
  await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + 1);
  await vi.waitFor(async () => expect(await stateOf(t)).toBe("unknown"));
});

test("a yard without a key or with a long text refuses the approval", async () => {
  const t = yard();
  const { id } = await drafted(t);
  const long = "x".repeat(281);
  await operator(t).mutation(api.posts.edit, { id, text: long });
  await expect(operator(t).mutation(api.posts.approve, { id, text: long })).rejects.toThrow("280");
  await operator(t).mutation(api.posts.edit, { id, text: "short" });
  vi.stubEnv("WORKOS_API_KEY", "none");
  await expect(operator(t).mutation(api.posts.approve, { id, text: "short" })).rejects.toThrow("by hand");
});

test("the newest drafts show, whatever their keys", async () => {
  const t = yard();
  for (let i = 0; i < 31; i++) await operator(t).mutation(api.posts.draft, { ...post, key: `wave:${i}` });
  await operator(t).mutation(api.posts.draft, { ...post, key: "learning:a", kind: "learning" });
  const rows = (await operator(t).query(api.posts.list, {}))!;
  expect(rows[0]!.key).toBe("learning:a");
});

test("a post published by hand keeps its key, and a yard without a key says it cannot send", async () => {
  const t = yard();
  const { id } = await drafted(t);
  await expect(as(t, "user_other").mutation(api.posts.markPosted, { id })).rejects.toThrow("only the operator");
  await operator(t).mutation(api.posts.markPosted, { id });
  expect(await operator(t).mutation(api.posts.draft, post)).toEqual({ state: "posted", changed: false });
  expect(await operator(t).query(api.posts.sends, {})).toBe(true);
  vi.stubEnv("WORKOS_API_KEY", "none");
  expect(await operator(t).query(api.posts.sends, {})).toBe(false);
});

test("links and wide characters are counted as X counts them", () => {
  expect(weight("see github.com/dop-hq/flow")).toBe(4 + 23);
  expect(weight("✓ 🚆")).toBe(5);
  expect(hasLink("unknown keys in workflow.yaml are errors")).toBe(false);
});
