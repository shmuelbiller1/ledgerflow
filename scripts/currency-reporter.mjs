// A node:test reporter for the yen/KWD run: one JSON line per finished test (leaves only) with the test
// file, the names from the top suite down and the status. `scripts/currency-run-check.ts` reads it.
// TAP is not enough: it names a file only for failures, and the helper's file for shared tests.
import path from 'node:path';

export default async function* currencyReporter(source) {
  const stacks = new Map(); // file → names by nesting
  const hadChild = new Map(); // file → nesting → boolean
  const rel = (file) => (file ? path.relative(process.cwd(), file).split(path.sep).join('/') : '(unknown file)');
  for await (const event of source) {
    const { type, data } = event;
    if (!data || typeof data.nesting !== 'number') continue;
    const file = rel(data.file);
    if (!stacks.has(file)) { stacks.set(file, []); hadChild.set(file, []); }
    const names = stacks.get(file);
    const children = hadChild.get(file);
    if (type === 'test:start') {
      names.length = data.nesting;
      names[data.nesting] = data.name;
      children[data.nesting] = false;
      if (data.nesting > 0) children[data.nesting - 1] = true;
      continue;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const isSuite = data.details?.type === 'suite';
    if (isSuite || children[data.nesting]) continue; // only leaves
    const failureType = data.details?.error?.failureType;
    const skipped = (data.skip !== undefined && data.skip !== false) || (data.todo !== undefined && data.todo !== false);
    const status = skipped ? 'skip'
      : type === 'test:pass' ? 'pass'
      : failureType === 'cancelledByParent' ? 'cancelled'
      : 'fail';
    const test = [...names.slice(0, data.nesting), data.name].join(' > ');
    const message = status === 'fail' ? String(data.details?.error?.cause?.message || data.details?.error?.message || '').split('\n')[0].slice(0, 200) : undefined;
    yield `${JSON.stringify({ file, test, status, ...(message ? { message } : {}) })}\n`;
  }
}
