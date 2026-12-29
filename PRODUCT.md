# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

A solo developer who works with coding agents, pays for several subscriptions, lives in the terminal and does not want to babysit them; also developers who are new to agentic coding, for whom the views explain themselves. The author is the first user; the tool is made for the public, and small teams are a possible later audience.
As the operator of dopflow this is the person who writes a workflow, runs waves of it on their own machine for minutes to hours, and changes the workflow between waves.
The same person, or a colleague they hand the workflow to, also reviews a workflow before running it or after changing it, without reading its YAML.

## Product Purpose

`dop-yard` is the companion view of `dop flow`: a read-only local view, and a hosted yard.
Its live view shows a wave: every lane over time, why a lane waits or loops, and each attempt's input, output and session.
Its static workflow view shows a workflow before or between runs: what each flow and step does, what runs where, which rules apply, what flows between steps, what each agent step is told, and what `dop validate` says.
Success is an operator who understands a wave or a workflow at a glance and acts through a `dop` command the page shows.

The hosted yard replays recordings on a phone or desktop: a demo for everyone, and for somebody who signs in the waves of their own account.
Its operator alone also reads retros (figures and learnings of evaluations) and post drafts in views of their own, copies a draft to post it by hand, or, on a yard set up for it, has the yard send it to X; visitors see invented retros and posts (ADR-0004, proposed).

## Positioning

The views read only what dopflow itself hands out through `dopflow.plugin`, so the page, `dop status`, `dop plan` and `dop validate` never disagree.
A wave is drawn the way a railway dispatcher reads a timetable, with time as its axis, not as a node graph with status badges.

## Operating Context

The local view:

A local developer machine (Linux, WSL), a browser on `127.0.0.1`, next to a terminal running `dop`.
Waves run unattended; the operator checks in, follows one lane, and types the command the page shows.
A workflow is reviewed before a wave starts and after it is edited, often with large workflows (six flows, dozens of steps, long prompt templates).

## Capabilities and Constraints

- The local view is read-only: writes no file, journal event, lock or cache; every action stays a `dop` command (ADR-0001 Y2).
- Loopback and offline: binds `127.0.0.1`, answers only a loopback `Host`, names runs by id, loads nothing from outside (Y3).
- Opt-in companion: runs only while the operator runs it (Y4).
- Every fact comes from dopflow through `dopflow.plugin`; a missing fact is added to `dopflow.run_read` first (Y1).
- The inside of a session is read through the harness adapter's log reader (Y5).
- Vanilla HTML, CSS and JS without a build step; every dynamic text passes `esc()`.
- The hosted yard (`hosted/`, ADR-0002) is a second, public surface for a phone: a replayed recording with the lanes, the reason a lane is parked, and the wave's duration and cost. It holds metadata, and the content of attempts only for a wave the operator exports with `--details`; somebody who signs in sees the waves of their own account there (ADR-0003); the constraints above on network, loopback and vanilla pages bind the local view, not it.
- The hosted yard also keeps retros and post drafts, which its operator alone reads and changes (ADR-0004).
- Terms: those of `CONTEXT.md`, one term per concept.

## Evidence on Hand

Real waves and workflows exist only on the operator's machine and stay there: docs, screenshots, tests and commits use sample workflows and simulated waves.

## Product Principles

1. dopflow owns the facts; the yard arranges and draws them.
2. The local view shows and never acts: an action is a command to copy.
3. Nothing leaves the machine or goes public without the operator's say.
4. Dense and legible at a glance with many lanes or many steps.
5. Colour carries state, nothing else.
