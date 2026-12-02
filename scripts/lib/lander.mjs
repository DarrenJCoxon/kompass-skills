// The lander's judgement: what each open pull request is waiting for, which one to land next, and which
// alerts and comments are due. scripts/lander.mjs runs it every poll and does what it says. Tertia, 26-28 Oct
// 2026: unit sessions held runner slots for hours waiting to land; monitor and on-device pull requests sat
// green with nobody landing them (#192, #213-#215, #223, #262); approved units whose sessions ended were left
// as drafts (#239, #241, #247). One lander per project takes that over.
import { execFileSync } from 'node:child_process';
import { checksState } from './checks.mjs';
import { checkPushed, inFlight } from './inflight.mjs';

const MIN = 60_000;
/** How long before each alert: green and unmerged after the lander armed it, CI queued, a unit waiting on
 * another. (An on-device `building` draft is idle after 2 hours with no new commit: inFlight's `idle`.) */
export const LIMITS = { green: 5 * MIN, queued: 15 * MIN, waiting: 30 * MIN, failedGrace: 3 * MIN };
/** A unit's own pull request (its branch kompass/WU-NNNN-…), which the lander lands without being asked. */
export const isUnit = (branch) => /^kompass\/WU-\d+/.test(branch);
const QUEUED = ['queued', 'waiting', 'pending', 'requested'];

const json = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
export const gh = (root, args) => {
  try { return execFileSync('gh', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }); }
  catch { return null; }
};

/** Everything one poll needs from GitHub, or null when gh can't list the open pull requests. */
export function look(p, now) {
  const pulls = json(gh(p.root, ['pr', 'list', '--state', 'open', '--json', 'number,title,headRefName,headRefOid,isDraft,createdAt,body,autoMergeRequest,mergeStateStatus,mergeable', '--limit', '200']), null);
  if (!Array.isArray(pulls)) return null;
  const runs = json(gh(p.root, ['api', 'repos/{owner}/{repo}/actions/runs?per_page=100']), null)?.workflow_runs ?? [];
  const merged = json(gh(p.root, ['pr', 'list', '--state', 'merged', '--json', 'number,title,mergedAt,createdAt', '--limit', '50']), []);
  if (!pulls.length) return { pulls, runs, merged: Array.isArray(merged) ? merged : [], units: [], pullsChecked: true, refused: new Set() };
  const { units, pullsChecked } = inFlight(p, { now, pulls });
  const heads = new Set(pulls.filter((pr) => !pr.isDraft).map((pr) => pr.headRefOid));
  const refused = new Set(runs.filter((r) => heads.has(r.head_sha) && r.conclusion === 'failure' && draftRefusal(p, r.id)).map((r) => r.id));
  const flaked = new Set(runs.filter((r) => heads.has(r.head_sha) && r.conclusion === 'failure' && !refused.has(r.id) && transientFlakeRun(p, r.id)).map((r) => r.id));
  const picturesDrafts = new Set(pulls.filter((pr) => pr.isDraft && !/: building$/.test(pr.title) && isPicturesCommit(p.root, pr.headRefOid)).map((pr) => pr.number));
  return { pulls, runs, merged: Array.isArray(merged) ? merged : [], units, pullsChecked, refused, flaked, picturesDrafts };
}

function isPicturesCommit(root, sha) {
  try {
    const subject = execFileSync('git', ['log', '-1', '--format=%s', sha], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return /^Pictures: remade on Linux\b/.test(subject);
  } catch { return false; }
}

/** Whether a failed run failed only at the CI's draft refusal (a failed step named Draft): the run started while the
 * pull request was a draft, so it says nothing about the code. Asked once per run (one GitHub call), then kept. */
const refusals = new Map();
export function draftRefusal(p, id) {
  if (!refusals.has(id)) {
    const jobs = json(gh(p.root, ['api', `repos/{owner}/{repo}/actions/runs/${id}/jobs`]), null)?.jobs;
    if (!Array.isArray(jobs)) return false; // not known: judged as a failure, as before
    const failed = jobs.flatMap((j) => j.steps ?? []).filter((st) => st.conclusion === 'failure');
    refusals.set(id, failed.length > 0 && failed.every((st) => /\bdraft\b/i.test(st.name)));
  }
  return refusals.get(id);
}

const TRANSIENT_PATTERNS = [
  /Test timed out in \d+ms/i,
  /The runner has received a shutdown signal/i,
  /lost communication with the server/i,
  /\b(ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/,
  /socket hang up/i,
];
const REAL_FAILURE_PATTERNS = [
  /\bAssertionError\b/,
  /\bTestingLibraryElementError\b/,
  /\b(TypeError|ReferenceError|SyntaxError):/,
  /size check:.*past the .* limit/i,
  /\bTS\d{4}:/,
  /Semgrep/i,
];

/** True when failed job logs show only a transient timeout / runner / network flake and no deterministic code failure. */
export function isTransientFlakeLog(text) {
  if (!text || typeof text !== 'string') return false;
  if (!TRANSIENT_PATTERNS.some((re) => re.test(text))) return false;
  if (REAL_FAILURE_PATTERNS.some((re) => re.test(text))) return false;
  return true;
}

const flakes = new Map();
export function transientFlakeRun(p, id) {
  if (!flakes.has(id)) {
    const out = gh(p.root, ['run', 'view', String(id), '--log-failed']);
    if (out === null) return false;
    flakes.set(id, isTransientFlakeLog(out));
  }
  return flakes.get(id);
}

const isRecordOnlyFile = (prefix, f) =>
  f.startsWith(`${prefix}/`) &&
  !f.startsWith(`${prefix}/mockups/`) &&
  f !== `${prefix}/evaluation/quality/rich-set.md`;

const unitName = (u) => `${u.id ?? u.branch}${u.pr ? ` (#${u.pr})` : ''}`;
const oldest = (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number;

/** Each open pull request, oldest first, with its state. The lander lands only a unit's own pull request, or one
 * whose author turned auto-merge on (how the monitor and on-device sessions ask for it): anything else may still
 * be waiting for a person's review (Tertia #262, a phase plan awaiting Darren, is records-only and not a draft).
 *   left       checks failed, conflicts or stuck on this head: left for its unit until a new push
 *   building   a draft, or titled `…: building` (never landed)
 *   person     neither a unit's nor auto-merge on: left alone, for a person
 *   waiting    a unit that started earlier holds some of its files (`on` says which)
 *   ci         checks running, queued or not started
 *   ready      green (a records-only one need not wait for CI or for the units in flight) */
export function classify(p, seen, memory, now = Date.now()) {
  const pullByNum = new Map(seen.pulls.map((pr) => [pr.number, pr]));
  // Only PRs the lander will actually land (unit PRs or auto-merge-armed PRs) can block later PRs via file overlap;
  // an unmanaged `person` PR (e.g. a stale human draft/fix PR) is left alone by the lander and must never stall units.
  const landingUnits = seen.units.filter((u) => {
    if (isUnit(u.branch)) return true;
    const other = u.pr ? pullByNum.get(u.pr) : null;
    return !other || !!other.autoMergeRequest;
  });
  return [...seen.pulls].sort(oldest).map((pr) => {
    const unit = seen.units.find((u) => u.pr === pr.number);
    const records = !!unit?.changed.length && unit.changed.every((f) => isRecordOnlyFile(p.prefix, f));
    // A draft refusal is not a result. When it is the newest run of its workflow on a ready pull request, no real
    // run is coming (Tertia #870 and #862, 15 Nov 2026: the push landed after the ready event), so it is marked ready again.
    const all = seen.runs.filter((r) => r.head_sha === pr.headRefOid);
    const onHead = all.filter((r) => !seen.refused?.has(r.id));
    const rerun = !pr.isDraft && all.some((r) => seen.refused?.has(r.id) && !onHead.some((o) => o.name === r.name && o.id > r.id));
    const checks = checksState({ workflow_runs: onHead }, []);
    const newest = onHead.reduce((m, r) => (r.id > m.id ? r : m), { id: -1 });
    const retriedKey = `${pr.number}:${pr.headRefOid}`;
    const flakeRun = checks === 'failed' && seen.flaked?.has(newest.id) && !memory.retried?.[retriedKey] ? newest.id : null;
    const it = {
      n: pr.number, title: pr.title, branch: pr.headRefName, sha: pr.headRefOid, created: Date.parse(pr.createdAt),
      checks, records, files: unit ? [...new Set([...unit.owns, ...unit.changed])] : [], updated: unit?.updated ?? null,
      runner: /^Being built on the runner/.test(pr.body ?? ''), idle: !!unit?.idle, unit: isUnit(pr.headRefName),
      run: newest.id, rerun, flakeRun, picturesBounced: pr.isDraft && !/: building$/.test(pr.title) && (seen.picturesDrafts?.has(pr.number) ?? false),
    };
    // A session pushes while its pull request is a draft (CI fails it at once, by design), then marks it ready,
    // which starts a new run on the same commit (Tertia WU-0318, WU-0330, 30 Oct 2026). A failure a newer run has
    // replaced no longer holds, and one that has only just finished waits a few minutes for its replacement.
    if (memory.left[pr.number]?.why === 'checks failed' && newest.id > (memory.left[pr.number].run ?? -1)) delete memory.left[pr.number];
    const justFailed = checks === 'failed' && now - Date.parse(newest.updated_at ?? newest.created_at) < LIMITS.failedGrace;
    const left = memory.left[pr.number];
    const wait = records ? [] : checkPushed(landingUnits, pr.headRefName).wait;
    if (left?.sha === pr.headRefOid) Object.assign(it, { state: 'left', why: left.why });
    else if (pr.isDraft || /: building$/.test(pr.title)) it.state = 'building';
    else if (!it.unit && !pr.autoMergeRequest) it.state = 'person';
    else if (pr.mergeStateStatus === 'DIRTY' || pr.mergeable === 'CONFLICTING') Object.assign(it, { state: 'left', why: 'conflicts with main' });
    else if (flakeRun && !justFailed) it.state = 'ci';
    else if (checks === 'failed' && !justFailed) Object.assign(it, { state: 'left', why: 'checks failed' });
    else if (wait.length) Object.assign(it, { state: 'waiting', on: wait.map((s) => `${unitName(s.unit)} on ${s.files.slice(0, 5).join(', ')}${s.files.length > 5 ? ` (+${s.files.length - 5} more)` : ''}`) });
    else if (records || checks === 'green') it.state = 'ready';
    else it.state = 'ci';
    return it;
  });
}

const LEFT = 'It is left for its unit until a new push.';
const BACK = 'It is back to draft, so the runner resumes the unit from its branch (as a retry, so it is not tried for ever).';
/** Marks `it` left for its unit on this head: one comment and one alert, and a unit's pull request goes back to
 * draft, so the runner no longer counts it as landing and resumes the unit. Returns what to do, or null when said. */
export function leave(it, why, memory, now, detail = '') {
  memory.left[it.n] = { sha: it.sha, why, run: it.run };
  const key = `left:${it.n}:${it.sha}`;
  if (memory.said[key]) return null;
  memory.said[key] = now;
  return {
    comment: { n: it.n, body: `Kompass lander: not landing this (${why} on ${it.sha.slice(0, 7)}). ${it.unit ? BACK : LEFT}${detail ? `\n\n> ${detail}` : ''}` },
    alert: { title: `${why === 'checks failed' ? 'Checks failed' : 'Needs its unit'}: #${it.n}`, body: `${it.title}\n${why}` },
    draft: it.unit ? it.n : null,
  };
}

/** What to do this poll: comments to post, alerts to send, update-branch calls and the pull request to land
 * (null when one is landing already, none is ready, or the units in flight could not be checked). Each comment
 * and alert is due once per item; `memory` keeps what was said, and is updated here. */
export function plan(items, seen, memory, now, landing) {
  const todo = { comments: [], alerts: [], update: [], draft: [], reready: [], picturesReady: [], retryFlake: [], land: null };
  const left = (it, why) => { const l = leave(it, why, memory, now); if (l) { todo.comments.push(l.comment); todo.alerts.push(l.alert); if (l.draft) todo.draft.push(l.draft); } };
  const once = (key, f) => { if (!memory.said[key]) { memory.said[key] = now; f(); } };
  const open = new Set(items.map((i) => i.n));
  memory.retried ??= {};
  for (const it of items) {
    if (it.state !== 'building' && it.state !== 'person') memory.readyAt[it.n] ??= now;
    if (it.picturesBounced) once(`pictures-ready:${it.n}:${it.sha}`, () => todo.picturesReady.push(it.n));
    if (it.flakeRun && it.state === 'ci') {
      const rKey = `${it.n}:${it.sha}`;
      if (!memory.retried[rKey]) {
        memory.retried[rKey] = { run: it.flakeRun, at: now };
        todo.retryFlake.push({ n: it.n, run: it.flakeRun, sha: it.sha });
      }
    }
    if (it.state === 'left') left(it, it.why);
    if (it.rerun && it.state === 'ci') once(`reready:${it.n}:${it.sha}`, () => todo.reready.push(it.n));
    if (it.state === 'waiting') {
      memory.waitingSince[it.n] ??= now;
      memory.waited[it.n] = true;
      once(`wait:${it.n}:${it.on.join('|')}`, () => todo.comments.push({ n: it.n, body: `Kompass lander: not landing this yet. It waits for ${it.on.join('; ')}: each started earlier and lands first. Once they have, the lander brings this branch up to date with main, so CI runs again on both changes, and lands it when green.` }));
      if (now - memory.waitingSince[it.n] > LIMITS.waiting) once(`waitlong:${it.n}`, () => todo.alerts.push({ title: `Waiting 30+ min: #${it.n}`, body: `${it.title}\nwaits for ${it.on.join('; ')}` }));
      continue;
    }
    delete memory.waitingSince[it.n];
    // It waited for an earlier unit that has now landed: CI must test it on top of that unit, as a session would.
    if (memory.waited[it.n] && (it.state === 'ready' || it.state === 'ci')) {
      delete memory.waited[it.n];
      todo.update.push(it.n);
      it.state = 'ci';
    }
    if (it.state === 'building' && !it.runner && it.idle) {
      once(`idle:${it.n}:${it.sha}`, () => todo.alerts.push({ title: `Idle claim: #${it.n}`, body: `${it.title}\nno new commit for ${Math.round((now - it.updated) / 3600_000)} h; it holds ${it.files.slice(0, 8).join(', ') || 'no files yet'}` }));
    }
    const armed = memory.armed[it.n];
    if (armed && armed.sha === it.sha && it.checks === 'green' && now - armed.at > LIMITS.green) {
      once(`green:${it.n}:${it.sha}`, () => todo.alerts.push({ title: `Green, not merging: #${it.n}`, body: `${it.title}\ngreen and unmerged ${Math.round((now - armed.at) / MIN)} min after the lander armed auto-merge` }));
    }
  }
  for (const r of seen.runs) {
    if (QUEUED.includes(r.status) && now - Date.parse(r.created_at) > LIMITS.queued) {
      once(`queued:${r.id}`, () => todo.alerts.push({ title: 'CI queued 15+ min', body: `${r.name} on ${r.head_branch}, queued since ${r.created_at}` }));
    }
  }
  // A pull request no longer open is forgotten, but when it became ready is kept two days for the queue page.
  for (const [n, at] of Object.entries(memory.readyAt)) if (!open.has(Number(n))) memory.merged[n] = { readyAt: at, gone: now };
  for (const [n, m] of Object.entries(memory.merged)) if (now - m.gone > 48 * 3600_000) delete memory.merged[n];
  for (const k of ['armed', 'left', 'waitingSince', 'waited', 'readyAt']) for (const n of Object.keys(memory[k])) if (!open.has(Number(n))) delete memory[k][n];
  for (const rKey of Object.keys(memory.retried ?? {})) if (!open.has(Number(rKey.split(':')[0]))) delete memory.retried[rKey];
  for (const [k, at] of Object.entries(memory.said)) if (now - at > 7 * 24 * 3600_000) delete memory.said[k];
  if (!landing && seen.pullsChecked) todo.land = items.find((i) => i.state === 'ready') ?? null;
  return todo;
}

/** What merge-when-green.sh's exit means for the pull request it was given: leave() for a failed check, a
 * conflict or a stuck one (null otherwise, or when already said). */
export function afterLanding(code, it, out, memory, now) {
  const why = { 2: 'checks failed', 3: 'stuck: green but not merging after auto-merge was re-armed', 5: 'conflicts with main' }[code];
  const l = why ? leave(it, why, memory, now, out.trim().split('\n').filter(Boolean).pop() ?? '') : null;
  if (l && code === 3 && memory.said[`green:${it.n}:${it.sha}`]) l.alert = null; // already alerted as green, not merging
  return l;
}

export const freshMemory = () => ({ said: {}, armed: {}, left: {}, waitingSince: {}, waited: {}, readyAt: {}, merged: {}, retried: {} });
