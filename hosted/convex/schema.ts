import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { attemptFields, detailFields, laneFields, source, waveFields, workflowFields } from "./recording";

export default defineSchema({
  waves: defineTable({
    ...waveFields,
    source,
    workflow: v.object(workflowFields),
    details: v.optional(v.boolean()), // its attempts have content to open
    loading: v.optional(v.boolean()), // parts of it are still on their way; the page does not show it
  })
    .index("by_run_id", ["run_id"])
    .index("by_started_at", ["started_at"]),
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
});
