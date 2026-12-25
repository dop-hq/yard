import { v } from "convex/values";

export const state = v.union(
  v.literal("draft"),
  v.literal("posting"),
  v.literal("posted"),
  v.literal("failed"),
  v.literal("unknown"),
);
export const postFields = {
  owner: v.string(),
  key: v.string(), // one post per key: `wave:<run id>` can never go out twice
  kind: v.union(v.literal("wave"), v.literal("learning"), v.literal("feature")),
  text: v.string(),
  state,
  note: v.optional(v.string()), // why it failed, or the id X gave it
  attempt: v.optional(v.number()), // which approval is on its way
};

/** The figures of an evaluation that may leave the machine; `dop_yard.posts.FIGURES` names the same. */
export const figureFields = Object.fromEntries(
  (
    [
      "runs",
      "tasks",
      "run_seconds_sum",
      "wall_seconds",
      "tokens_total",
      "tokens_cache_share",
      "review_rounds",
      "criteria_checked_total",
      "findings_left_open_at_end",
      "resumes",
      "denials",
      "limit_waits",
    ] as const
  ).map((name) => [name, v.optional(v.number())]),
) as Record<string, ReturnType<typeof v.optional<ReturnType<typeof v.number>>>>;
