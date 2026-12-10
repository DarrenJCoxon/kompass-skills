import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * Strips trailing glob syntax from an `owns` entry so we can resolve its base directory.
 */
function basePathFor(entry) {
  const cleaned = String(entry || '')
    .trim()
    .replace(/^['"`]|['"`]$/g, '')
    .replace(/\/?\*\*.*$/, '')
    .replace(/\/?\*.*$/, '')
    .replace(/\/+$/, '');
  return cleaned;
}

/**
 * Walks up from each owned/changed path to `repoRoot` and returns every unique `GOTCHAS.md`
 * found, ordered shallowest-first (then alphabetically) for deterministic, compaction-immune
 * conditional instruction injection.
 */
export function collectGotchas(repoRoot, paths = []) {
  const root = resolve(repoRoot);
  const seen = new Set();
  const found = [];

  const checkDir = (absDir) => {
    let cur = absDir;
    while (cur && (cur === root || cur.startsWith(root + '/'))) {
      const candidate = join(cur, 'GOTCHAS.md');
      if (!seen.has(candidate) && existsSync(candidate)) {
        seen.add(candidate);
        const relPath = relative(root, candidate).replace(/\\/g, '/');
        found.push({
          relPath,
          depth: relPath.split('/').length,
          content: readFileSync(candidate, 'utf8').trim(),
        });
      }
      if (cur === root) break;
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  };

  for (const raw of paths) {
    const base = basePathFor(raw);
    if (!base) continue;
    const abs = resolve(root, base);
    let startDir = abs;
    if (existsSync(abs)) {
      try {
        startDir = statSync(abs).isDirectory() ? abs : dirname(abs);
      } catch {
        startDir = dirname(abs);
      }
    } else {
      // File may not exist yet (new file in `owns`); walk from its parent directory.
      startDir = /\.[a-z0-9]+$/i.test(base) ? dirname(abs) : abs;
    }
    checkDir(startDir);
  }

  found.sort((a, b) => a.depth - b.depth || a.relPath.localeCompare(b.relPath));
  return found.map(({ relPath, content }) => ({ relPath, content }));
}
