/** GHSA-2756-j7rr-9464: a ZIP entry cannot escape into a sibling whose name shares the destination prefix. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import JSZip from 'jszip';

const require = createRequire(import.meta.url);
const unzipper = require('unzipper') as { Extract: (options: { path: string }) => NodeJS.WritableStream & { promise(): Promise<void> } };

test('ZIP extraction keeps sibling-prefix and backslash traversal out, while extracting safe files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'lf-zip-slip-'));
  try {
    const destination = path.join(root, 'export');
    const sibling = path.join(root, 'export-sibling');
    await mkdir(sibling);
    const zip = new JSZip();
    zip.file('safe/ok.txt', 'safe');
    zip.file('../export-sibling/escape.txt', 'unsafe');
    zip.file('..\\export-sibling\\backslash.txt', 'unsafe');
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const extractor = unzipper.Extract({ path: destination });
    const done = extractor.promise();
    Readable.from([bytes]).pipe(extractor);
    await done;
    assert.equal(await readFile(path.join(destination, 'safe/ok.txt'), 'utf8'), 'safe');
    await assert.rejects(stat(path.join(sibling, 'escape.txt')), { code: 'ENOENT' });
    await assert.rejects(stat(path.join(sibling, 'backslash.txt')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
