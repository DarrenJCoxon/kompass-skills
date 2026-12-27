---
name: kompass-run
description: Run a sequence of Kompass work units unattended, write the sequence hand-over and quality audit for the operator's walkthrough, and record walkthrough feedback. Use for "run", "continue", "hand over sequence N", "I'm ready to try it", or "record the walkthrough".
---

# Run a sequence

Work runs in **sequences** ending at a walkthrough. Each sequence ends with a written hand-over and quality audit; the next sequence starts from that record and the operator's feedback.

## Start a sequence

Check once:
- `plan.md` is approved, `main` is green, and the previous sequence is `walked-through` (if `handed-over`, only walkthrough fix units added to it run).
- Any `## Before this sequence starts` checkboxes in the sequence file are ticked (`- [x]`) on `main`.
- Repo branch protection is intact (required check, up-to-date branches, auto-merge enabled, no admin bypass).
- Visual / Playwright screenshot workflows (such as `Pictures`) are opt-in only (`workflow_dispatch` or an explicit PR label such as `pictures`) — never auto-triggered on every `pull_request`, so they do not starve self-hosted CI runners or block required checks from draining. Run them only when explicitly requested or when a screen-level visual change genuinely requires Linux baseline updates.

Start the runner container on the server named in `plan.md`:
```
ssh <runner> '~/kompass-skills/runner/start.sh <owner/repo> --hours 8 [--parallel 2]'
```
Follow with `ssh <runner> docker logs -f kompass-<repo>`. Each ready unit runs in a fresh session via `/kompass-build WU-NNNN`. A parked unit does not stop unrelated units. When every unit is delivered or parked, the runner runs a final session to write the sequence hand-over.

## Hand over a sequence ("hand over sequence N")

Update `docs/kompass/sequences/S-NN-….md` from the unit hand-overs, merged code, and CI:
- **Hand-over:** what was achieved (1 sentence per unit), parked units with decisions needed, state of `main`, quality summary, known issues, and where the next sequence starts.
- **Quality:**
  1. Run `node <kompass-skills>/scripts/quality-report.mjs docs/kompass --sequence N` (on runner: `/opt/kompass/scripts/quality-report.mjs`) on up-to-date `main` and paste its output unchanged.
  2. Run `kompass-auditor` cold over the sequence's commit range (`<first>..<last>`), unit list, and `modules.md`. Paste its scores, stranger test, guard counts, and concerns unchanged.
  3. Add 2–3 plain-English sentences on whether code quality is improving or regressing and what to fix first.
- **Walkthrough guide:** exact setup steps (branch/update/seed/accounts/start command), one part per delivered unit with clicks and **You should see** / **It's wrong if**, regression checks, and known/parked items.

Set `status: handed-over` and land in a PR titled `S-NN: hand-over` via `scripts/merge-when-green.sh`. End with the GitHub link to the sequence file, the overall quality light, and the full walkthrough guide (this goes to the operator's phone).

## Walkthrough & recording

- **Prepare ("I'm ready to try it"):** back up any uncommitted local work on a dated branch, update to `origin/main`, render `plan.html`, start the app with seeded data, and show the walkthrough steps.
- **During the walkthrough:** keep one owner per change — report findings to the monitor/coordinator, turn code fixes into `Defect:` units in the current sequence (fast lane, no hand-over rewrite), and track `<finding> → <unit/answer> → <status>` in the sequence's **Walkthrough** section.
- **Record ("record the walkthrough"):** quote the operator's feedback and date, record pass/fail per step, turn remaining issues and chosen quality concerns into units, set `status: walked-through`, and land in a PR titled `S-NN: walkthrough`.

## Stopping early

Create `docs/kompass/STOP` on `main` to stop after the current unit, or `docker stop kompass-<repo>` to stop immediately (the in-progress branch is preserved).
