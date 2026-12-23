/** Bytes of JSON one call may carry: Linux takes 128 KiB per argument of a command. */
export const PART_BYTES = 110_000;

const size = (value) => Buffer.byteLength(JSON.stringify(value)) + 1;

/**
 * Split a recording into calls of `recordings:store` and `recordings:append`, each at most `limit`
 * bytes: `[{ call, args }]`. The first carries the wave and its lanes, the others its attempts and
 * their content, and all but the last announce `more`.
 */
export function parts(recording, limit = PART_BYTES) {
  const { attempts, details = [], ...head } = recording;
  const calls = [{ call: "recordings:store", args: { ...head, attempts: [], details: [] } }];
  let room = limit - size(calls[0].args) - 20;
  if (room < 0) throw new Error("the wave and its lanes alone are too large for one call");
  for (const [key, list] of Object.entries({ attempts, details })) {
    for (const item of list) {
      if (size(item) > room) {
        calls.push({ call: "recordings:append", args: { run_id: head.wave.run_id, attempts: [], details: [] } });
        room = limit - size(calls.at(-1).args) - 20;
        if (size(item) > room) throw new Error(`one entry of ${key} is too large for one call`);
      }
      calls.at(-1).args[key].push(item);
      room -= size(item);
    }
  }
  return calls.map(({ call, args }, i) => ({ call, args: { ...args, more: i < calls.length - 1 } }));
}
