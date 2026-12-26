import type { ConvexClient } from "convex/browser";
import { api } from "../convex/_generated/api";
import type { Attempt, Shown } from "../convex/recording";

// The subscriptions of one wave. An ended wave comes whole from `waves:show`. A running one comes in
// parts, so a change reads what it touched (ADR-0006): the wave with its lanes, the attempts of each
// lane, and when the last change or sign of life came.

type Client = Pick<ConvexClient, "onUpdate">;

/** Whether the yard can hold what an attempt read and wrote: a running wave sends it once the attempt
 * ended. `recorded` is the attempt as it came, not as an earlier moment shows it. */
export const mayHaveContent = (data: Shown, recorded: Attempt): boolean =>
  data.details === true && (data.wave.finished_at !== null || recorded.ended_at !== null);

/**
 * Watch the wave `run_id` names, or the latest one; `demo` asks for a public one. `on` gets the wave
 * with its attempts once all of it is here, and when the last change or sign of life of a running one
 * came; null when there is no such wave. Returns how to stop.
 *
 * A running wave that was found as the latest one stays on the page, so its end shows even when a
 * later wave starts.
 */
export function watchWave(
  client: Client,
  { run_id, demo }: { run_id?: string; demo: boolean },
  on: (data: Shown | null, arrived: number | null) => void,
  fail: (error: Error) => void,
): () => void {
  const parts = new Map<string, () => void>(); // by lane; a lane may have any name, so nothing else is in it
  let unpulse: (() => void) | null = null;
  const attempts = new Map<string, Attempt[]>();
  let arrived: number | null | undefined;
  let head: Shown | null = null;
  let wave: string | null = null; // the running wave the parts belong to
  let waiting = false;
  let stopped = false;

  const drop = (): void => {
    for (const stop of parts.values()) stop();
    parts.clear();
    unpulse?.();
    unpulse = null;
    attempts.clear();
    arrived = undefined;
    wave = null;
  };

  /** Hand on the running wave, once per turn and only when every part answered. */
  const assemble = (): void => {
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      waiting = false;
      if (stopped || !head || wave === null || arrived === undefined) return;
      const lanes = [wave, ...head.lanes.map((lane) => lane.key)];
      if (!lanes.every((key) => attempts.has(key))) return;
      const all = lanes.flatMap((key) => attempts.get(key) ?? []);
      all.sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
      on({ ...head, attempts: all }, arrived);
    });
  };

  const sync = (data: Shown): void => {
    const id = data.wave.run_id;
    if (wave !== id) drop();
    wave = id;
    head = data;
    const wanted = new Set([id, ...data.lanes.map((lane) => lane.key)]);
    for (const [key, stop] of parts) {
      if (wanted.has(key)) continue;
      stop();
      parts.delete(key);
      attempts.delete(key);
    }
    for (const lane of wanted) {
      if (parts.has(lane)) continue;
      parts.set(
        lane,
        client.onUpdate(
          api.waves.attempts,
          { run_id: id, lane, demo },
          (found) => {
            attempts.set(lane, found);
            assemble();
          },
          fail,
        ),
      );
    }
    unpulse ??= client.onUpdate(
      api.waves.pulse,
      { run_id: id, demo },
      (at) => {
        arrived = at;
        assemble();
      },
      fail,
    );
    assemble();
  };

  let unshow = (): void => {};
  const show = (of: string | undefined): void => {
    unshow();
    unshow = client.onUpdate(
      api.waves.show,
      of === undefined ? { demo } : { run_id: of, demo },
      (data) => {
        if (data && data.wave.finished_at === null) {
          if (of === undefined) return show(data.wave.run_id);
          return sync(data);
        }
        drop();
        head = null;
        on(data, null);
      },
      fail,
    );
  };
  show(run_id);
  return () => {
    stopped = true;
    drop();
    unshow();
  };
}
