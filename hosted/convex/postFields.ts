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
};
