import path from 'node:path';

/**
 * Live long-running unit-test reporter for `node:test` (`CI-HANG`).
 *
 * Why this exists:
 * `tsx --test --test-timeout=300000` cancels a stuck test inside one file, but when a unit,
 * timezone, currency, or coverage shard freezes inside an uncooperative child process, native
 * binding, or multi-file deadlock until GitHub Actions cancels the job at 25–30 minutes, the
 * buffered reporter output may never print which file or subtest was still running.
 *
 * Like `scripts/watch-hung-tests.mjs` for Playwright, this reporter polls active `node:test`
 * entries on an `.unref()`'d timer while `source` is open and yields a GitHub Actions `::error`
 * workflow command to `stderr` as soon as any running test exceeds `UNIT_HANG_LIMIT_MS`
 * (default 3 minutes — well before both the 5-minute `--test-timeout` and the 25-minute job cap).
 * Because the timer races `source.next()`, the annotation flushes live even when `source` emits
 * zero events during a silent hang, and `clearInterval` in `finally` never keeps Node alive.
 */

const DEFAULT_LIMIT_MS = 3 * 60_000;
const DEFAULT_POLL_MS = 15_000;

const escapeData = value => String(value ?? '')
  .replaceAll('%', '%25')
  .replaceAll('\r', '%0D')
  .replaceAll('\n', '%0A');

const escapeProperty = value => escapeData(value)
  .replaceAll(':', '%3A')
  .replaceAll(',', '%2C');

function repoFile(file, root) {
  if (typeof file !== 'string' || !file) return '';
  const rel = path.relative(root, file).replaceAll('\\', '/');
  return rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : '';
}

export function entryKey(data = {}) {
  return `${data.file ?? ''}:${data.line ?? 0}:${data.column ?? 0}:${data.nesting ?? 0}:${data.name ?? ''}`;
}

/**
 * Pure check for unit tests that have been running at least `limitMs`. Each `(key, startedAt)` pair
 * is announced once via `announced`.
 */
export function unitLongRunningAnnotations(
  activeEntries,
  now = Date.now(),
  limitMs = DEFAULT_LIMIT_MS,
  announced = new Set(),
  root = process.cwd(),
) {
  const out = [];
  for (const item of activeEntries) {
    if (!item || typeof item.startedAt !== 'number' || now - item.startedAt < limitMs) continue;
    const onceKey = `${item.key}@${item.startedAt}`;
    if (announced.has(onceKey)) continue;
    announced.add(onceKey);
    const minutes = Math.floor((now - item.startedAt) / 60_000);
    const durationLabel = minutes >= 1
      ? `${minutes} minute${minutes === 1 ? '' : 's'}`
      : `${Math.max(1, Math.floor((now - item.startedAt) / 1000))} seconds`;
    const rel = repoFile(item.file, root);
    const where = rel ? `file=${escapeProperty(rel)},` : '';
    const label = item.name || rel || 'unnamed unit test';
    out.push(`::error ${where}title=Long-running unit test::${escapeData(label)} has been running for ${durationLabel}`);
  }
  return out;
}

function positiveMs(raw, fallback) {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export default async function* unitHangReporter(source) {
  const limitMs = positiveMs(process.env.UNIT_HANG_LIMIT_MS, DEFAULT_LIMIT_MS);
  const pollMs = positiveMs(process.env.UNIT_HANG_POLL_MS, DEFAULT_POLL_MS);
  const root = process.cwd();

  /** @type {Map<string, { key: string, name: string, file: string, nesting: number, startedAt: number }>} */
  const active = new Map();
  /**
   * In `node:test`'s concurrent runner, `test:dequeue` fires when a file or test actually starts
   * executing and `test:complete` fires when it finishes, whereas `test:start`/`test:pass` are
   * replayed afterwards in deterministic display order. Tracking `test:dequeue` -> `test:complete`
   * (while ignoring `test:enqueue` items still waiting in the concurrency queue) catches real
   * hangs live; `completed` prevents the post-completion `test:start` replay from re-adding an
   * already-finished item, while still supporting synthetic `test:start` -> `test:pass` streams.
   */
  const completed = new Set();
  const announced = new Set();
  /** @type {string[]} */
  const outQueue = [];
  let sourceDone = false;
  /** @type {unknown} */
  let sourceError = null;
  /** @type {(() => void) | null} */
  let wake = null;

  const notify = () => {
    const fn = wake;
    wake = null;
    fn?.();
  };

  const flushOverdue = () => {
    const lines = unitLongRunningAnnotations(active.values(), Date.now(), limitMs, announced, root);
    for (const line of lines) outQueue.push(`${line}\n`);
    if (lines.length > 0) notify();
  };

  const timer = setInterval(flushOverdue, pollMs);
  timer.unref?.();

  const pump = (async () => {
    try {
      for await (const event of source) {
        if (!event || typeof event !== 'object') continue;
        const { type, data } = event;
        if (!data) continue;
        const key = entryKey(data);
        if (type === 'test:dequeue') {
          completed.delete(key);
          active.set(key, {
            key,
            name: String(data.name ?? ''),
            file: typeof data.file === 'string' ? data.file : '',
            nesting: Number(data.nesting ?? 0),
            startedAt: Date.now(),
          });
        } else if (type === 'test:start' && !active.has(key) && !completed.has(key)) {
          active.set(key, {
            key,
            name: String(data.name ?? ''),
            file: typeof data.file === 'string' ? data.file : '',
            nesting: Number(data.nesting ?? 0),
            startedAt: Date.now(),
          });
        } else if (type === 'test:complete' || type === 'test:pass' || type === 'test:fail') {
          active.delete(key);
          if (type === 'test:complete') completed.add(key);
        }
      }
    } catch (err) {
      sourceError = err;
    } finally {
      sourceDone = true;
      clearInterval(timer);
      notify();
    }
  })();

  try {
    while (true) {
      while (outQueue.length > 0) {
        yield outQueue.shift();
      }
      if (sourceError) throw sourceError;
      if (sourceDone) break;
      await new Promise(resolve => {
        wake = resolve;
        if (outQueue.length > 0 || sourceDone || sourceError) resolve();
      });
    }
  } finally {
    clearInterval(timer);
    await pump.catch(() => {});
  }
}
