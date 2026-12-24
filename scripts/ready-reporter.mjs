// A node:test reporter for `npm run ready`: one JSON line per failed test with what it said, and one with the totals.
import path from 'node:path';

const rel = file => (file ? path.relative(process.cwd(), file).split(path.sep).join('/') : '');

export default async function* readyReporter(source) {
  let passed = 0, failed = 0, skipped = 0;
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const error = data.details?.error;
    if (type === 'test:pass') {
      // a whole suite left out (no test database) counts once: its tests are never reported
      const left = data.skip !== undefined && data.skip !== false;
      if (left) skipped++; else if (data.details?.type !== 'suite') passed++;
      continue;
    }
    // a suite or a file that failed only because a test in it did says nothing new
    if (error?.failureType === 'subtestsFailed' || (data.todo !== undefined && data.todo !== false)) continue;
    failed++;
    const message = String(error?.cause?.message ?? error?.message ?? error ?? '').replace(/\u001b\[[0-9;]*m/g, '');
    yield `${JSON.stringify({ file: rel(data.file), name: data.name, message })}\n`;
  }
  yield `${JSON.stringify({ passed, failed, skipped })}\n`;
}
