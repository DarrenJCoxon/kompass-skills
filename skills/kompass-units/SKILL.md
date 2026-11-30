---
name: kompass-units
description: Write Kompass work units from an approved plan — short briefs with criteria, proving tests, owned files, and dependencies. Use after kompass-plan is approved, or when adding a defect or follow-up unit.
---

# Kompass work units

A work unit is the brief a fresh unattended session builds from with no other memory. Keep each brief to ~1 page; detail lives in `modules.md`, `decisions/`, and `mockups/`.

Create each unit from `templates/unit.md` as `docs/kompass/units/WU-NNNN-<short-slug>.md`. Allocate IDs with `node <kompass-skills>/scripts/next-id.mjs WU` (`--count n` for several) and push the branch immediately so numbers are reserved. Land all records from one session in **one** PR (never one PR per unit).

## Unit structure

Front matter:
- `id`, `title`, `phase`, `sequence`, `module`, `status: waiting`
- `depends:` unit IDs in `units/` that must merge first (drop already-done dependencies)
- `owns:` narrow files/folders this unit may edit (used for parallel scheduling; empty `owns:` runs alone)
- `alone: true` only when it must not run beside another unit (e.g. live model evals)
- `foundation: <name>` when changing a shared foundation's front door (prevents two units with the same tag running in parallel)
- `mockup:` and `decisions:` if applicable

Body:
- **Outcome:** 1–2 sentences on what is true when done.
- **Done looks like:** checkboxes, each ending `— proved by <test file or command>`.
- **Not in scope:** what not to touch.
- **Approach:** 3–6 sentences naming the owning module front doors.
- **Hand-over** and **Log:** left empty for the builder.

## Cutting principles

- **One capability per unit**, usually inside one module. Prefer fewer, complete units over fragments.
- **Guards and front-door changes come first** (boundary check, design-system guards, or large-file splits before feature work that depends on them).
- **Honest `owns` and real `depends`:** include tests/callers the unit will touch; only add a dependency when code from the earlier unit is actually required.
- **UI units** point at an approved mockup in `mockups/` (if applicable) and prove design-system compliance via the project's token/integrity checks.
- **Operator prerequisites up front:** if any unit in a sequence needs an env var, secret, or external setup only the operator can do, list it as `- [ ]` checkboxes under `## Before this sequence starts` in `docs/kompass/sequences/S-NN-<slug>.md` (the runner waits until ticked).

## Defects & follow-ups

- **Walkthrough findings & red main checks:** add as a unit in the current sequence (`Defect: <what goes wrong>`), first criterion = failing reproduction test.
- **Never re-scope a merged unit;** write a new one. Carried-over units keep their original ID; dropped units get `status: dropped` with a log reason.

## Self-check & render

Verify coverage of `plan.md`, no dependency cycles, valid `depends:` IDs, and a proving test on every criterion. Render locally with `node <kompass-skills>/scripts/render-plan.mjs docs/kompass`. New units on an approved plan do not need re-approval unless they change the approved outcome.
