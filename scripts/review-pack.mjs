#!/usr/bin/env node
// Deterministic shared retrieval pack for kompass-reviewer & kompass-auditor:
// assembles unit criteria, changed file byte/token budget table, matched directory GOTCHAS.md files,
// owning module invariants, exported symbol outlines, and a capped diff into `.kompass/review-pack-WU-NNNN.md`
// so read-only review agents skip redundant repo grepping.
// usage: review-pack.mjs <worktree-dir> <docs/kompass> <WU-NNNN> [--since <sha>] [--max-file-diff 220]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { collectGotchas } from './lib/gotchas.mjs';
import { readModules, readUnits, source } from './lib/records.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--since' || args[i] === '--max-file-diff') { i++; continue; }
  if (args[i].startsWith('--')) continue;
  positional.push(args[i]);
}

const wtDir = resolve(positional[0] ?? process.cwd());
const docsDir = resolve(wtDir, positional[1] ?? 'docs/kompass');
const wantId = positional[2];
const sinceRef = opt('--since', null);
const maxFileDiffLines = Math.max(40, Number(opt('--max-file-diff', 220)) || 220);

if (!wantId || !/^WU-\d+$/.test(wantId)) {
  console.error('usage: review-pack.mjs <worktree-dir> <docs/kompass> <WU-NNNN> [--since <sha>] [--max-file-diff 220]');
  process.exit(1);
}

const git = (gargs, { allowFail = false } = {}) => {
  try {
    return execFileSync('git', gargs, { cwd: wtDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
  } catch (e) {
    if (allowFail) return '';
    throw new Error(`git ${gargs.join(' ')} failed: ${(e.stderr || e.message).toString().trim()}`);
  }
};

const baseRef = sinceRef || git(['merge-base', 'origin/main', 'HEAD'], { allowFail: true }).trim() || 'origin/main';
const changedRaw = git(['diff', '--name-only', baseRef], { allowFail: true }).trim();
const changedFiles = changedRaw ? changedRaw.split('\n').filter(Boolean) : [];

const src = source(docsDir);
const units = readUnits(src);
const unit = units.find((u) => u.id === wantId);
const modules = readModules(src);
const mod = unit ? modules.find((m) => m.id === unit.module) : null;

const parts = [
  `# Review pack for ${wantId}`,
  `Base ref: ${baseRef}${sinceRef ? ' (fix-only round)' : ' (merge-base with origin/main)'}`,
  `Changed files: ${changedFiles.length}`,
  '',
];

if (unit) {
  parts.push(
    `## Unit (${unit.file})`,
    `Title: ${unit.title}`,
    `Module: ${unit.module}`,
    `Owns: ${unit.owns.join(', ') || '(none)'}`,
    '',
  );
  const criteria = unit.sections['Criteria'] || unit.sections['Acceptance criteria'] || unit.sections['Done when'] || '';
  if (criteria) parts.push('### Criteria', criteria, '');
}

if (mod) {
  parts.push(
    `## Owning module (${mod.id})`,
    `Front door: ${mod.frontDoor}`,
    `Depends on: ${mod.dependsOn}`,
  );
  if (mod.invariants.length) {
    parts.push('Must always be true:', ...mod.invariants.map((i) => `- ${i}`));
  }
  parts.push('');
}

// File size & token budget table
if (changedFiles.length) {
  parts.push('## Changed files & token budget (5,000-token / 20,000-byte limit)', '| File | Bytes | ~Tokens | Status |', '| :--- | ---: | ---: | :--- |');
  for (const rel of changedFiles) {
    const abs = join(wtDir, rel);
    if (!existsSync(abs)) {
      parts.push(`| \`${rel}\` | 0 | 0 | deleted |`);
      continue;
    }
    const bytes = statSync(abs).size;
    const tokens = Math.ceil(bytes / 4);
    const flag = tokens > 5000 ? 'OVER 5,000 — check did not grow' : tokens > 4200 ? 'near limit' : 'ok';
    parts.push(`| \`${rel}\` | ${bytes} | ${tokens} | ${flag} |`);
  }
  parts.push('');
}

// Conditional directory GOTCHAS.md matched to changed files + unit.owns
const gotchas = collectGotchas(wtDir, [...changedFiles, ...(unit?.owns ?? [])]);
if (gotchas.length) {
  parts.push('## Conditional directory gotchas (verify diff against every rule)');
  for (const g of gotchas) {
    parts.push('', `### ${g.relPath}`, g.content);
  }
  parts.push('');
}

// Exported symbol outlines for changed code files
const outlines = [];
for (const rel of changedFiles) {
  const abs = join(wtDir, rel);
  if (!existsSync(abs) || !/\.(ts|tsx|mjs|js)$/.test(rel)) continue;
  const sigs = readFileSync(abs, 'utf8')
    .split('\n')
    .filter((l) => /^export\s+(async\s+)?(function|const|class|type|interface)\s+/.test(l))
    .map((l) => l.trim().slice(0, 120));
  if (sigs.length) outlines.push(`### ${rel}`, ...sigs.slice(0, 20).map((s) => `- \`${s}\``));
}
if (outlines.length) {
  parts.push('## Exported symbols in changed files', ...outlines, '');
}

// Capped unified diff per file (prevents lockfiles/snapshots from flooding reviewer context)
parts.push('## Diff');
let totalDiffLines = 0;
const SKIP_DIFF_RE = /(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|\.png$|\.jpg$|\.webp$|\.svg$)/i;
for (const rel of changedFiles) {
  if (SKIP_DIFF_RE.test(rel)) {
    parts.push(`### ${rel}`, '_Binary, lockfile, or image diff omitted._', '');
    continue;
  }
  const fileDiff = git(['diff', '-U3', baseRef, '--', rel], { allowFail: true }).trimEnd();
  if (!fileDiff) continue;
  const lines = fileDiff.split('\n');
  if (lines.length > maxFileDiffLines) {
    const kept = lines.slice(0, maxFileDiffLines);
    totalDiffLines += kept.length;
    parts.push(
      `### ${rel}`,
      '```diff',
      ...kept,
      `... (${lines.length - maxFileDiffLines} more diff lines truncated; run \`git diff ${baseRef} -- ${rel}\` if needed)`,
      '```',
      '',
    );
  } else {
    totalDiffLines += lines.length;
    parts.push(`### ${rel}`, '```diff', ...lines, '```', '');
  }
}

const outPath = join(wtDir, '.kompass', `review-pack-${wantId}.md`);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, parts.join('\n') + '\n');

console.log(JSON.stringify({
  unit: wantId,
  baseRef,
  reviewPackFile: outPath,
  changedFiles,
  gotchaFiles: gotchas.map((g) => g.relPath),
  diffLines: totalDiffLines,
}, null, 2));
