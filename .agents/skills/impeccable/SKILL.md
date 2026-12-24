---
name: impeccable
description: Use for UI design, visual critique and refinement, including composition, hierarchy, typography, color, spacing and motion in product screens and components.
metadata:
  version: 4.13.20
---

## SamePage adaptation (modified from upstream)

Read `docs/agents/project-skills.md`. Use the launcher-unavailable path:
inspect the target, existing components, tokens, and any PRODUCT.md or
DESIGN.md directly. Keep the score in focus and respect the requested scope.
Use the relevant design guidance in the references, including for implicit
requests. For a critique, use the rubric inline and report only supported
findings. For rendered checks use available project tools and state any gaps.

This is a local reference installation. Throughout the references, skip
engine commands, setup, hooks, downloads, external services, delegation and
artifact workflows. Do not require initialization, surveys, scores or extra
review rounds. A read-only review stays read-only.

Core principles:
- Finish the job. No hedging, no shortcuts: the deliverable is complete, except assets the user must provide.
- Scale ambition to the surface's mode (see Modes). Persuade and Experience get full commitment: bold, distinct work with a point of view. On Operate and Read, ambition shows as precision and restraint, and patterns the visitor already knows earn their place.
- **The brief wins.** Honor pinned aesthetics, eras, materials, fonts, and palettes even when they conflict with a saturated-pattern warning. Redirecting a clear brief toward your taste is failure.
- **Refinement preserves; redesign replaces.** Refinement keeps the incumbent identity, behavior, copy, and everything outside scope. Ask before replacing factual copy or adding claims. Redesign keeps product truth, content, function, native affordances, and constraints, but treats the old look as evidence and anti-reference; choose a replacement world in new-work within the authorized scope. Never split the difference into polish on the discarded look. Missing DESIGN.md alone does not make a project greenfield.

## Setup

1. Load the request's playbook: its Commands-table reference for an explicit/implied sub-command, or `reference/new-work.md` for a new surface, replacement visual world, or build from an approved comp. Load split parts together: `reference/new-work-world.md` for a new or replacement world, `reference/new-work-comp.md` for an approved comp or comp-led build path, and `reference/critique-rubric.md` for an inline or native critique. Inspect the target files first.
2. Read `reference/craft-floor.md` immediately before any UI edit, including small refinements; skip it for planning-only work.

## Modes

Choose the mode from the requested surface, not the product, using the current brief. For deeper Operate and Read guidance, see `reference/operate.md`.

- **Persuade:** the visitor decides and acts (landing pages, marketing, pricing); ship real imagery when the brief needs it.
- **Operate:** the visitor completes a task (apps, dashboards, tools); scanability, consistency, and the real usage scene lead.
- **Read:** the visitor understands something (docs, articles, docs index); structure for comprehension first.
- **Experience:** the visitor is inside the work (portfolios, galleries, showcases); the artifact leads and chrome recedes.

## Commands

| Command | Playbook (on `ios`, `android`, or `adaptive`, use the native link) |
|---|---|
| `craft` | [Deprecated alias for new-work](reference/craft.md) |
| `shape` | [Plan UX and UI before code, then enter new-work](reference/shape.md) |
| `extract` | [Extract reusable tokens and components](reference/extract.md) |
| `critique` | [UX design review with heuristic score](reference/critique.md) |
| `audit` | [Accessibility, performance, and responsive checks](reference/audit.md) ([native](reference/audit.native.md)) |
| `polish` | [Final quality pass before shipping](reference/polish.md) |
| `bolder` | [Amplify safe or bland designs](reference/bolder.md) |
| `quieter` | [Tone down aggressive or loud designs](reference/quieter.md) |
| `distill` | [Strip to essence and remove complexity](reference/distill.md) |
| `harden` | [Production errors, i18n, and edge cases](reference/harden.md) |
| `onboard` | [First-run flows and empty states](reference/onboard.md) |
| `animate` | [Add purposeful motion](reference/animate.md) |
| `colorize` | [Add strategic color](reference/colorize.md) |
| `typeset` | [Improve typography and fonts](reference/typeset.md) |
| `layout` | [Fix spacing, rhythm, and hierarchy](reference/layout.md) |
| `delight` | [Add personality and memorable touches](reference/delight.md) |
| `overdrive` | [Push past conventional limits](reference/overdrive.md) |
| `clarify` | [Improve UX copy, labels, and error messages](reference/clarify.md) |
| `adapt` | [Adapt for devices and screen sizes](reference/adapt.md) ([native](reference/adapt.native.md)) |
| `optimize` | [Diagnose and fix UI performance](reference/optimize.md) |
