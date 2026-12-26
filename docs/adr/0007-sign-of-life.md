# ADR-0007: a sign of life — a long step reads as running

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-26 |
| **Package** | `dop_yard.follow` and `hosted/` · amends H1 and H5 as [ADR-0006](0006-running-waves.md) states them, and what [ADR-0005](0005-follow.md) lets `follow` send |

## Context

The page of [ADR-0006](0006-running-waves.md) calls a running wave `Quiet` when no change arrived for `5` minutes, says since when, and lets its times stand there.
An agent step often runs longer than that and changes no row: in four real waves, `31` to `48` % of the wave's time would have read as `Quiet` while its agents worked.
`follow` sends nothing then, so the page cannot tell a long step from a `follow` that stopped.

## Decision

`follow` sends a **sign of life** for a running wave when nothing of it went for about a minute: it says that `follow` runs and that it saw the wave's scheduler alive.
The page counts a wave as quiet when neither a change nor a sign of life arrived for `5` minutes.

The sign is a mutation of its own, `recordings:alive`, which takes the run id alone.
A change that brings nothing stays refused: a change reads the wave with its lanes, and a sign reads none of it.

## Amended premises

**H5. A running wave says that it runs while `follow` says so.**
The line that names the source says `Running` as long as a change or a sign of life arrived in the last `5` minutes.
After that the page says since when nothing arrived, its times stand at that moment, and it calls the wave `Quiet`.
This replaces ADR-0006's sentence that `follow` sends no sign of life.

**H1. The yard keeps when a change or a sign of life arrived.**
It is one time, which each of the two overwrites, and the yard's own bookkeeping: it is no field of a recording.
The sign carries the run id, which the account holds already, and nothing else leaves the machine.

**What a sign may touch.**

- The owner comes from the token, one that the yard admits, as for `change` (P1, P2).
- It reads and writes the wave's tally alone, which names its account and run id for this; the wave, its lanes and its attempts stay unread.
- It counts the tally it writes anew as sent (P3) and adds nothing to what is kept; `hosted/convex/limits.ts` states what a wave of `8` hours sends.
- `waves:pulse` reaches the tally the same way. A sign makes an open page read the tally and the account's row, which `access:me` reads and the count rewrites.
- The page asks for no content of an attempt that still runs, so a sign does not make it ask again.
- A wave that the account removed or replaced loses its tally at once, so no sign reaches it.

**What `follow` sends.**

- A sign goes only after a look that saw the wave's scheduler alive, and at most once a minute, whether it arrives or not.
- Every change that arrives puts the next sign off by a minute.
- A sign that does not arrive is named once and changes nothing else: the wave's changes go on, and the yard is not asked again what it holds.

## Consequences

- A `follow` that stops, loses the network or is refused sends nothing more, so the page says `Quiet` within a few minutes.
  A scheduler that dies gets no further sign, and `follow` sends the wave as `interrupted` at its second look, as before.
- An older `follow` sends no sign and works with this yard as before; its long steps read `Quiet`.
  A `follow` that sends signs to a yard without `recordings:alive` says so once and sends its changes as before.
- With `--every` above `240`, more than `5` minutes can pass between two looks, and the page reads `Quiet` in between.
- The yard needs no data migration: `tallies` gets two optional fields and an index.
  A tally written before names no account until the next change of its wave, so a sign for it does nothing until then.
