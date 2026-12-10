// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]|\x1B\][^\x07]*\x07/g;
const MIGRATE_INFO_RE = /^\{"level":"info","event":"migrate\.done"[,}]/;
const VITEST_SPINNER_RE = /^\s*(?:Test Files\s+0 passed|Tests\s+0 passed|Start at\s+\d|Duration\s+\d+\.\d+s$|❯\s+\S+\s+\[queued\]|\s*❯\s+\S+\s+\d+\/\d+$)/;
const NODE_MODULES_FRAME_RE = /^\s*(?:at\s+|❯\s+).*node_modules[\\/]/;

/**
 * Deterministically compresses noisy CLI test/build output while keeping every
 * failure header, assertion diff, and application-code stack frame intact.
 */
export function compressOutput(raw, { maxLines = 80 } = {}) {
  if (!raw) return '';
  const cleaned = String(raw)
    .replace(ANSI_RE, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.includes('\r') ? line.split('\r').at(-1) : line));

  const filtered = [];
  let omittedFrames = 0;

  const flushFrames = () => {
    if (omittedFrames > 0) {
      filtered.push(`  … (${omittedFrames} node_modules stack frame${omittedFrames === 1 ? '' : 's'} omitted)`);
      omittedFrames = 0;
    }
  };

  for (const line of cleaned) {
    const trimmed = line.trim();
    if (MIGRATE_INFO_RE.test(trimmed)) continue;
    if (VITEST_SPINNER_RE.test(line)) continue;
    if (NODE_MODULES_FRAME_RE.test(line)) {
      omittedFrames++;
      continue;
    }
    flushFrames();
    filtered.push(line);
  }
  flushFrames();

  // Collapse consecutive identical non-empty lines and trim runs of blank lines.
  const deduped = [];
  let prev = null;
  let repeatCount = 0;
  const flushRepeat = () => {
    if (repeatCount > 1) {
      deduped.push(`  … (previous line repeated ${repeatCount} times)`);
    }
    repeatCount = 0;
  };

  for (const line of filtered) {
    if (line.trim() === '' && deduped.at(-1)?.trim() === '') continue;
    if (line.trim() !== '' && line === prev) {
      repeatCount++;
      continue;
    }
    flushRepeat();
    deduped.push(line);
    prev = line;
  }
  flushRepeat();

  while (deduped.length && deduped[0].trim() === '') deduped.shift();
  while (deduped.length && deduped.at(-1).trim() === '') deduped.pop();

  if (deduped.length <= maxLines) return deduped.join('\n');
  const head = Math.max(10, Math.floor(maxLines * 0.35));
  const tail = Math.max(10, maxLines - head - 1);
  const skipped = deduped.length - head - tail;
  return [
    ...deduped.slice(0, head),
    `… (${skipped} middle lines omitted; total ${deduped.length} lines)`,
    ...deduped.slice(-tail),
  ].join('\n');
}
