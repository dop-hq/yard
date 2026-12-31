import { type Infer, v } from "convex/values";

// The fields of a recording, as `dop-yard --export` prints it (src/dop_yard/recording.py). ADR-0002
// lists what may stand here; a validator refuses every field it does not name.

const nullable = {
  text: v.union(v.string(), v.null()),
  number: v.union(v.number(), v.null()),
};

const totals = {
  tokens: v.number(),
  cost_usd: nullable.number,
  cost_usd_estimated: nullable.number,
};

const rule = v.union(v.object({ target: v.string(), max: v.number() }), v.null());

const step = v.object({
  step_id: v.string(),
  type: v.string(),
  access: nullable.text,
  run: nullable.text,
  on_fail: rule,
  on_findings: rule,
});

export const workflowFields = {
  name: v.string(),
  entry: v.string(),
  land: nullable.text,
  flows: v.array(v.object({ name: v.string(), steps: v.array(step) })),
};

export const waveFields = {
  run_id: v.string(),
  status: v.string(),
  started_at: v.string(),
  finished_at: v.string(),
  ...totals,
};

/** A wave as the yard keeps and shows it: one that `dop-yard follow` sends while it runs has no end
 * yet (ADR-0005, ADR-0006). */
export const storedWaveFields = { ...waveFields, finished_at: nullable.text };

export const laneFields = {
  key: v.string(),
  label: v.string(),
  tasks: v.array(v.string()),
  order: v.number(),
  pool: nullable.text,
  earlier: v.boolean(),
  status: v.string(),
  park: v.union(v.object({ kind: v.string(), step: nullable.text, reason: nullable.text }), v.null()),
  started_at: nullable.text,
  finished_at: nullable.text,
  ...totals,
};

export const attemptFields = {
  lane: v.string(), // the key of its lane, or the wave's run id for a step of the wave itself
  flow: v.string(),
  step_id: v.string(),
  node_type: v.string(),
  attempt: v.number(),
  status: v.union(
    v.literal("running"),
    v.literal("waiting"),
    v.literal("interrupted"),
    v.literal("completed"),
    v.literal("failed"),
  ),
  started_at: v.string(),
  ended_at: nullable.text,
  runner: nullable.text,
  ...totals,
  findings: nullable.number,
  edge: v.union(
    v.object({
      edge: v.union(v.literal("on_fail"), v.literal("on_findings")),
      target: v.string(),
      count: v.number(),
    }),
    v.null(),
  ),
};

/** What names one attempt of a wave, and its content. */
export const attemptKey = {
  lane: v.string(),
  flow: v.string(),
  step_id: v.string(),
  started_at: v.string(),
};

/** What an attempt read and wrote, for a wave whose content may be public (ADR-0002, H7). */
export const detailFields = {
  ...attemptKey,
  input_kind: v.union(v.literal("prompt"), v.literal("command")),
  input: nullable.text,
  error: nullable.text,
  exit_code: nullable.number,
  outputs: v.array(v.object({ key: v.string(), text: v.string() })),
  session: v.array(
    v.object({
      kind: v.union(
        v.literal("session"),
        v.literal("text"),
        v.literal("tool"),
        v.literal("result"),
        v.literal("raw"),
      ),
      title: v.string(),
      text: v.string(),
      output: v.string(),
      failed: v.boolean(),
    }),
  ),
  left_out: v.number(),
};

export const source = v.union(v.literal("recorded"), v.literal("simulated"));

export const recordingValidator = v.object({
  version: v.literal(1),
  source,
  wave: v.object(waveFields),
  workflow: v.object(workflowFields),
  lanes: v.array(v.object(laneFields)),
  attempts: v.array(v.object(attemptFields)),
});

/** What the yard holds of a wave of an account, for `dop-yard follow` to send only what differs;
 * `content` names the attempts whose content arrived. */
export const heldValidator = v.object({
  wave: v.object(storedWaveFields),
  source,
  workflow: v.object(workflowFields),
  lanes: v.array(v.object(laneFields)),
  attempts: v.array(v.object(attemptFields)),
  content: v.array(v.object(attemptKey)),
});

/** A wave as the page gets it: `details` says whether its attempts have content to open. One that
 * still runs has no end, and comes without its attempts, which the page reads lane by lane. */
export const shownValidator = v.object({
  ...recordingValidator.fields,
  wave: v.object(storedWaveFields),
  details: v.boolean(),
});
export const detailValidator = v.object(detailFields);
/** What the page needs of a wave to offer it. */
export const listedValidator = v.object({
  run_id: waveFields.run_id,
  status: waveFields.status,
  started_at: waveFields.started_at,
  workflow: workflowFields.name,
});

export type Recording = Infer<typeof recordingValidator>;
export type Shown = Infer<typeof shownValidator>;
export type Detail = Infer<typeof detailValidator>;
export type AttemptKey = Infer<ReturnType<typeof v.object<typeof attemptKey>>>;
export type Listed = Infer<typeof listedValidator>;
export type Lane = Recording["lanes"][number];
export type Attempt = Recording["attempts"][number];
export type Workflow = Recording["workflow"];

/** The most lanes and attempts one wave holds, so a query reads a bounded number of documents. */
export const MAX_LANES = 200;
export const MAX_ATTEMPTS = 3000;
/** The most waves the page offers to choose from. */
export const MAX_LISTED = 20; // the list reads each of them whole, with its workflow
