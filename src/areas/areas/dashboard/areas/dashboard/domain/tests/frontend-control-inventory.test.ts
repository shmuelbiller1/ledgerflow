import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { hardcodedColorCandidates } from '../../scripts/hardcoded-color-candidates.mjs';

test('frontend control inventory emits stable source-candidate data and readable summary', () => {
  const dir = mkdtempSync(join(process.cwd(), '.tmp-ledgerflow-ui-inventory-'));
  try {
    const output = join(dir, 'inventory.json');
    const run = spawnSync(process.execPath, ['scripts/frontend-control-inventory.mjs', output], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const result = JSON.parse(readFileSync(output, 'utf8')) as {
      scope: string; summary: { total: number; byType: Record<string, number>; nativeFileInputs: number; customClickable: number; byArea: Record<string, number>; nodesWithHardcodedColorCandidates: number; accessibleNameCandidates: number; missingStateSemanticsCandidates: number; plainTextLinkCandidates: number; selectedWithoutSharedState: number; fieldsWithoutSharedClass: number };
      controls: Array<{ file: string; line: number; type: string; candidatePlainTextAffordance: boolean }>;
    };
    assert.match(result.scope, /Static JSX source candidates/);
    assert.ok(result.summary.total > 1000);
    assert.ok(result.summary.byType.button > 0);
    assert.ok(result.summary.nativeFileInputs > 0);
    const baseline = JSON.parse(readFileSync('docs/frontend-control-inventory-baseline.json', 'utf8')) as { limits: { customClickable: number; nativeFileInputs: number; hardcodedColorNodes: number; accessibleNameCandidates: number; missingStateSemanticsCandidates: number; plainTextLinkCandidates: number; selectedWithoutSharedState: number; fieldsWithoutSharedClass: number } };
    assert.ok(result.summary.customClickable <= baseline.limits.customClickable,
      `custom-clickable candidates grew from reviewed ceiling ${baseline.limits.customClickable}`);
    assert.ok(result.summary.nativeFileInputs <= baseline.limits.nativeFileInputs,
      `native file inputs grew from reviewed ceiling ${baseline.limits.nativeFileInputs}`);
    assert.ok(result.summary.nodesWithHardcodedColorCandidates <= baseline.limits.hardcodedColorNodes,
      `hardcoded color candidates grew from reviewed ceiling ${baseline.limits.hardcodedColorNodes}`);
    assert.ok(result.summary.accessibleNameCandidates <= baseline.limits.accessibleNameCandidates,
      'new likely unnamed icon actions need an accessible name or a reviewed exception');
    assert.ok(result.summary.missingStateSemanticsCandidates <= baseline.limits.missingStateSemanticsCandidates,
      'new stateful ARIA widgets need their required state attributes');
    assert.ok(result.summary.selectedWithoutSharedState <= baseline.limits.selectedWithoutSharedState,
      'unclassified selected-state controls must not grow beyond the reviewed source baseline');
    assert.ok(result.summary.plainTextLinkCandidates <= baseline.limits.plainTextLinkCandidates,
      'text-link affordance candidates need a visible resting-state cue');
    assert.ok(result.summary.fieldsWithoutSharedClass <= baseline.limits.fieldsWithoutSharedClass,
      'fields outside the shared .input-field class must not grow beyond the reviewed migration baseline');
    assert.ok(result.controls.some((row) => row.file === 'src/components/ui/AsyncButton.tsx' && row.type === 'button' && row.line > 0));
    assert.equal(result.controls.some((row) => row.file.startsWith('src/tests/')), false,
      'test-only JSX fixtures must not contribute to production candidate counts');
    assert.match(readFileSync(join(dir, 'inventory.md'), 'utf8'), /Static source candidates only/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every source area with controls has a business-area label', () => {
  const dir = mkdtempSync(join(process.cwd(), '.tmp-ledgerflow-ui-inventory-areas-'));
  try {
    const output = join(dir, 'inventory.json');
    const run = spawnSync(process.execPath, ['scripts/frontend-control-inventory.mjs', output], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const result = JSON.parse(readFileSync(output, 'utf8')) as {
      summary: { byArea: Record<string, number>; unlabelledAreas: Record<string, number> };
      controls: Array<{ file: string; area: string | null; sourceArea: string | null }>;
    };
    const unlabelled = [...new Set(result.controls
      .filter((row) => !row.area || !row.area.trim() || !row.sourceArea)
      .map((row) => row.sourceArea ?? 'unknown'))];
    assert.deepEqual(unlabelled, [], `source areas with controls need a business-area label: ${unlabelled.join(', ')}`);
    assert.deepEqual(result.summary.unlabelledAreas, {});
    assert.equal(Object.values(result.summary.byArea).filter((count) => count > 0).length,
      new Set(result.controls.map((row) => row.area)).size,
      'every area represented by controls must be counted in summary.byArea');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hardcoded foreground color detector catches black/white and opacity variants the shade pattern missed', () => {
  assert.deepEqual(hardcodedColorCandidates('<div className="bg-[var(--brass)] text-black" />'), ['text-black']);
  assert.deepEqual(hardcodedColorCandidates('<div className="text-black/75" />'), ['text-black/75']);
  assert.deepEqual(hardcodedColorCandidates('<span className="placeholder:text-white/20 hover:text-white" />'), ['text-white/20', 'text-white']);
  assert.deepEqual(hardcodedColorCandidates('<Star className="fill-black stroke-white" />'), ['fill-black', 'stroke-white']);
  assert.deepEqual(hardcodedColorCandidates('<div className="bg-[var(--brass)] text-[var(--on-brass)]/75 border-[var(--line)]" />'), []);
});
