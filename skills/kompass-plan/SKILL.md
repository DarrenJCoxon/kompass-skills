---
name: kompass-plan
description: Plan a project or phase with the operator — brief, module map, architecture, UI/UX decisions, decision records, and sequences, ending in one approval. Use at the start of a project or phase, or when re-planning.
---

# Kompass planning

**Plan with the operator.** Propose, show, and ask; the operator decides. Record a decision only once the operator approves it (or when carrying over an existing approval).

Records live in `docs/kompass/` (create from `templates/` if missing). `plan.html` is generated (`node <kompass-skills>/scripts/render-plan.mjs docs/kompass`) and gitignored. Resume at the first incomplete stage.

## Stage 0: Carry over existing plans (if any)

If plans, units, decisions, or mockups already exist, list them in one plain-English table by area and let the operator decide what to keep, update, merge, split, or drop. Carry approved content across unchanged and record the summary under `## Carried over` in `plan.md`.

## Stage 1: Brief (`plan.md`)

Agree in plain English:
- **What this will achieve** (1–3 sentences) and **who it is for**.
- **Done looks like:** 2–5 results the operator can verify in the running product.
- **Not in this phase** and **Phases** (in order, with this phase marked).

## Stage 2: Module map (`modules.md`)

Map the system into deep modules with small front doors (~6 entries max). For each module record: **Purpose**, **Front door**, **Owns** (disjoint files/folders), **Depends on**, and **Must always be true** (`— proved by <test>`).

Enforce the map mechanically with a **boundary check** (e.g. dependency-cruiser, eslint-plugin-boundaries, or import-linter) that fails CI on front-door breaches, cycles, or new inline suppressions, and list it as a protected check in `CLAUDE.md`.

## Stage 3: Architecture (`architecture.md`)

For each key journey, include a `mermaid` flow diagram, where data is stored/checked/exported, the core data model, where privacy/access/accuracy rules are enforced, and external failure modes.

Record real architectural choices in `decisions/` (`node <kompass-skills>/scripts/next-id.mjs D`) once the operator picks an option.

## Stage 4: Design system & UI decisions (`mockups/`, if UI)

For projects with a UI, establish mechanical guards before building screens:
- **One tokens file** (colours, typography, spacing, radii) + a **raw-value test** that fails CI on hardcoded values (with a ratchet count file for existing codebases).
- **Shared components** for repeated patterns (tables, headings, drawers/dialogs) + concise UI and language rules linked from `CLAUDE.md`.
- **Interactive mockups** (`mockups/<short-name>.html`) only for UI decisions with genuine alternatives: show 2–3 switchable variants, link the project's live tokens/stylesheets (never stale copies), compare against the live product (`<meta name="kompass:compared" content="...">`), and record the winning variant in `decisions/`.

## Stage 5: Sequences, self-check & one approval

Group the phase into **sequences** (usually 3–6 units each) ending at a point the operator can walk through.

Self-check once: every "done looks like" is reachable, modules don't overlap, every "must always be true" names its test, and UI guards/mockups are accounted for. Render `plan.html` and ask the operator for **one plain-English approval** (what it achieves, done looks like, how it works). Record their exact approval in `plan.md`, then write units with `kompass-units`.

Land a planning session's records in **one** pull request (push the branch as you go so `next-id.mjs` sees taken IDs). Speak to the operator in plain English without unnecessary jargon.
