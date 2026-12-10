import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compressOutput } from './lib/compress-output.mjs';
import { collectGotchas } from './lib/gotchas.mjs';

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('collectGotchas walks up owned paths, strips globs, and deduplicates shallowest-first', () => {
  const root = mkdtempSync(join(tmpdir(), 'kompass-gotchas-'));
  try {
    mkdirSync(join(root, 'src', 'core', 'gate'), { recursive: true });
    mkdirSync(join(root, 'src', 'surfaces'), { recursive: true });
    writeFileSync(join(root, 'src', 'GOTCHAS.md'), '# Root src rule\n');
    writeFileSync(join(root, 'src', 'core', 'gate', 'GOTCHAS.md'), '# Gate rule\n');
    writeFileSync(join(root, 'src', 'surfaces', 'GOTCHAS.md'), '# Surfaces rule\n');

    const res = collectGotchas(root, [
      'src/core/gate/new-door.ts',
      'src/core/gate/**',
      'src/surfaces/Panel.tsx',
    ]);
    assert.deepEqual(
      res.map((g) => g.relPath),
      ['src/GOTCHAS.md', 'src/surfaces/GOTCHAS.md', 'src/core/gate/GOTCHAS.md'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('compressOutput strips ANSI, migrate.done, Vitest spinners, and collapses node_modules frames while keeping app frames', () => {
  const noisy = [
    '\x1b[32m RUN  v5.0.5 /tmp/wt\x1b[39m',
    '{"level":"info","event":"migrate.done","databases":2,"applied":0}',
    '{"level":"info","event":"migrate.done","databases":4,"applied":0}',
    ' Test Files 0 passed (6)',
    '      Tests 0 passed (0)',
    '   Start at 12:25:14',
    '   Duration 1.07s',
    ' ❯ src/core/gate/test.ts [queued]',
    'FAIL  src/core/gate/planning.test.ts > removes unchecked alignment',
    'AssertionError: expected 2 to be 1',
    ' ❯ src/core/gate/planning.test.ts:42:11',
    ' ❯ Object.run ../../../node_modules/.pnpm/vitest@5/node_modules/vitest/dist/runner.js:10:5',
    ' ❯ async runTest ../../../node_modules/.pnpm/vitest@5/node_modules/vitest/dist/runner.js:20:5',
    ' ❯ async runSuite ../../../node_modules/.pnpm/vitest@5/node_modules/vitest/dist/runner.js:30:5',
    ' Test Files  1 failed (1)',
  ].join('\n');

  const out = compressOutput(noisy, { maxLines: 40 });
  assert.ok(!out.includes('migrate.done'), 'migrate.done should be stripped');
  assert.ok(!out.includes('0 passed (6)'), 'spinner lines should be stripped');
  assert.ok(!out.includes('\x1b['), 'ANSI codes should be stripped');
  assert.ok(out.includes('3 node_modules stack frames omitted'), 'node_modules frames should collapse');
  assert.ok(out.includes('src/core/gate/planning.test.ts:42:11'), 'app frame must be kept');
  assert.ok(out.includes('AssertionError: expected 2 to be 1'), 'assertion must be kept');
});

test('run-lean.mjs preserves exit code and compresses output', () => {
  const script = join(process.cwd(), 'scripts', 'run-lean.mjs');
  let exitCode = 0;
  let stdout = '';
  try {
    execFileSync('node', [
      script,
      '--',
      'node',
      '-e',
      'console.log(\'{"level":"info","event":"migrate.done","databases":2,"applied":0}\'); console.error("FAIL src/a.test.ts"); process.exit(2);',
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    exitCode = e.status;
    stdout = (e.stdout || '').toString();
  }
  assert.equal(exitCode, 2);
  assert.ok(!stdout.includes('migrate.done'));
  assert.ok(stdout.includes('FAIL src/a.test.ts'));
});

test('prepare-unit injects GOTCHAS.md + token budget warnings, and review-pack builds Round 1 & --since Round 2 packs', () => {
  const base = mkdtempSync(join(tmpdir(), 'kompass-rpack-'));
  const bare = join(base, 'origin.git');
  const repo = join(base, 'repo');
  try {
    mkdirSync(bare, { recursive: true });
    git(bare, ['init', '--bare', '-b', 'main']);
    git(base, ['clone', bare, repo]);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);

    mkdirSync(join(repo, 'docs', 'kompass', 'units'), { recursive: true });
    mkdirSync(join(repo, 'docs', 'kompass', 'sequences'), { recursive: true });
    mkdirSync(join(repo, 'src', 'core', 'gate'), { recursive: true });

    writeFileSync(join(repo, 'src', 'core', 'gate', 'GOTCHAS.md'), '- Never grow index.ts over 5,000 tokens.\n');
    writeFileSync(join(repo, 'src', 'core', 'gate', 'index.ts'), 'export const big = "' + 'x'.repeat(21000) + '";\n');
    writeFileSync(join(repo, 'src', 'core', 'gate', 'door.ts'), 'export function openDoor() { return 1; }\n');
    writeFileSync(join(repo, 'docs', 'kompass', 'modules.md'), '# Modules\n\n## gate\nPurpose: Gate.\nFront door: index.ts\nOwns: src/core/gate/**\nDepends on: platform\nMust always be true:\n- Never leak PII\n');
    writeFileSync(join(repo, 'docs', 'kompass', 'units', 'WU-0001-demo.md'), [
      '---',
      'id: WU-0001',
      'sequence: 1',
      'title: Demo unit',
      'status: waiting',
      'module: gate',
      'depends: []',
      'owns: [src/core/gate/index.ts, src/core/gate/door.ts]',
      '---',
      '',
      '## Criteria',
      '- openDoor returns 2',
      '',
      '## Log',
    ].join('\n') + '\n');

    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'init']);
    git(repo, ['push', '-u', 'origin', 'main']);

    const prepOut = JSON.parse(execFileSync('node', [
      join(process.cwd(), 'scripts', 'prepare-unit.mjs'),
      join(repo, 'docs', 'kompass'),
      'WU-0001',
      '--no-gh',
      '--no-push',
    ], { cwd: repo, encoding: 'utf8' }));

    assert.deepEqual(prepOut.gotchaFiles, ['src/core/gate/GOTCHAS.md']);
    const ctx = readFileSync(prepOut.contextFile, 'utf8');
    assert.ok(ctx.includes('Never grow index.ts over 5,000 tokens'), 'context pack should include GOTCHAS.md');
    assert.ok(ctx.includes('OVER 5,000 LIMIT: MUST NOT GROW'), 'context pack should flag oversized owned file');

    // Make a Round 1 edit inside the worktree
    writeFileSync(join(prepOut.worktree, 'src', 'core', 'gate', 'door.ts'), 'export function openDoor() { return 2; }\n');
    git(prepOut.worktree, ['add', 'src/core/gate/door.ts']);
    git(prepOut.worktree, ['commit', '-m', 'WU-0001: return 2']);
    const round1Sha = git(prepOut.worktree, ['rev-parse', 'HEAD']);

    const r1 = JSON.parse(execFileSync('node', [
      join(process.cwd(), 'scripts', 'review-pack.mjs'),
      prepOut.worktree,
      'docs/kompass',
      'WU-0001',
    ], { cwd: repo, encoding: 'utf8' }));

    assert.ok(r1.changedFiles.includes('src/core/gate/door.ts'));
    assert.deepEqual(r1.gotchaFiles, ['src/core/gate/GOTCHAS.md']);
    const pack1 = readFileSync(r1.reviewPackFile, 'utf8');
    assert.ok(pack1.includes('Never grow index.ts over 5,000 tokens'));
    assert.ok(pack1.includes('export function openDoor'));
    assert.ok(pack1.includes('+export function openDoor() { return 2; }'));

    // Round 2 fix-only diff using --since
    writeFileSync(join(prepOut.worktree, 'src', 'core', 'gate', 'door.ts'), 'export function openDoor() { return 3; }\n');
    const r2 = JSON.parse(execFileSync('node', [
      join(process.cwd(), 'scripts', 'review-pack.mjs'),
      prepOut.worktree,
      'docs/kompass',
      'WU-0001',
      '--since',
      round1Sha,
    ], { cwd: repo, encoding: 'utf8' }));

    assert.equal(r2.baseRef, round1Sha);
    const pack2 = readFileSync(r2.reviewPackFile, 'utf8');
    assert.ok(pack2.includes('(fix-only round)'));
    assert.ok(pack2.includes('-export function openDoor() { return 2; }'));
    assert.ok(pack2.includes('+export function openDoor() { return 3; }'));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
