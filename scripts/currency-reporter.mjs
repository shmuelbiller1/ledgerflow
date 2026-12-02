// A node:test reporter for the yen/KWD run: one JSON line per finished test (leaves only) with the test
// file, the names from the top suite down and the status. `scripts/currency-run-check.ts` reads it.
// A file or suite that failed by itself (`whole: true`) gets a line of its own too.
// TAP is not enough: it names a file only for failures, and the helper's file for shared tests.
import path from 'node:path';

export default async function* currencyReporter(source) {
  const stacks = new Map(); // file → names by nesting
  const hadChild = new Map(); // file → nesting → boolean
  // The tests of the file being reported. Node reports each test file as one block (also when files run in
  // parallel), and a problem with the file itself at its end. A test defined in a helper carries the helper's
  // path, so the block is everything after the last test from another test file.
  let block = []; // { file, failed }
  const isTestFile = (f) => /\.test\.[cm]?[jt]sx?$/.test(f);
  const blockFailedFor = (file) => {
    let i = block.length - 1;
    for (; i >= 0 && (block[i].file === file || !isTestFile(block[i].file)); i--) if (block[i].failed) return true;
    return false;
  };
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
    const failureType = data.details?.error?.failureType;
    // a whole test file: node reports it under its own path (when its process died, the only event)
    const isFile = data.nesting === 0 && Boolean(data.file) && path.resolve(String(data.name)) === path.resolve(data.file);
    if (isSuite || isFile || children[data.nesting]) {
      // Leaves only, except a suite or file that failed by itself (a hook, an uncaught error, or the
      // process killed after some tests ran, e.g. out of memory): that must count, or the tests it
      // never ran would vanish from the run unnoticed.
      if (type !== 'test:fail' || failureType === 'subtestsFailed' || failureType === 'cancelledByParent') continue;
      // Exit code 1 after a failing test is just that failure (a file on the known list always ends so); with
      // --test-force-exit node then sometimes calls it "test failed", having lost the end of the stream.
      // A real crash has a signal (out of memory: SIGKILL / SIGABRT) or another code, or no test failed.
      const error = data.details?.error;
      if (isFile && !error?.signal && error?.exitCode === 1 && blockFailedFor(file)) { block = []; continue; }
      if (isFile) block = [];
      const test = isFile ? `${file} (the file itself)` : `${[...names.slice(0, data.nesting), data.name].join(' > ')} (the suite itself)`;
      const message = String(data.details?.error?.cause?.message || data.details?.error?.message || '').split('\n')[0].slice(0, 200);
      yield `${JSON.stringify({ file, test, status: 'fail', whole: true, ...(message ? { message } : {}) })}\n`;
      continue;
    }
    const skipped = (data.skip !== undefined && data.skip !== false) || (data.todo !== undefined && data.todo !== false);
    const status = skipped ? 'skip'
      : type === 'test:pass' ? 'pass'
      : failureType === 'cancelledByParent' ? 'cancelled'
      : 'fail';
    const test = [...names.slice(0, data.nesting), data.name].join(' > ');
    if (isTestFile(file) && block.some(l => isTestFile(l.file) && l.file !== file)) {
      let last = block.length - 1;
      while (last >= 0 && !(isTestFile(block[last].file) && block[last].file !== file)) last--;
      block = block.slice(last + 1); // a new file's block (with any of its helper-defined tests before it)
    }
    block.push({ file, failed: status === 'fail' });
    const message = status === 'fail' ? String(data.details?.error?.cause?.message || data.details?.error?.message || '').split('\n')[0].slice(0, 200) : undefined;
    yield `${JSON.stringify({ file, test, status, ...(message ? { message } : {}) })}\n`;
  }
}
