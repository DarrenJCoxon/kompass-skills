#!/usr/bin/env node
// Always-on PR auto-fixer (kompass-fixer-<repo>).
// Polls open PRs and automatically diagnoses and fixes failed auto-merge PRs (both non-unit feat/fix/perf
// PRs and unit PRs bounced to draft after the sequence runner has exited), fixing CI failures and merge
// conflicts in an isolated git worktree, verifying locally, and pushing cleanly.
//
// usage: pr-fixer.mjs OWNER/REPO [--poll 180] [--once] [--max-attempts 2]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { project } from './lib/inflight.mjs';
import { runLog } from './lib/runlog.mjs';
import {
  buildFixPrompt,
  DEFAULT_MAX_ATTEMPTS,
  freshFixerState,
  pruneFixerState,
  recordAttempt,
  selectFixCandidates,
} from './lib/pr-fixer.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1]; };
const repo = args.find((a) => !a.startsWith('--') && a.includes('/')) || process.env.KOMPASS_REPO || '';
const pollMs = Number(opt('--poll', 180)) * 1000;
const maxAttempts = Number(opt('--max-attempts', DEFAULT_MAX_ATTEMPTS));
const once = args.includes('--once');

const p = project();
if (!p || !repo) {
  console.error('pr-fixer: run inside a git checkout with OWNER/REPO');
  process.exit(1);
}
const projectName = process.env.KOMPASS_PROJECT || basename(p.root);
const statePath = process.env.KOMPASS_FIXER_STATE || join(p.root, '.kompass', 'pr-fixer.json');
const log = runLog(p.root);

let state = freshFixerState();
try { state = { ...state, ...JSON.parse(readFileSync(statePath, 'utf8')) }; } catch { /* first start */ }
const save = () => {
  try { mkdirSync(dirname(statePath), { recursive: true }); writeFileSync(statePath, JSON.stringify(state, null, 2)); }
  catch (e) { log(`pr-fixer state save failed: ${e.message}`); }
};

const gh = (ghArgs, cwd = p.root) => {
  try { return execFileSync('gh', ghArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 << 20 }); }
  catch { return null; }
};
const git = (gitArgs, cwd = p.root) => {
  try { return execFileSync('git', gitArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 }); }
  catch { return null; }
};
const alert = (title, body) => {
  spawnSync('bash', [join(here, 'notify-send.sh'), `${projectName}: ${title}`, body], { encoding: 'utf8' });
  log(`alert: ${title}`);
};
const comment = (n, body) => gh(['pr', 'comment', String(n), '--body', body]);

function runAgent(prompt, cwd) {
  const engine = process.env.KOMPASS_ENGINE || 'claude';
  const cmd = engine === 'agy' ? 'agy' : 'claude';
  const cmdArgs = ['-p', prompt, '--dangerously-skip-permissions'];
  const r = spawnSync(cmd, cmdArgs, {
    cwd,
    env: { ...process.env },
    encoding: 'utf8',
    timeout: 30 * 60_000,
    maxBuffer: 32 << 20,
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim() };
}

function fixCandidate(cand) {
  const wt = `/tmp/pr-fixer-${cand.number}`;
  log(`fixing #${cand.number} (${cand.branch}) reason=${cand.reason} attempt=${cand.attempt}/${cand.maxAttempts}`);

  git(['fetch', '--quiet', 'origin', 'main', cand.branch]);
  const failedLog = cand.runId ? (gh(['run', 'view', String(cand.runId), '--log-failed']) ?? '') : '';

  // Clean any leftover worktree before creating a fresh detached worktree at origin/<branch>
  try { rmSync(join(wt, 'node_modules'), { force: true }); } catch { /* ignore */ }
  git(['worktree', 'remove', '--force', wt]);
  rmSync(wt, { recursive: true, force: true });

  if (git(['worktree', 'add', '--detach', wt, `origin/${cand.branch}`]) === null) {
    log(`#${cand.number}: failed to create worktree for origin/${cand.branch}`);
    return;
  }

  try {
    // Share repo node_modules if present so tests/lint/typecheck run without reinstalling
    const rootNm = join(p.root, 'node_modules');
    if (existsSync(rootNm) && !existsSync(join(wt, 'node_modules'))) {
      symlinkSync(rootNm, join(wt, 'node_modules'));
    }

    const headBefore = (git(['rev-parse', 'HEAD'], wt) ?? '').trim();
    const prompt = buildFixPrompt({ repo, candidate: cand, failedLog, conflictFiles: [] });
    const res = runAgent(prompt, wt);

    // Check if the agent pushed a new commit to origin/<branch>
    git(['fetch', '--quiet', 'origin', cand.branch]);
    const remoteHead = (git(['rev-parse', `origin/${cand.branch}`]) ?? '').trim();
    const pushed = !!remoteHead && remoteHead !== headBefore;

    if (pushed) {
      log(`#${cand.number}: pushed automated fix ${remoteHead.slice(0, 7)} (attempt ${cand.attempt}/${cand.maxAttempts})`);
      comment(
        cand.number,
        `Kompass fixer: pushed automated fix (\`${remoteHead.slice(0, 7)}\`) for \`${cand.reason}\` (attempt ${cand.attempt}/${cand.maxAttempts}).`,
      );
      if (cand.isDraft) {
        gh(['pr', 'ready', String(cand.number)]);
        gh(['pr', 'merge', String(cand.number), '--auto', '--squash']);
        log(`#${cand.number}: marked ready and armed auto-merge after automated fix`);
      }
    } else {
      const tail = res.out.split('\n').slice(-6).join('\n');
      log(`#${cand.number}: fix attempt ${cand.attempt}/${cand.maxAttempts} did not push a commit (exit ${res.code})`);
      if (cand.attempt >= cand.maxAttempts || cand.totalAttempt >= cand.maxTotal) {
        const key = `${cand.number}:${cand.sha}`;
        if (!state.escalated[key]) {
          state.escalated[key] = Date.now();
          comment(
            cand.number,
            `Kompass fixer: automated fix could not resolve \`${cand.reason}\` after ${cand.attempt} attempt(s). Needs manual review.\n\n\`\`\`\n${tail}\n\`\`\``,
          );
          alert(`Auto-fix exhausted: #${cand.number}`, `${cand.title}\n${cand.reason} (attempt ${cand.attempt}/${cand.maxAttempts})`);
        }
      }
    }
  } finally {
    try { rmSync(join(wt, 'node_modules'), { force: true }); } catch { /* ignore */ }
    git(['worktree', 'remove', '--force', wt]);
    rmSync(wt, { recursive: true, force: true });
  }
}

async function poll() {
  const now = Date.now();
  const pullsRaw = gh([
    'pr', 'list', '--state', 'open',
    '--json', 'number,title,headRefName,headRefOid,isDraft,createdAt,updatedAt,autoMergeRequest,mergeStateStatus,mergeable',
    '--limit', '100',
  ]);
  if (!pullsRaw) { log('gh pr list failed; retrying next poll'); return; }
  const pulls = JSON.parse(pullsRaw);
  pruneFixerState(state, pulls.map((pr) => pr.number));

  const runsRaw = gh(['api', 'repos/{owner}/{repo}/actions/runs?per_page=100']);
  const runs = runsRaw ? (JSON.parse(runsRaw).workflow_runs ?? []) : [];

  const candidates = selectFixCandidates(pulls, runs, state, now, { maxAttempts });
  if (!candidates.length) { save(); return; }

  // Fix one PR per poll so we never overload the host or race CI
  const cand = candidates[0];
  recordAttempt(state, cand.number, cand.sha, now);
  save();
  fixCandidate(cand);
  save();
}

log(`pr-fixer started for ${projectName} (${repo}): ${once ? 'one look' : `every ${pollMs / 1000} s`}, max ${maxAttempts} attempts/SHA`);
for (;;) {
  try { await poll(); } catch (e) { log(`pr-fixer poll failed: ${e.message}`); }
  if (once) break;
  await new Promise((ok) => setTimeout(ok, pollMs));
}
