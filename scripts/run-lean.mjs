#!/usr/bin/env node
// Runs a test or build command and prints deterministically compressed output
// (stripping ANSI codes, Vitest progress redraws, migrate.done noise, and node_modules stack frames)
// while preserving the exact exit code.
// usage: run-lean.mjs [--max-lines 80] -- <cmd> [args...]
import { spawnSync } from 'node:child_process';
import { compressOutput } from './lib/compress-output.mjs';

const args = process.argv.slice(2);
let maxLines = 80;
let sep = args.indexOf('--');
const flagArgs = sep >= 0 ? args.slice(0, sep) : [];
const cmdArgs = sep >= 0 ? args.slice(sep + 1) : args;

for (let i = 0; i < flagArgs.length; i++) {
  if (flagArgs[i] === '--max-lines' && flagArgs[i + 1]) {
    maxLines = Math.max(20, Number(flagArgs[i + 1]) || 80);
    i++;
  }
}

if (!cmdArgs.length) {
  console.error('usage: run-lean.mjs [--max-lines 80] -- <cmd> [args...]');
  process.exit(1);
}

const [cmd, ...rest] = cmdArgs;
const r = spawnSync(cmd, rest, { encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
const combined = [r.stdout || '', r.stderr || ''].filter(Boolean).join('\n');
const compressed = compressOutput(combined, { maxLines });
if (compressed) console.log(compressed);
process.exit(r.status ?? 1);
