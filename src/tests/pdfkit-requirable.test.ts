/**
 * The production server is a CommonJS bundle with pdfkit left external (package.json "build"), so pdfkit and the
 * font package it pulls in must load with require(). pdfkit 0.21 brought fontkit 3, an ES module: on Vercel's
 * Node 24 every API request then crashed with ERR_REQUIRE_ESM (30 Nov – 2 Dec 2026).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

test('pdfkit and its fontkit are CommonJS, so the CommonJS server bundle can require them', () => {
  // the file require() picks for pdfkit's fontkit: a CommonJS build (.cjs, or .js in a package that is not
  // "type": "module"). fontkit 2 maps require to dist/main.cjs; fontkit 3 has only an ES module build.
  const entry = createRequire(require.resolve('pdfkit')).resolve('fontkit');
  let dir = dirname(entry);
  while (!existsSync(join(dir, 'package.json'))) dir = dirname(dir);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { type?: string; version: string };
  const commonJs = entry.endsWith('.cjs') || (entry.endsWith('.js') && pkg.type !== 'module');
  assert.ok(commonJs, `fontkit ${pkg.version} resolves to an ES module (${entry}); the server bundle would crash on require()`);
  assert.doesNotThrow(() => require('pdfkit'));
});
