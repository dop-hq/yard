import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { attemptFields, laneFields, source, waveFields, workflowFields } from "./recording";

export default defineSchema({
  waves: defineTable({ ...waveFields, source, workflow: v.object(workflowFields) })
    .index("by_run_id", ["run_id"])
    .index("by_started_at", ["started_at"]),
  lanes: defineTable({ wave: v.id("waves"), ...laneFields }).index("by_wave_and_order", ["wave", "order"]),
  attempts: defineTable({ wave: v.id("waves"), ...attemptFields }).index("by_wave_and_started_at", [
    "wave",
    "started_at",
  ]),
});
