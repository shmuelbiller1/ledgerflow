import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * F-11 Startup time: locks per-screen code-splitting (`React.lazy` across `VIEW_COMPONENTS`)
 * and verifies that startup entry modules (`src/main.tsx`, `src/App.tsx`, `src/core/layout/RootLayout.tsx`)
 * never eagerly pull heavy screen views or chart/spreadsheet bundles into the initial load,
 * keeping `firstLoadGzipKb` strictly bounded in `perf/budgets.json` and documented in `docs/perf.md`.
 */
describe('F-11 Startup bundle split invariants', () => {
  test('all registered screen views in src/config/registry.tsx are code-split via lazy() / createRetryableLazy()', () => {
    const registryPath = path.resolve(process.cwd(), 'src/config/registry.tsx');
    const src = fs.readFileSync(registryPath, 'utf8');

    // Count lazy screen declarations in registry.tsx (200+ screens split out of first load)
    const lazyImports = [...src.matchAll(/\blazy\(\s*\(\)\s*=>\s*import\(/g)];
    assert.ok(
      lazyImports.length >= 200,
      `Expected at least 200 lazy-split screen chunks in src/config/registry.tsx, found ${lazyImports.length}`,
    );

    // Ensure registry.tsx has zero eager static imports from ../components/ view modules
    const staticComponentImports = [...src.matchAll(/^import\s+[^;]+from\s+['"]\.\.\/components\/([^'"]+)['"]/gm)]
      .map((m) => m[1]);
    assert.deepEqual(
      staticComponentImports,
      [],
      `src/config/registry.tsx must not statically import screen components into startup bundle: ${staticComponentImports.join(', ')}`,
    );
  });

  test('startup shell (main.tsx, App.tsx, RootLayout.tsx) keeps heavy overlays lazy and firstLoadGzipKb <= 360 KB', () => {
    for (const rel of ['src/main.tsx', 'src/App.tsx', 'src/core/layout/RootLayout.tsx']) {
      const text = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.ok(!/from\s+['"]recharts['"]/.test(text), `${rel} must not eagerly import recharts`);
      assert.ok(!/from\s+['"]exceljs['"]/.test(text), `${rel} must not eagerly import exceljs`);
      assert.ok(!/from\s+['"]pdf-lib['"]/.test(text), `${rel} must not eagerly import pdf-lib`);
    }

    const budgets = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'perf/budgets.json'), 'utf8'));
    assert.ok(budgets.budgets.bundle.firstLoadGzipKb <= 360, 'firstLoadGzipKb budget must stay <= 360 KB');

    const perfDoc = fs.readFileSync(path.resolve(process.cwd(), 'docs/perf.md'), 'utf8');
    assert.match(perfDoc, /Startup time and first-screen bundle split \(F-11\)/);
  });
});
