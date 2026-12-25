import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { figureFields, postFields } from "./postFields";
import { attemptFields, detailFields, laneFields, source, waveFields, workflowFields } from "./recording";

const usage = {
  stored: v.number(), // bytes, as Convex counts them
  month: v.string(), // `2026-12`
  sent: v.number(), // bytes in that month
};

export default defineSchema({
  waves: defineTable({
    ...waveFields,
    source,
    workflow: v.object(workflowFields),
    details: v.optional(v.boolean()), // its attempts have content to open
    loading: v.optional(v.boolean()), // parts of it are still on their way; the page does not show it
    owner: v.optional(v.string()), // the WorkOS user id of its account; a public wave has none
    bytes: v.optional(v.number()), // what it counts against the account
    // how many rows arrived, while it is loading
    held: v.optional(v.object({ attempts: v.number(), details: v.number() })),
    retired: v.optional(v.boolean()), // no longer counted, and deleted in a moment
  })
    .index("by_owner_and_run_id", ["owner", "run_id"])
    .index("by_owner_and_started_at", ["owner", "started_at"]),
  lanes: defineTable({ wave: v.id("waves"), ...laneFields }).index("by_wave_and_order", ["wave", "order"]),
  attempts: defineTable({ wave: v.id("waves"), ...attemptFields }).index("by_wave_and_started_at", [
    "wave",
    "started_at",
  ]),
  details: defineTable({ wave: v.id("waves"), ...detailFields }).index("by_attempt", [
    "wave",
    "lane",
    "flow",
    "step_id",
    "started_at",
  ]),
  accounts: defineTable({
    user: v.string(),
    ...usage,
    waves: v.number(), // how many it keeps, one on its way included
    coming: v.optional(v.id("waves")), // the one whose parts are still on their way
  }).index("by_user", ["user"]),
  posts: defineTable(postFields).index("by_owner", ["owner"]).index("by_owner_and_key", ["owner", "key"]),
  evaluations: defineTable({
    owner: v.string(),
    name: v.string(),
    figures: v.object(figureFields),
    learnings: v.string(),
  }).index("by_owner_and_name", ["owner", "name"]),
  // one document: all accounts but the operator's together
  totals: defineTable(usage),
});
