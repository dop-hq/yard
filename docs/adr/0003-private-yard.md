# ADR-0003: a private yard — the hosted yard behind a sign-in

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-24 |
| **Package** | `hosted/` · amends H1, H3, H6 and H7 of ADR-0002 for a private yard |

## Context

The hosted yard of [ADR-0002](0002-hosted-yard.md) is public, so the waves of private work stay off it.
Those are the waves an operator wants to look at from a phone.
ADR-0002 names the sign-in they need as a further decision; this is that decision.

## Decision

A yard is **public** or **private**, and one code base serves both.
Each yard is a Convex project of its own, so a private wave and a public page never share a database.
ADR-0002 holds for both; the premises below amend it for a private yard.

## Premises

**P1. A deployment says who may read, or it does not deploy.**
`YARD_READERS` is `everyone` or a list of WorkOS user ids, and `WORKOS_CLIENT_ID` is a client or `none`.
Convex refuses functions whose declared variables are not set, so a forgotten variable stops a deployment and opens nothing.
Every value of `YARD_READERS` other than `everyone` is read as a list, so a typing error closes a yard.

**P2. The server decides, for every query.**
Every public function asks `admit` before it reads, except `access:me`, which tells visitors their own id and whether they are admitted.
A sign-in alone admits nobody: WorkOS says who somebody is, `YARD_READERS` says who may read.
The page's files are public in both modes and hold no wave.

**P3. Readers read (H3).**
A private yard has no public write either; recordings enter as in ADR-0002.

**P4. The operator chooses the content (H1, H7).**
A private yard may hold the recordings of private waves.
The export and its allowlist stay the same, and prompts, outputs and sessions still leave the machine only with `--details`.
Behind a sign-in they are readable for the readers, and for Convex and everyone with access to the Convex project, so `--details` stays a decision for each wave.

**P5. WorkOS joins the outside services (H6).**
The page of a private yard connects to `api.workos.com` for the sign-in; the page of a public yard names no such host in its Content-Security-Policy.

**P6. The refresh token lies in the browser's storage.**
WorkOS can keep it in a cookie only for a domain of the operator, and a yard on `convex.site` has none.
A script on the page's origin could read it there; the Content-Security-Policy allows the page's own scripts only, and every dynamic text passes `esc()`.
A yard with a domain of its own should use the cookie instead.

**P7. A command for the private yard cannot reach the public one.**
`npm run private` takes its target from `hosted/.env.private.local` alone, and refuses to deploy or store when that deployment is open to everyone, says nothing about its readers, names another WorkOS client, or is the one that `hosted/.env.local` names.
It does nothing when the deployment does not answer.
A public yard is safe from it once `YARD_READERS` says `everyone` there, so that comes before the setup of a private yard.

## Consequences

- An existing public yard needs `YARD_READERS=everyone` and `WORKOS_CLIENT_ID=none` before its next deployment.
- A private yard shows ended waves, as the public one does. Showing a running wave needs a write path from the machine, which stays a further decision.
- Removing somebody takes one change of `YARD_READERS`; Convex then refuses their next read, also on a page that is open.
