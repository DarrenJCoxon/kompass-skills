// Pure selection, state tracking, and prompt building for the always-on PR auto-fixer (scripts/pr-fixer.mjs).
// Picks up failed auto-merge PRs (both non-unit feat/fix/perf PRs and unit PRs bounced to draft after the
// sequence runner has exited) so CI failures and merge conflicts self-heal without human babysitting.

const MIN = 60_000;
export const DEFAULT_GRACE_MS = 3 * MIN;
export const DEFAULT_DRAFT_STALE_MS = 5 * MIN;
export const DEFAULT_MAX_ATTEMPTS = 2;
export const DEFAULT_MAX_TOTAL_ATTEMPTS = 4;

export const isUnitBranch = (branch) => /^kompass\/WU-\d+/.test(branch ?? '');

export function freshFixerState() {
  return { attempts: {}, escalated: {} };
}

/**
 * Selects open PRs eligible for automated fixing, oldest first.
 * Eligible:
 *  1. Ready (non-draft) PRs with autoMergeRequest (or unit PRs) that either:
 *     - have mergeStateStatus === 'DIRTY' || mergeable === 'CONFLICTING', or
 *     - have a completed failed latest run on headRefOid (past graceMs) with no active/queued run.
 *  2. Draft unit PRs (not titled `…: building`) that have been idle for >= draftStaleMs
 *     (e.g. bounced back to draft by kompass-lander after the sequence runner exited)
 *     and either conflict with main or have a failed latest run on headRefOid.
 */
export function selectFixCandidates(pulls, runs, state, now, opts = {}) {
  const graceMs = opts.graceMs ?? DEFAULT_GRACE_MS;
  const draftStaleMs = opts.draftStaleMs ?? DEFAULT_DRAFT_STALE_MS;
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const maxTotal = opts.maxTotalAttempts ?? DEFAULT_MAX_TOTAL_ATTEMPTS;

  const sorted = [...pulls].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number);
  const out = [];

  for (const pr of sorted) {
    if (/: building$/.test(pr.title ?? '')) continue;
    const unit = isUnitBranch(pr.headRefName);
    const optedIn = !!pr.autoMergeRequest;

    // Non-unit drafts or un-opted-in human PRs are left alone.
    if (pr.isDraft && !unit) continue;
    if (!pr.isDraft && !unit && !optedIn) continue;

    // Draft unit PR: only pick up if idle for >= draftStaleMs so we never race an active sequence runner.
    if (pr.isDraft && unit) {
      const updatedMs = Date.parse(pr.updatedAt ?? pr.createdAt ?? 0);
      if (now - updatedMs < draftStaleMs) continue;
    }

    const onHead = runs.filter((r) => r.head_sha === pr.headRefOid);
    const active = onHead.some((r) => ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(r.status));
    if (active) continue;

    const dirty = pr.mergeStateStatus === 'DIRTY' || pr.mergeable === 'CONFLICTING';
    const newest = onHead.reduce((m, r) => (r.id > m.id ? r : m), { id: -1 });
    const failedRun = newest.id > 0 && newest.conclusion === 'failure' ? newest : null;
    const pastGrace = failedRun ? now - Date.parse(failedRun.updated_at ?? failedRun.created_at ?? 0) >= graceMs : false;

    if (!dirty && !(failedRun && pastGrace)) continue;

    const rec = state.attempts?.[pr.number] ?? { sha: null, shaCount: 0, total: 0 };
    const shaCount = rec.sha === pr.headRefOid ? rec.shaCount : 0;
    if (shaCount >= maxAttempts || rec.total >= maxTotal) continue;

    out.push({
      number: pr.number,
      title: pr.title,
      branch: pr.headRefName,
      sha: pr.headRefOid,
      isDraft: !!pr.isDraft,
      unit,
      reason: dirty ? 'merge-conflict' : 'ci-failed',
      runId: dirty ? null : failedRun.id,
      attempt: shaCount + 1,
      maxAttempts,
      totalAttempt: rec.total + 1,
      maxTotal,
    });
  }

  return out;
}

export function recordAttempt(state, prNumber, sha, now) {
  state.attempts ??= {};
  const prev = state.attempts[prNumber] ?? { sha: null, shaCount: 0, total: 0 };
  const shaCount = prev.sha === sha ? prev.shaCount + 1 : 1;
  state.attempts[prNumber] = { sha, shaCount, total: prev.total + 1, at: now };
}

export function pruneFixerState(state, openPrNumbers) {
  const open = new Set(openPrNumbers.map(Number));
  for (const k of ['attempts', 'escalated']) {
    if (!state[k]) continue;
    for (const n of Object.keys(state[k])) {
      if (!open.has(Number(n))) delete state[k][n];
    }
  }
}

export function buildFixPrompt({ repo, candidate, failedLog, conflictFiles }) {
  const logSnippet = (failedLog ?? '').trim().slice(-6000);
  const conflictList = (conflictFiles ?? []).join(', ');
  const details = candidate.reason === 'merge-conflict'
    ? `Failure type: Merge conflict with origin/main.\nConflicting files: ${conflictList || '(check with git merge origin/main)'}`
    : `Failure type: CI run ${candidate.runId} failed.\n\nTrimmed failing CI log:\n\`\`\`\n${logSnippet || '(no log captured; inspect gh run view)'}\n\`\`\``;

  return [
    `You are the automated Kompass PR fixer for ${repo}.`,
    `Fix PR #${candidate.number} (${candidate.title}) on branch \`${candidate.branch}\` (HEAD ${candidate.sha.slice(0, 7)}, attempt ${candidate.attempt}/${candidate.maxAttempts}).`,
    '',
    details,
    '',
    'Strict rules:',
    '1. You are already inside a clean git worktree checked out at the PR branch HEAD. Do NOT switch to main or push to main.',
    '2. Fix the root cause cleanly in the owning module. For merge conflicts, merge `origin/main` and preserve both sides of non-overlapping additions.',
    '3. NEVER weaken, loosen, skip, or delete protected guards or tests (`numbers.ts`, `numberwords.ts`, `privacy.ts`, `raw-values.ts`, `tokens.test.ts`, `boundary.test.ts`, `guard.test.ts`, `integrity-guard.test.ts`, `size.test.ts`, `change-stamp.test.ts`, `mockups.test.ts`, `e2e/key-screens.spec.ts`).',
    '4. If a file exceeded the 5,000-token `size-check` limit, split along a clean seam into a sibling module/test file.',
    '5. Run the relevant failing test(s), `typecheck`, `eslint`, and `size-check` locally to verify your fix passes before committing.',
    `6. Commit with a clear message and push with: \`git push origin HEAD:${candidate.branch}\`.`,
    '7. If the failure is genuinely unfixable without human product input, do NOT push a hack; exit non-zero and explain why concisely.',
  ].join('\n');
}
