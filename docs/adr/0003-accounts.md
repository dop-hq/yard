# ADR-0003: accounts — everyone keeps their own waves on the hosted yard

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-24 |
| **Package** | `hosted/` and `dop_yard.account` · amends Y2 and Y3 of ADR-0001, and H1, H3, H6 and H7 of ADR-0002 |
| **Amended by** | [ADR-0005](0005-follow.md): `follow` sends running waves (P5, P6 and the last consequence); [ADR-0008](0008-one-follow.md): `follow` writes a lock file (P5); [ADR-0009](0009-one-yard.md): `follow` and `push` send to the yard they started with (P6) |

## Context

The hosted yard of [ADR-0002](0002-hosted-yard.md) is public, so the waves of private work stay off it.
Those are the waves an operator wants to look at from a phone.
ADR-0002 names the sign-in they need as a further decision; this is that decision.

A first draft kept private waves in a Convex project of their own, readable for a list of people.
It would have needed a deployment per operator, and it let nobody else try the yard with waves of their own.

## Decision

The hosted yard has accounts.
Somebody signs in with WorkOS AuthKit, on the page or with `dop-yard login`, sends ended waves with `dop-yard push`, and is the only one who sees them on the page.
Visitors without a sign-in see the public demo, as before.

## Premises

**P1. The owner comes from the token.**
Every wave has an owner, the WorkOS user id of the account that sent it; a public wave has none, and only the operator can store one (ADR-0002, H3).
Convex checks the token's signature and issuer, and each function takes the owner from the token, never from an argument.
All applications of a WorkOS environment share one issuer, so a function also checks the token's `client_id`; a token made for another application counts as none.
A wave of another account is as absent as one that never was, also when both carry the same run id.

**P2. A deployment says who may keep waves, or it does not deploy.**
`YARD_ACCOUNTS` is `everyone` or a list of WorkOS user ids, `YARD_OPERATOR` one id or `nobody`, and `WORKOS_CLIENT_ID` and `WORKOS_ISSUER` name a client and its issuer, or `none`.
Convex refuses functions whose declared variables are not set, so a forgotten variable stops a deployment and opens nothing.
Any value of `YARD_ACCOUNTS` but `everyone` is read as a list, so a typing error closes the yard for new waves.
The page offers the sign-in in either case; an account that is not listed sees the demo, and its own id to pass on to the operator.
An account that is no longer listed can still remove its waves.

**P3. What is stored and sent has limits, inside Convex's Free plan.**
An account keeps `10 MB` and sends `15 MB` in a calendar month; the operator keeps `200 MB` and sends `150 MB`; all other accounts together keep `200 MB` and send `60 MB`.
Sizes count as Convex counts them, with every index as a copy of its table.
The plan holds 0.5 GB and moves 1 GB a month; a byte that is sent moves up to three times, when it is written, read and deleted.
Removing waves gives room back, but no new allowance for the month.
What people read is not limited: opening the page reads up to about 0.2 MB, so the rest of the month's 1 GB is enough for some 2000 visits to an account, and more to the demo, which Convex can answer from its cache.

**P4. A full account drops its oldest waves.**
It does so when the new wave is complete, and `push` names the waves that went.
The runs on the machine stay, so nothing is lost that cannot be sent again.

**P5. The network belongs to four commands (Y2, Y3).**
`login`, `push`, `remove` and `logout` reach the network, and only they write a file, the session.
The view, the workflow view and `--export` stay offline and read-only; `dop_yard.account` holds all network code, and the server does not import it.

**P6. Content leaves the machine only when asked (H1, H7).**
`push` sends what `--export` prints: metadata, through the same allowlist.
Prompts, outputs and sessions go only with `--details`, through the same replacements.
An account may hold private waves, but not secrets: whoever has access to the Convex project can read them, so the content is not hidden from the operator of the yard.

**P7. A session is a credential.**
The command line signs in with the device flow, so it never sees a password and works on a machine without a browser.
It keeps the session in `~/.config/dop/yard-session.json`, readable for its user only, sends the token only to the yard it signed in at, over `https`, and follows no redirect.
Nothing in the token names that yard, so whoever runs it could use the token at another yard with the same WorkOS client; `login` therefore asks before it signs in at a yard other than the project's.
WorkOS takes each refresh token once, so a lock lets one process renew it.
The page keeps its refresh token in the browser's storage, because WorkOS can use a cookie only for a domain of the operator, and `convex.site` is none.
A script on the page's origin could read it there; the Content-Security-Policy allows the page's own scripts only, and every dynamic text passes `esc()`.

## Before a yard opens to everyone

`YARD_ACCOUNTS=everyone` needs three things that a yard for its operator does without:

- **A production environment at WorkOS.** The staging environment is not meant for real users; production needs a payment method, also while it costs nothing.
- **A page about privacy.** It says what is stored, where (Convex in the United States), who can read it, and how to remove it.
- **The end of an account.** `dop-yard remove --all` removes the waves; the WorkOS user and the usage counters of the account stay. Deleting them needs a WorkOS API key on the server.

## Consequences

- A deployment needs `WORKOS_CLIENT_ID`, `WORKOS_ISSUER`, `YARD_ACCOUNTS` and `YARD_OPERATOR`; a yard without accounts sets the first two to `none` and the others to `nobody`.
- The demo does not wait for WorkOS: the page asks it for a session only when somebody signed in on that browser before.
- `push` sends ended waves. Showing a running wave is a further decision, because it would send again and again within the monthly allowance.
