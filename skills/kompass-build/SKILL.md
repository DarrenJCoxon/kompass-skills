---
name: kompass-build
description: Build one Kompass work unit end to end — failing test first, build in the owning module, local checks, independent review, pull request, and written hand-over. Use for "build WU-NNNN", "build the next unit", or when kompass-run starts a unit.
---

# Build one Kompass unit

The same rules hold on the runner and interactively: sessions coordinate only through pushed branches and pull requests.

If the unit is `next`, run `node <kompass-skills>/scripts/next-unit.mjs docs/kompass` and build the id it prints (or report why none is ready).

## 1. Start (scripted pre-flight)

Run `node <kompass-skills>/scripts/prepare-unit.mjs docs/kompass WU-NNNN` (on the runner: `/opt/kompass/scripts/prepare-unit.mjs`). It fetches `origin/main`, resumes or creates `kompass/WU-NNNN-<slug>`, marks `status: building`, opens/reuses the draft PR, runs `in-flight.mjs --check`, and writes `.kompass/context-WU-NNNN.md`.

- Read `.kompass/context-WU-NNNN.md`, `docs/kompass/plan.md`, `CLAUDE.md`, and any decisions/mockup the unit names.
- On a resumed branch, read its log, hand-over, and any lander comment on the PR first.
- If `prepare-unit.mjs` exits `3` (an earlier unit holds shared files): log `<date time> waiting for WU-NNNN to land (shares <files>)`, push, run `in-flight.mjs --wait` until exit `0`, then merge `origin/main` and proceed.
- Take any new record ID from `node <kompass-skills>/scripts/next-id.mjs D` (or `WU`). Push record updates while the PR is a draft.

## 2. Build

- **Pre-implementation impact scan (avoid multi-round stalls):** Before writing code on any unit touching access control, roles, schemas, or shared doors, grep all callers/read doors across the repo so every affected door is covered on Round 1. If a non-locked file outside `owns` must be updated to keep a security, privacy, access, or correctness invariant whole, **expand `owns` in the unit file immediately, log why in `## Log`, and implement it** — never stall or park solely because a non-locked file was omitted from the initial `owns` list.
- **Failing test first.** Write or extend the proving test for each criterion and confirm it fails before implementing. For a defect, reproduce it first; if unprovable, park with evidence.
- **Own the change directly.** Edit inside the unit's owned files and owning module front doors; reuse existing helpers and design tokens. Follow the project's `CLAUDE.md` (and any UI/language rules it links).
- **Enforce Security Benchmarks (`CLAUDE.md`):** route every AI/LLM call through the single model door (`gate`); keep all persistence behind `gate.*` (never direct DB access from routes or server actions); enforce caller auth, tenant (`school`), role, and ownership server-side with failing-first negative-access tests (401/403 cross-school, wrong-role, self-confirmation); validate API inputs with strict `zod` schemas, follow envelope encryption/key hygiene on PII stores, and keep audit logs PII-free.
- **Consult `modern-web-guidance`** for non-trivial HTML/CSS/client-side JS work.
- **Never loosen a check:** never weaken test expectations, lint/type/boundary/token rules, scanner settings, locked files, or add inline suppressions (`eslint-disable`, `@ts-ignore`, `# noqa`). If a protected file must change, park and ask the operator.

## 3. Check locally (lean testing — never over-test)

- **Batch your proving tests into ONE command:** run ONLY the unit's own proving test file(s) together (`node <kompass-skills>/scripts/run-lean.mjs -- pnpm vitest run <file1> <file2>`) so DB bootstrap runs once and noisy progress/migrate logs are compressed. Never run unrelated test suites or the full test suite locally — CI runs the full suite.
- Run `node <kompass-skills>/scripts/preflight-check.mjs` in the worktree (runs `size-check`, `typecheck`, `lint`, `deadcode`, and `route-security-guard` in one shot) **before** invoking `kompass-reviewer`.
- Run any CI security scanner (e.g. Semgrep) over changed files if configured.
- For UI changes, run only the covering browser spec (`-g "<test name>"` while iterating, full spec once at the end) and compare against the approved mockup.
- **Visual / Playwright screenshot workflows (CI):** keep visual snapshot workflows (such as `Pictures`) opt-in only (`workflow_dispatch` or an explicit PR label such as `pictures`) — never auto-triggered on every `pull_request`. Automatic screenshot runs starve self-hosted CI runners and block required checks from draining. Only run visual snapshot workflows when explicitly requested or when a screen-level visual change genuinely requires Linux baseline updates.

## 4. Review

Run `node <kompass-skills>/scripts/review-pack.mjs <worktree> docs/kompass WU-NNNN` to assemble `.kompass/review-pack-WU-NNNN.md` (unit criteria, changed-file token budgets, conditional `GOTCHAS.md` rules, exported symbols, and capped diff) and send that single pack to `kompass-reviewer` (**always on Gemini 4 Neon** — high effort for privacy, access, security, or figures; medium for routine diffs). Use Hydrogen subagents only for codebase research or lower-order mechanical edits, never for design, planning, or review.

- Fix blocking findings, then re-run `review-pack.mjs <worktree> docs/kompass WU-NNNN --since <last-reviewed-sha>` and re-send **only the fix review pack and prior findings**. If a blocking finding requires touching a non-locked file outside `owns`, expand `owns` in the unit file, log why, and fix it in the same round rather than parking.
- **Convergence-aware review cap:** Aim to clear in 1–2 rounds (3 for privacy/access/security/figures). If blocking findings are strictly decreasing each round (e.g. 6 → 2 → 1), allow up to 2 extra convergence rounds (max 5) to finish cleanly instead of parking right before the finish line; park early if the same blocker repeats without progress. Non-blocking or `rare` findings become follow-up units.
- Review stays valid across `origin/main` merges or record-only edits.

## 5. Hand-over & deliver

Fill in the unit's **Hand-over** section concisely:
- **What changed**, **Tests** (pass counts), **Review** (verdict, rounds, fixes), **Decisions**, **How to try it**, **Known issues and follow-ups**, **For the next unit**, and **Evidence** (report every failure plainly; soften nothing).

Set `status: delivered`, add `pr:`, and log it. Then run `node <kompass-skills>/scripts/deliver-unit.mjs <worktree> docs/kompass WU-NNNN` (commits, pushes once, updates PR title/body, verifies `headRefOid`, marks ready, and posts `Kompass review: APPROVE` in one command).
- **When `KOMPASS_LANDER=1` (default on runner):** hand over to the lander, remove the worktree (`reclaim-worktrees.sh`), and stop.
- **Without `KOMPASS_LANDER=1`:** follow `skills/kompass-build/direct-landing.md`.
- Only touch your own unit file, new `decisions/`, and follow-up units (never commit `plan.html` or edit sequence files).

## Parking & operator stops

Park only for an operator stop below, an unresolved privacy/access/security/figures finding, or CI still red after rethinking:
- Set `status: parked`, write a **Parked** note (blocker, evidence, decision needed), open a small `WU-NNNN: parked` PR for the unit file only, keep the code branch, and close the draft PR with a link (never `--delete-branch`).

**Operator stops:** a locked file, an unprovable cause, a change to the approved outcome, a destructive data change, spend, or an irreversible external action. Decide and record everything else yourself.
