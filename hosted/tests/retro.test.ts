import { expect, test } from "vitest";
import { change, shown, wordsOf } from "../web/retro-figures";

test("figures read per task and in units, and say which way they moved", () => {
  const before = shown({ tasks: 12, wall_seconds: 6524, review_rounds: 27 });
  const now = shown({ tasks: 3, wall_seconds: 3369, review_rounds: 4 });
  expect(now.map((f) => f.text)).toEqual(["3", "56 min", "19 min", "1.3"]);
  expect(change(now[3]!, before)).toEqual({ text: "▼ was 2.3", tone: "better" });
  expect(change(now[2]!, before)).toEqual({ text: "▲ was 9 min", tone: "worse" });
  expect(wordsOf("2026-12-22-wave-19")).toEqual({ title: "Wave 19", date: "22 Dec" });
});
