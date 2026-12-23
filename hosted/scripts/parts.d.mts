import type { Attempt, Detail, Recording } from "../convex/recording";

type Content = { attempts: Attempt[]; details: Detail[]; more: boolean };
export type Part =
  | { call: "recordings:store"; args: Recording & Content }
  | { call: "recordings:append"; args: Content & { run_id: string } };
export const PART_BYTES: number;
export function parts(recording: Recording & { details?: Detail[] }, limit?: number): Part[];
