// Tests for scripts/open-registry.mjs — the generator behind docs/OPEN.md.
// Owner rules under test (13 Dec 2026): severity and status are evidence, never
// wording guesses; staleness is caught by --lint (structure) without blocking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sourceSeverity,
  gradeFromHeading,
  scanSources,
  findDuplicates,
  buildRegistry,
  renderOpenMd,
  lintRegistry,
} from './open-registry.mjs';

test('sourceSeverity only reads grades a source states', () => {
  const base = { kind: 'tracker', title: '' };
  assert.equal(sourceSeverity({ ...base, title: 'Fix the thing (High)' }), 'P1');
  assert.equal(sourceSeverity({ ...base, title: 'Wrong money in payout (Critical)' }), 'P0');
  assert.equal(sourceSeverity({ ...base, title: 'Polish the label [P2]' }), 'P2');
  assert.equal(sourceSeverity({ ...base, title: 'Roadmap item (Later P0)' }), 'P3');
  // No grade stated → unrated, never keyword-guessed from prose.
  assert.equal(sourceSeverity({ ...base, title: 'A leaky abstraction with a bypass and a high chance of confusion' }), 'unrated');
  assert.equal(sourceSeverity({ ...base, title: 'security money tax ledger' }), 'unrated');
  assert.equal(sourceSeverity({ kind: 'todo2', title: 'Tier 1 thing' }), 'unrated');
  // BUG_PATTERNS kind table (documented classification, not prose).
  assert.equal(sourceSeverity({ kind: 'bugpatterns', title: 'server-partial-batch-commit a.ts:1 — x' }), 'P1');
  assert.equal(sourceSeverity({ kind: 'bugpatterns', title: 'sql-trusted-server-exemption b.sql:2 — x' }), 'P1');
  assert.equal(sourceSeverity({ kind: 'bugpatterns', title: 'swallowing-action c.ts:3 — x' }), 'P2');
  // GitHub items: only their own numbering / parenthesised grade, never body prose.
  assert.equal(sourceSeverity({ kind: 'github', title: 'P0.1 Make estimates findable' }), 'P0');
  assert.equal(sourceSeverity({ kind: 'github', title: 'P4.4 Review module combinations' }), 'P3');
  assert.equal(sourceSeverity({ kind: 'github', title: 'A high-risk path is mentioned in prose only' }), 'unrated');
  // A cached issue-section grade wins (set by --refresh-gh).
  assert.equal(sourceSeverity({ kind: 'github', forcedSeverity: 'P1', title: 'no grade in text' }), 'P1');
});

test('gradeFromHeading reads section labels only', () => {
  assert.equal(gradeFromHeading('Major'), 'P1');
  assert.equal(gradeFromHeading('Nitpicks'), 'P3');
  assert.equal(gradeFromHeading('P0'), 'P0');
  assert.equal(gradeFromHeading('Open findings from the 2-day pass'), null);
});

test('scanSources finds items in every source family', () => {
  const raw = scanSources();
  assert.ok(raw.length > 500, `expected a large scan, got ${raw.length}`);
  const kinds = new Set(raw.map(i => i.kind));
  for (const k of ['tracker', 'todo2', 'bugpatterns', 'findings', 'foryou', 'github', 'ai-queue']) {
    assert.ok(kinds.has(k), `missing source kind ${k}`);
  }
});

test('findDuplicates groups the same code site and the same source ID across files', () => {
  const raw = scanSources();
  const groups = findDuplicates(raw);
  assert.ok(groups.length > 0, 'expected duplicate groups');
  assert.ok(
    groups.some(g => g.reason.startsWith('same code site')),
    'expected same-code-site groups (BUG_PATTERNS double counts)',
  );
  // G-17 exists in TRACKER and in AI queues: cross-file source IDs must cluster.
  const g17 = raw.filter(i => i.sourceId === 'G-17');
  if (g17.length > 1) {
    const idGroups = groups.filter(g => g.items.some(i => i.sourceId === 'G-17'));
    assert.ok(idGroups.length >= 1, 'G-17 copies should be grouped');
  }
});

test('registry: duplicates are merged, never double-counted as open', () => {
  const { items } = buildRegistry();
  const dups = items.filter(i => i.status === 'duplicate');
  assert.ok(dups.length > 0, 'expected merged duplicates');
  for (const d of dups) assert.ok(d.duplicateOf, `${d.openId} must name its canonical row`);
  // No two non-duplicate rows share the same source ID outside GitHub issue-local IDs.
  const seen = new Map();
  for (const it of items) {
    if (it.status === 'duplicate' || it.kind === 'github' || it.kind === 'audit-frozen') continue;
    if (!it.sourceId || !/^[A-Z]{1,4}-\d/.test(it.sourceId)) continue;
    assert.ok(!seen.has(it.sourceId), `source ID ${it.sourceId} open twice: ${seen.get(it.sourceId)} and ${it.openId}`);
    seen.set(it.sourceId, it.openId);
  }
});

test('status honesty: FOR_YOU questions are never done, defaults are decided not done', () => {
  const { items } = buildRegistry();
  const forYou = items.filter(i => i.kind === 'foryou');
  assert.ok(forYou.length > 10, 'expected FOR_YOU sections');
  for (const it of forYou) {
    const t = it.title.toLowerCase();
    if (/\?|should|to confirm/.test(t)) {
      assert.notEqual(it.status, 'done', `question marked done: ${it.title}`);
    }
    if (it.status === 'decided') {
      // decided is transcribed, never verified — it must carry no PR-verification claim.
      assert.ok(!it.evidence.includes('PRs verified merged'), `decided claimed PR-verified: ${it.title}`);
    }
    if (/\(defaults? taken\)|\(default taken\)/.test(t) && it.status === 'done') {
      // A default-taken section may only be done via verified merged PRs, never wording.
      assert.ok(it.evidence.includes('PRs verified merged'), `default-taken done without PR verification: ${it.title}`);
    }
  }
  // 'done' anywhere in the registry must be a tick, a GitHub tick, or PR-verified.
  for (const it of items) {
    if (it.status !== 'done') continue;
    const fromTick = it.check === 'x';
    const fromGithub = it.kind === 'github' && it.check === 'x';
    const fromPr = it.kind === 'foryou' && it.evidence.includes('PRs verified merged');
    assert.ok(fromTick || fromGithub || fromPr, `unverified done: ${it.file} ${it.title.slice(0, 60)}`);
  }
});

test('severity vocabulary: only P0–P3 or unrated', () => {
  const { items } = buildRegistry();
  for (const it of items) {
    assert.ok(['P0', 'P1', 'P2', 'P3', 'unrated'].includes(it.severity), `${it.openId}: ${it.severity}`);
  }
  assert.ok(items.some(i => i.severity === 'unrated'), 'expected unrated rows until the check pass');
});

test('lintRegistry passes on the committed repo', () => {
  const { ok, errors } = lintRegistry();
  assert.ok(ok, `lint failed:\n${errors.join('\n')}`);
});

test('renderOpenMd is deterministic for a fixed date', () => {
  const registry = buildRegistry();
  const a = renderOpenMd(registry, '2026-12-13');
  const b = renderOpenMd(registry, '2026-12-13');
  assert.equal(a, b);
  assert.ok(a.startsWith('# OPEN — the one list'));
  assert.ok(a.includes('| ID | Sev | Owner | Status | Title | Source | Evidence |'));
  // Rows are single lines (newlines escaped) so the markdown tables stay parseable.
  for (const line of a.split('\n')) {
    if (line.startsWith('| OPEN-')) assert.ok(!/[^\\]\n/.test(line));
  }
});
