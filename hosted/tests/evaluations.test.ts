import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.*s");
const as = (t: ReturnType<typeof convexTest>, subject: string) => t.withIdentity({ subject, client_id: "client_1" });
const wave = { name: "2026-12-22-wave-19", figures: { tasks: 3 }, learnings: "check the push before the wave" };

test("the operator keeps and reads an evaluation, and a new one of the same name replaces it", async () => {
  const t = convexTest({ schema, modules });
  await as(t, "user_operator").mutation(api.evaluations.keep, wave);
  await as(t, "user_operator").mutation(api.evaluations.keep, { ...wave, figures: { tasks: 4 } });
  const rows = await as(t, "user_operator").query(api.evaluations.list, {});
  expect(rows?.map((row) => row.figures)).toEqual([{ tasks: 4 }]);
});

test("nobody else reads or writes, and an unnamed figure is refused", async () => {
  const t = convexTest({ schema, modules });
  await expect(as(t, "user_other").mutation(api.evaluations.keep, wave)).rejects.toThrow("only the operator");
  expect(await as(t, "user_other").query(api.evaluations.list, {})).toBeNull();
  expect(await t.query(api.evaluations.list, {})).toBeNull();
  const extra = { ...wave, figures: { repo_path: 1 } as never };
  await expect(as(t, "user_operator").mutation(api.evaluations.keep, extra)).rejects.toThrow();
});
