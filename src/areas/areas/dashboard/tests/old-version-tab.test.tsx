/** A tab that was open while a new version went live (24 Dec): one missing file of the side menu showed an error over the whole page. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { FallbackBoundary } from '../components/FallbackBoundary';
import { LazyOverlayBoundary } from '../components/ui/LazyOverlayBoundary';
import { createRetryableLazy } from '../lib/lazyWithRetry';

afterEach(cleanup);
const missing = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://x.test/assets/Group-old.js'));

test('a missing side-menu group is left out, and the page stays', async () => {
  let asked = 0;
  const Group = createRetryableLazy(() => { asked += 1; return missing(); });
  render(<FallbackBoundary><p>My invoice</p><LazyOverlayBoundary quiet label="Group"><Group /></LazyOverlayBoundary></FallbackBoundary>);
  await waitFor(() => assert.equal(asked, 1));
  await new Promise(done => setTimeout(done, 20));
  assert.ok(screen.getByText('My invoice'));
});

test('where nothing else catches it, the page says there is a new version, not a system error', async () => {
  sessionStorage.setItem('ledgerflow_chunk_reload_at', String(Date.now())); // it was loaded again a moment ago
  const Part = createRetryableLazy(missing);
  render(<FallbackBoundary><Part /></FallbackBoundary>);
  assert.ok(await screen.findByRole('button', { name: 'Reload Application' }));
  assert.equal(screen.queryByText(/Failed to fetch/), null);
});

test('every part a layout file loads later stands inside a boundary of its own', () => {
  for (const file of ['src/components/layout/Sidebar.tsx', 'src/components/layout/Header.tsx', 'src/components/layout/CommandPortal.tsx', 'src/core/layout/RootLayout.tsx']) {
    const text = fs.readFileSync(file, 'utf8');
    const inside = [...text.matchAll(/<LazyOverlayBoundary[\s\S]*?<\/LazyOverlayBoundary>/g)].map(m => m[0]).join('\n');
    for (const [, name] of text.matchAll(/const (\w+) = createRetryableLazy\(/g)) assert.match(inside, new RegExp(`<${name}\\b`), `${file}: ${name}`);
  }
});
