# ADR-0005: follow — a running wave goes to the account as it changes

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-26 |
| **Package** | `dop_yard.follow` and `hosted/` · amends P5, P6 and the consequence on running waves of [ADR-0003](0003-accounts.md) |
| **Amended by** | [ADR-0006](0006-running-waves.md): the page draws running waves; [ADR-0007](0007-sign-of-life.md): `follow` sends a sign of life; [ADR-0008](0008-one-follow.md): only one `follow` reads a runs directory (P5); [ADR-0009](0009-one-yard.md): `follow` sends to the yard it started with (P6) |

## Context

An operator wants to watch a running wave from a phone.
`dop-yard push` sends ended waves only, because sending the whole wave at each change would use up the monthly allowance: a wave of `214` attempts counts `0.17 MB` without its content and about `4.2 MB` with it, and the operator's account may send `150 MB` a month.

## Decision

`dop-yard follow` runs beside dopflow until it is stopped.
It reads the runs directories through `dopflow.plugin`, as the view does, and sends each wave to the signed-in account: what changed while it runs, and its final state when it ends.
The yard takes changes of a wave through one mutation, `recordings:change`: the lanes and attempts that are new or differ, the keys of the lanes that went, and the content of an attempt once it ended.
It needs no notifier and no change in dopflow.

## Amended premises

**P5. The network belongs to five commands of ADR-0003 and to `post add`.**
`login`, `push`, `follow`, `remove` and `logout` reach the network, and of these only they write a file, the session; `post add` is ADR-0004's.
`follow` writes nothing else: nothing in a runs directory, and no record of what it sent, which it asks the yard.
It takes no lock, so no run waits for it or fails by it.
The view, the workflow view and `--export` stay offline and read-only; `dop_yard.account` holds all network code, and the server imports neither it nor `dop_yard.follow`.

**P6. Content leaves the machine only when asked (H1, H7).**
`follow` sends what `push` sends, through the same allowlist: metadata.
Content goes only with `--details`, or for the runs directories that the operator's settings name, through the same replacements, and once per attempt after it ended.
The settings, `~/.config/dop/yard.toml`, give `follow` and `push` their runs directories, details and names to hide.
Details can be on for named directories only, such as a toy repository, and a command line option wins over the file.
`dop-yard` only reads the file, and a key it does not know stops the command, so a typing error sends nothing.

**Running waves.**
This replaces the last consequence of ADR-0003.

- A followed wave has the status `running` and no end until no scheduler runs it any more; its final state is what `push` would send.
- The tokens and cost of what still runs change at every look, so they alone are no change; they go when it ended.
- Every row counts against the account each time it comes (P3), and what is kept grows by what a row adds to the one it replaces.
  Following a wave of `214` attempts from start to end, looking after every event, counts about `1.99` times what one push of the ended wave counts, and about `1.04` times with content; `hosted/tests/follow.test.ts` holds it to at most twice.
- The wave is one document with its workflow, and writing any of it writes all of it: a change that brings the wave or its head, or its first content, counts the whole document.
  A change that brings nothing is refused, so no call reads a wave and counts nothing.
- The limits of P3 and P4 hold: one wave takes at most its size, and a full account drops its oldest waves.
  A wave that grows gives each further content a smaller share, so all of them stay within what `push` keeps; once the yard refuses content as too much, the wave goes on without it.
- Content yields to metadata: the yard takes no change that adds content past `2 MB` short of the wave's size, and takes rows without content up to all of it.
  The yard keeps the reserve, so a `follow` of any version leaves it free, and a refused change can come again without its content.
  The reserve holds the rows of about `3000` attempts, the most a wave has.
  `push` fills a wave up to its whole size; when such a wave is followed and its rows find no room, the yard drops stored content until they fit.
- The owner comes from the token (P1).
  As `push`, the change and what the yard answers about a wave take an account that the yard admits (P2); one that it no longer admits can still remove its waves.
  A change to a wave that the account does not hold is refused, unless it brings the workflow, which makes a wave of that account.
- The page draws ended waves only: `waves:show`, `waves:list` and `waves:detail` leave out a wave without an end.
- What the yard holds, `follow` asks: after a lost call, after a restart, and for the waves that ended while it did not run.
  A yard can name any wave, so of one that started before `follow` did and that no scheduler runs, `follow` sends something only when the yard holds it with the start that its journal has.
  A wave that the account removed while it was followed is left out until `follow` starts again, whichever account signs in meanwhile.

## Consequences

- The yard needs no data migration: a wave's end may be missing, an attempt says whether its content came, and a table `tallies` keeps what a followed wave counts, so a change of rows alone leaves the wave with its workflow as it is.
- Drawing a running wave is a change of the page. A page that subscribes to one reads it again at each change, which P3 does not count, so that change weighs what it reads.
- `follow` is started by the operator; nothing starts it with the machine (Y4).
- A yard open to everyone still needs what ADR-0003 lists.
