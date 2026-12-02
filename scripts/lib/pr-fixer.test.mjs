// node --test scripts/lib/pr-fixer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFixPrompt,
  freshFixerState,
  pruneFixerState,
  recordAttempt,
  selectFixCandidates,
} from './pr-fixer.mjs';

const NOW = Date.parse('2026-12-02T06:00:00Z');
const minsAgo = (m) => new Date(NOW - m * 60_000).toISOString();

const mkPr = (overrides = {}) => ({
  number: 100,
  title: 'feat(work): import docs',
  headRefName: 'feat/my-work-import',
  headRefOid: 'aaa1111',
  isDraft: false,
  createdAt: minsAgo(60),
  updatedAt: minsAgo(20),
  autoMergeRequest: { mergeMethod: 'SQUASH' },
  mergeStateStatus: 'BLOCKED',
  mergeable: 'MERGEABLE',
  ...overrides,
});

const mkRun = (overrides = {}) => ({
  id: 5001,
  head_sha: 'aaa1111',
  status: 'completed',
  conclusion: 'failure',
  created_at: minsAgo(15),
  updated_at: minsAgo(10),
  ...overrides,
});

test('selectFixCandidates picks up failed auto-merge non-unit PRs and dirty PRs', () => {
  const pulls = [
    mkPr({ number: 101, headRefOid: 'sha1' }),
    mkPr({ number: 102, headRefName: 'perf/cache', headRefOid: 'sha2', mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' }),
  ];
  const runs = [mkRun({ id: 1, head_sha: 'sha1' })];
  const cands = selectFixCandidates(pulls, runs, freshFixerState(), NOW);
  assert.equal(cands.length, 2);
  assert.equal(cands[0].number, 101);
  assert.equal(cands[0].reason, 'ci-failed');
  assert.equal(cands[0].runId, 1);
  assert.equal(cands[1].number, 102);
  assert.equal(cands[1].reason, 'merge-conflict');
});

test('selectFixCandidates skips human PRs without auto-merge, non-unit drafts, building PRs, and active CI', () => {
  const pulls = [
    mkPr({ number: 201, headRefOid: 's1', autoMergeRequest: null }),
    mkPr({ number: 202, headRefOid: 's2', isDraft: true }),
    mkPr({ number: 203, headRefName: 'kompass/WU-0785-x', title: 'WU-0785: building', headRefOid: 's3', isDraft: true }),
    mkPr({ number: 204, headRefOid: 's4' }),
  ];
  const runs = [
    mkRun({ id: 1, head_sha: 's1' }),
    mkRun({ id: 2, head_sha: 's2' }),
    mkRun({ id: 3, head_sha: 's3' }),
    mkRun({ id: 4, head_sha: 's4', status: 'in_progress', conclusion: null }),
  ];
  assert.deepEqual(selectFixCandidates(pulls, runs, freshFixerState(), NOW), []);
});

test('selectFixCandidates picks up stale bounced draft unit PRs but waits for draftStaleMs', () => {
  const freshDraft = mkPr({ number: 301, headRefName: 'kompass/WU-0736-x', headRefOid: 'u1', isDraft: true, updatedAt: minsAgo(2), autoMergeRequest: null });
  const staleDraft = mkPr({ number: 302, headRefName: 'kompass/WU-0733-x', headRefOid: 'u2', isDraft: true, updatedAt: minsAgo(10), autoMergeRequest: null, mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' });
  const runs = [mkRun({ id: 10, head_sha: 'u1' })];
  const cands = selectFixCandidates([freshDraft, staleDraft], runs, freshFixerState(), NOW);
  assert.equal(cands.length, 1);
  assert.equal(cands[0].number, 302);
  assert.equal(cands[0].isDraft, true);
});

test('recordAttempt enforces per-SHA cap and total cap, and pruneFixerState cleans closed PRs', () => {
  const state = freshFixerState();
  const pr = mkPr({ number: 401, headRefOid: 'shaA' });
  const runs = [mkRun({ id: 20, head_sha: 'shaA' })];

  assert.equal(selectFixCandidates([pr], runs, state, NOW).length, 1);
  recordAttempt(state, 401, 'shaA', NOW);
  assert.equal(selectFixCandidates([pr], runs, state, NOW).length, 1);
  recordAttempt(state, 401, 'shaA', NOW);
  assert.equal(selectFixCandidates([pr], runs, state, NOW).length, 0, 'capped at 2 attempts on same SHA');

  // New SHA gets fresh per-SHA attempts until total cap (4)
  const prB = mkPr({ number: 401, headRefOid: 'shaB' });
  const runsB = [mkRun({ id: 21, head_sha: 'shaB' })];
  assert.equal(selectFixCandidates([prB], runsB, state, NOW).length, 1);
  recordAttempt(state, 401, 'shaB', NOW);
  recordAttempt(state, 401, 'shaB', NOW);
  assert.equal(selectFixCandidates([prB], runsB, state, NOW).length, 0, 'capped at 4 total attempts');

  pruneFixerState(state, []);
  assert.deepEqual(state.attempts, {});
});

test('buildFixPrompt includes protected guard rules and failure context', () => {
  const prompt = buildFixPrompt({
    repo: 'DarrenJCoxon/tertia',
    candidate: { number: 1218, title: 'feat(coach): wire', branch: 'feat/wire', sha: 'abcdef123', reason: 'ci-failed', runId: 99, attempt: 1, maxAttempts: 2 },
    failedLog: 'FAIL src/core/skills/index.test.ts',
  });
  assert.match(prompt, /PR #1218/);
  assert.match(prompt, /NEVER weaken, loosen, skip, or delete protected guards/);
  assert.match(prompt, /FAIL src\/core\/skills\/index\.test\.ts/);
});
