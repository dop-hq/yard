import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { figureFields, postFields } from "./postFields";
import { attemptFields, detailFields, laneFields, source, storedWaveFields, workflowFields } from "./recording";

const usage = {
  stored: v.number(), // bytes, as Convex counts them
  month: v.string(), // `2026-12`
  sent: v.number(), // bytes in that month
};

export default defineSchema({
  waves: defineTable({
    ...storedWaveFields,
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
  attempts: defineTable({
    wave: v.id("waves"),
    ...attemptFields,
    content: v.optional(v.boolean()), // its content came
    // one index, as `limits.ts` counts: a lane's attempts for the page that follows it, and all of a wave's
  }).index("by_wave_and_lane_and_started_at", ["wave", "lane", "started_at"]),
  details: defineTable({ wave: v.id("waves"), ...detailFields }).index("by_attempt", [
    "wave",
    "lane",
    "flow",
    "step_id",
    "started_at",
  ]),
  // What a wave that changes counts and holds, apart from the wave: rewriting the wave with its
  // workflow at every change would move far more than the change (ADR-0005).
  tallies: defineTable({
    wave: v.id("waves"),
    bytes: v.number(), // what the wave counts against its account, in place of the wave's own `bytes`
    attempts: v.number(),
    details: v.number(),
    arrived: v.optional(v.number()), // when the last change or sign of life came, for the page that draws it
    // whose wave, so a sign of life and the page reach the tally without the wave (ADR-0007); a tally
    // without them gets them with the wave's next change
    owner: v.optional(v.string()),
    run_id: v.optional(v.string()),
  })
    .index("by_wave", ["wave"])
    .index("by_owner_and_run_id", ["owner", "run_id"]),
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
