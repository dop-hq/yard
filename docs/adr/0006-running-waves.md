# ADR-0006: running waves — the hosted page shows them as they stand

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-26 |
| **Package** | `hosted/` · amends the running waves of [ADR-0005](0005-follow.md), and H1 and H5 of [ADR-0002](0002-hosted-yard.md) |
| **Amended by** | [ADR-0007](0007-sign-of-life.md): `follow` sends a sign of life, so a long step reads as running |

## Context

[`dop-yard follow`](0005-follow.md) puts running waves into an account, and an operator wants to watch one from a phone.
The page draws ended waves only, as a replay.
A page that subscribes to a wave reads it again at each change, and Convex's Free plan counts what it reads.

## Decision

The page shows a running wave of an account at the present moment and moves on as changes arrive.
It opens, plays and replays ended waves as before, and the public demo stays a replay.

## Amended premises

**H5. A replay says that it is one, and a running wave says that it runs.**
The line that names the source says `Running`, and `an earlier moment` while the visitor looks back.
The elapsed times of a running wave move with the clock of the visitor's device.
When nothing arrived for `5` minutes, the page says since when, its times stand at that moment, and it calls the wave `Quiet` rather than running.
`follow` sends no sign of life, so a long step that changes nothing reads the same as a `follow` that stopped, and the page claims neither.

**H1. The yard keeps when a change arrived.**
A followed wave holds the server's time of its last change beside its count of bytes, and the page shows it.
It is the yard's own bookkeeping and no field of a recording: nothing more leaves the machine.

**Running waves.**
This replaces ADR-0005's rule that the page draws ended waves only.

- `waves:show`, `waves:list` and `waves:detail` take a wave without an end as any other; `show` returns it without its attempts.
- `waves:attempts` returns the attempts of one lane, and `waves:pulse` when the last change came.
- All take the owner from the token, as every read does (P1).
- A change of one attempt reads its lane's attempts and the wave document, not the whole wave; `hosted/convex/limits.ts` states what that weighs.
- The page stays on a running wave it opened, so its end summary shows even when a later wave starts.

## Consequences

- The index of the table `attempts` holds the lane before the start, so one lane is read alone and the sizes of P3 stay; Convex builds it at the next deployment.
- A running wave has no action on the page: a parked lane shows its reason, and answering it stays on the machine (H3).
- A wave whose `follow` was stopped stays in the account without an end until `follow` runs again, and the page shows it as `Quiet`.
