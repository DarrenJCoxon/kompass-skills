#!/usr/bin/env node
// Zero-token unit delivery script: commits staged/modified unit changes, pushes once, updates PR title & body
// from the unit's Hand-over section, verifies headRefOid matches HEAD, marks the PR ready, and posts the
// Kompass review: APPROVE comment.
// usage: deliver-unit.mjs <worktree-dir> <docs/kompass> <WU-NNNN> [--pr <number>]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const prIdx = args.indexOf('--pr');
const explicitPr = prIdx >= 0 ? args[prIdx + 1] : null;
const pos = args.filter((a, i) => a !== '--pr' && (prIdx < 0 || i !== prIdx + 1));
const wtDir = resolve(pos[0] ?? process.cwd());
const docsRel = pos[1] ?? 'docs/kompass';
const unitId = pos[2];

if (!unitId || !/^WU-\d+$/.test(unitId)) {
  console.error('usage: deliver-unit.mjs <worktree-dir> <docs/kompass> <WU-NNNN> [--pr <number>]');
  process.exit(1);
}

const run = (cmd, argv) => execFileSync(cmd, argv, { cwd: wtDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const unitsDir = join(wtDir, docsRel, 'units');
const unitFile = execFileSync('sh', ['-c', `ls "${unitsDir}"/${unitId}-*.md 2>/dev/null | head -n 1`], { encoding: 'utf8' }).trim();
if (!unitFile || !existsSync(unitFile)) {
  console.error(`deliver-unit: unit file for ${unitId} not found in ${unitsDir}`);
  process.exit(1);
}

const text = readFileSync(unitFile, 'utf8');
const titleMatch = /^title:\s*["']?(.+?)["']?$/m.exec(text);
const prTitle = `${unitId}: ${titleMatch ? titleMatch[1] : 'delivered'}`;
const hoIdx = text.indexOf('## Hand-over');
const body = hoIdx >= 0 ? text.slice(hoIdx).trim() : `${unitId} delivered.`;

if (run('git', ['status', '--porcelain'])) {
  run('git', ['add', '-A']);
  run('git', ['commit', '-m', `${unitId}: deliver unit and hand-over`]);
}

const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
const headSha = run('git', ['rev-parse', 'HEAD']);
run('git', ['push', '-u', 'origin', branch]);

const prNum = explicitPr || run('gh', ['pr', 'view', '--json', 'number', '--jq', '.number']);
const state = JSON.parse(run('gh', ['pr', 'view', prNum, '--json', 'isDraft,headRefOid']));
if (!state.isDraft) run('gh', ['pr', 'ready', '--undo', prNum]);
run('gh', ['pr', 'edit', prNum, '--title', prTitle, '--body', body]);
const latestSha = run('gh', ['pr', 'view', prNum, '--json', 'headRefOid', '--jq', '.headRefOid']);
if (latestSha !== headSha) {
  console.error(`deliver-unit: PR #${prNum} headRefOid (${latestSha}) != HEAD (${headSha})`);
  process.exit(1);
}
run('gh', ['pr', 'ready', prNum]);
run('gh', ['pr', 'comment', prNum, '--body', 'Kompass review: APPROVE']);
console.log(JSON.stringify({ unit: unitId, pr: Number(prNum), headSha, status: 'delivered' }));
