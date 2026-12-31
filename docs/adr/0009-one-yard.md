# ADR-0009: one yard — `follow` and `push` send to the yard they started with

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-30 |
| **Package** | `dop_yard.account` and `dop_yard.follow` · amends P6 as [ADR-0005](0005-follow.md) states it |

## Context

The session file names the yard, and `dop-yard login --yard <url>` in another terminal writes it at any time.
A `follow` that reads the yard from it at every call sends the running wave to the new yard from then on, and with details the prompts, outputs and sessions of every ended attempt.
The question that `login` asks before it signs in at another yard does not speak of a running `follow`, so nobody approved that content for that yard.
A `push` reads and scrubs its wave before its first call, which takes a while for a large one, and sends such a wave in several calls.
`details` in `yard.toml` names no yard, so it approves content for none in particular.

## Decision

The start of a command is the approval, and it holds for the yard of the session at that moment.
A `follow` keeps to that yard and ends with a message once the session is for another one; a new start approves the yard that is signed in then.
A `push` takes that yard before it reads the wave and sends all of its parts there.
Every call takes the yard and the token from one read of the session and compares that yard with the expected one before anything is posted, so a sign-in between two calls of one look sends nothing either.
A new sign-in at the same yard goes on, also as another account.

Two other ways are not taken:

- A yard named in `yard.toml` for which `details` holds, with metadata only for any other: it adds a setting that has to agree with the session.
- `follow` that goes to the new yard, and `login` and the documentation that say so: the content of a running wave then leaves for a yard by a command that does not name it.

## Amended premises

**P6. Content leaves the machine only when asked, and for one yard (H1, H7).**
`follow` sends what `push` sends, through the same allowlist: metadata.
Content goes only with `--details`, or for the runs directories that the operator's settings name, through the same replacements, and once per attempt after it ended.
The settings, `~/.config/dop/yard.toml`, give `follow` and `push` their runs directories, details and names to hide.
Details can be on for named directories only, such as a toy repository, and a command line option wins over the file.
`dop-yard` only reads the file, and a key it does not know stops the command, so a typing error sends nothing.
What `follow` and `push` send, content and metadata, goes to the yard of the session they started with, and to no other.

## Consequences

- A `follow` that starts after a sign-in at another yard sends there, content included as the settings say, also when a supervisor starts it.
- A `follow` that ends this way exits with code `1`, as on other failures, so a supervisor that restarts it approves the new yard for its operator.
- A sign-in that goes to another yard and back between two looks does not end `follow`.
- The yard is compared as the address that `login` keeps, so another address of the same deployment counts as another yard.
- `dop_yard.account.AccountAt` is what `follow` asks of the account; it holds the yard.
