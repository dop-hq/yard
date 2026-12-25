# ADR-0004: posts — the yard sends what its operator approved to X

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-25 |
| **Package** | `hosted/` and `dop_yard.posts` · amends Y2 and Y3 of ADR-0001, H1, H3 and H6 of ADR-0002 and P5 of ADR-0003 |

## Context

The operator wants short public posts about the project: what a wave delivered, and what an experiment or a retro taught.
The text comes from a coding session or from a finished wave, both on the machine, and the operator reads it wherever they are, often on a phone.
The hosted yard already has a sign-in and a page there.

## Decision

A **post** starts as a draft that the operator's command line keeps on the yard (`dop-yard post add`).
The operator reads retros and drafts in views of their own, beside the view of the waves; visitors see invented ones that are never stored.
There they copy a draft to post it by hand and mark it posted, or, on a yard that can post, have the yard send it to X.
WorkOS Pipes holds the X account's token and renews it.
`dop-yard post add --local` sends nothing and prints the text, to post by hand.

## Premises

**X1. The operator alone.**
Only `YARD_OPERATOR` creates, reads, changes, approves and removes posts. An account that may keep waves may not post.

**X2. Nothing goes out unread.**
The yard sends a post only after an approval that carries the very text it sends.
The command line has no approval command.
This is a habit the tools support, not a boundary: whoever holds the operator's session file can call the approval of the yard directly.

**X3. A post goes out at most once.**
A draft has a key, such as `wave:<run id>`, and the key of a post that is on its way, posted or unknown takes no new text.
When X's answer leaves open whether it took the post, the post stays `unknown`; the yard never sends again by itself.

**X4. A post is public text.**
It is free text, so H1's allowlist cannot vouch for it.
The command line refuses a text in which `dop_yard.details` recognises a path, an address, a key or the user's name, also inside a web address, and an address that carries a user or a credential; the patterns know forms, not meaning, and the operator reads the rest.

**X5. The secrets stay at their services.**
The deployment holds the WorkOS secret key in `WORKOS_API_KEY`, or `none` for a yard that does not post.
The X app's client secret is set at WorkOS, and the X token never reaches the page or the machine.

**X6. An evaluation leaves the machine as figures and learnings.**
`dop-yard post evaluation` copies the figures of the file's `summary` that `dop_yard.posts.FIGURES` names, and the learnings the operator gives it, checked like a post.
The report itself, with its paths, branches, accounts and task details, stays on the machine.
Only the operator reads and writes evaluations.

**X7. A wave drafts only when the policy asks.**
The notifier `post` runs only where `policy.yaml` names it (Y4).
For a wave that landed, it starts `dop-yard post add` as a process of its own, which reaches the yard with the operator's session and writes what it says to `~/.local/state/dop/yard-post.log`.
The draft holds counts, the duration and the estimated cost, and no task, path or name.
So besides the commands of P5, this process reaches the network and writes files (Y2, Y3).

**X8. The operator's posts and evaluations are not charged.**
Only the operator stores them, each is at most 2000 characters, and they stay outside the quota and the monthly allowance of P3.

## Considered options

- **OAuth 1.0a keys as deployment secrets.** X disables OAuth 1.0a for new apps.
- **OAuth 2.0 in the yard itself.** It needs a flow to connect the account and a store for refresh tokens that rotate. Pipes does both.

## Consequences

- A deployment needs `WORKOS_API_KEY`.
- The operator connects the X account once, at the address `npx convex run posts:connect` prints, after setting up the `x-com` provider in the WorkOS dashboard.
- X charges per post, more for one with a link.
- The yard reaches two more services from its functions: WorkOS Pipes and X. The page reaches neither.
