/**
 * D-62: bundle size per route (scripts/route-bundle-report.mjs). What opening a screen first downloads on top of
 * the first load, from the build manifest. The sizes below are made up and added by hand.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { manifestKey, markdownTable, registryRoutes, routeSizes, type Manifest } from '../../scripts/route-bundle-report.mjs';

// index.html → app.js, which statically needs react.js; the screens are lazy.
// sales → sales.js + grid.js + i18n.js (+ sales.css); purchases → purchases.js + grid.js + i18n.js + react.js (already loaded)
// help → help.js + i18n.js; reports/Index → reports.js
const manifest: Manifest = {
  'index.html': { file: 'app.js', isEntry: true, imports: ['_react.js'], dynamicImports: ['src/components/sales/Sales.tsx'], css: ['app.css'] },
  '_react.js': { file: 'react.js' },
  'src/components/sales/Sales.tsx': { file: 'sales.js', isDynamicEntry: true, imports: ['_grid.js', '_i18n.js', 'index.html'], css: ['sales.css'] },
  'src/components/purchases/Purchases.tsx': { file: 'purchases.js', isDynamicEntry: true, imports: ['_grid.js', '_react.js'] },
  'src/components/help/Help.tsx': { file: 'help.js', isDynamicEntry: true, imports: ['_i18n.js'] },
  'src/components/reports/index.tsx': { file: 'reports.js', isDynamicEntry: true },
  '_grid.js': { file: 'grid.js', imports: ['_i18n.js'] },
  '_i18n.js': { file: 'i18n.js' },
};
const gzip: Record<string, number> = {
  'app.js': 300_000, 'react.js': 50_000, 'app.css': 30_000,
  'sales.js': 30_000, 'sales.css': 2_000, 'purchases.js': 20_000, 'help.js': 10_000, 'reports.js': 5_000,
  'grid.js': 20_000, 'i18n.js': 180_000,
};

describe('D-62 bundle size per route', () => {
  it('reads the tabs and their lazy imports from the registry', () => {
    const source = `export const VIEW_COMPONENTS = {\n  'sales': lazy(() => import('../components/sales/Sales')),\n  'help': lazy(() => import('../components/help/Help')),\n  // 'x': not a route\n};`;
    assert.deepEqual(registryRoutes(source), [{ tab: 'sales', module: 'src/components/sales/Sales' }, { tab: 'help', module: 'src/components/help/Help' }]);
    const real = registryRoutes(fs.readFileSync('src/config/registry.tsx', 'utf8'));
    assert.ok(real.length > 100, `the registry has ${real.length} lazy screens`);
    assert.ok(real.some(route => route.tab === 'sales' && route.module === 'src/components/sales/Sales'));
  });

  it('finds the manifest key whatever extension the import left out', () => {
    assert.equal(manifestKey(manifest, 'src/components/sales/Sales'), 'src/components/sales/Sales.tsx');
    assert.equal(manifestKey(manifest, 'src/components/reports'), 'src/components/reports/index.tsx');
    assert.equal(manifestKey(manifest, 'src/components/nowhere'), null);
  });

  it('each route: its chunks and stylesheets less the first load, largest first, shared chunks counted for each', () => {
    const rows = routeSizes(manifest, [
      { tab: 'help', module: 'src/components/help/Help' },
      { tab: 'sales', module: 'src/components/sales/Sales' },
      { tab: 'purchases', module: 'src/components/purchases/Purchases' },
      { tab: 'reports', module: 'src/components/reports' },
      { tab: 'gone', module: 'src/components/gone/Gone' },
    ], file => gzip[file]);
    assert.deepEqual(rows.map(row => [row.tab, row.gzipBytes, row.ownBytes, row.files, Boolean(row.missing)]), [
      // 30,000 + 2,000 + 20,000 + 180,000; app.js, react.js and app.css came with the first load
      ['sales', 232_000, 30_000, 4, false],
      // 20,000 + 20,000 + 180,000; react.js already loaded
      ['purchases', 220_000, 20_000, 3, false],
      ['help', 190_000, 10_000, 2, false],
      ['reports', 5_000, 5_000, 1, false],
      ['gone', 0, 0, 0, true],
    ]);
    const table = markdownTable(rows.slice(0, 1));
    assert.match(table, /\| `sales` \| 226\.6 \| 29\.3 \| 4 \|/, '232,000 / 1,024 = 226.6 KB; 30,000 / 1,024 = 29.3 KB');
  });
});
