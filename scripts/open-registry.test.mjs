// Tests for scripts/open-registry.mjs — the generator behind docs/OPEN.md.
// Owner rules under test (13 Dec 2026): severity and status are evidence, never
// wording guesses; staleness is caught by --lint (structure) without blocking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  sourceSeverity,
  gradeFromHeading,
  scanSources,
  findDuplicates,
  buildRegistry,
  renderOpenMd,
  lintRegistry,
  buildIssueInventory,
  parseIssueBody,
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

test('source IDs parse completely: EU-A4 never collapses into A-4', () => {
  const raw = scanSources();
  const euA4 = raw.filter(i => i.sourceId && i.sourceId.startsWith('EU-A4'));
  assert.ok(euA4.length >= 1, 'expected EU-A4 rows in AI-14');
  for (const it of euA4) assert.notEqual(it.sourceId, 'A-4');
  // No row may claim a parenthetical section reference as its ID.
  const bogus = raw.filter(i => i.sourceId === 'A-4' && i.file === 'docs/coordination/AI-14.md');
  assert.equal(bogus.length, 0, 'AI-14 rows must keep their EU-… IDs');
});

test('findings merge only on exact file:line or explicit source ID', () => {
  const raw = scanSources();
  const { items } = buildRegistry();
  const pr044 = items.find(i => i.sourceId === 'PR-044' && i.kind === 'findings');
  const pr037 = items.find(i => i.sourceId === 'PR-037' && i.kind === 'findings');
  assert.ok(pr044 && pr037, 'both findings must exist');
  // Owner P1: PR-044 must never fold into PR-037. It may merge with its own
  // AI-queue copy (same explicit source ID — by design), just not across IDs.
  const pr037row = `${pr037.file}:${pr037.line}`;
  if (pr044.status === 'duplicate') {
    assert.notEqual(pr044.duplicateOf, pr037row, 'PR-044 must not fold into PR-037 (owner P1)');
    assert.ok(!String(pr044.duplicateOf).includes('PR-037'));
  }
  const raw044 = raw.find(i => i.kind === 'findings' && i.sourceId === 'PR-044');
  const raw037 = raw.find(i => i.kind === 'findings' && i.sourceId === 'PR-037');
  assert.notEqual(raw044.filePath, raw037.filePath, 'distinct locations stay distinct');
  // Every auto-duplicate names a target that carries an exact line.
  for (const it of items) {
    if (it.status !== 'duplicate' || !it.duplicateOf) continue;
    if (it.duplicateOf.startsWith('manual merge')) continue;
    assert.match(it.duplicateOf, /:\d+/, `${it.openId} duplicate target lacks a line`);
  }
});

test('parked [P] boxes stay in the backlog instead of vanishing', () => {
  const { items } = buildRegistry();
  const parked = items.filter(i => i.status === 'parked');
  assert.ok(parked.length > 0, 'expected parked [P] rows');
  for (const it of parked) assert.ok((it.verifyNote || '').includes('parked'), it.openId);
});

test('OPEN IDs are stable across rebuilds', () => {
  const a = buildRegistry();
  const b = buildRegistry();
  assert.deepEqual(a.items.map(i => i.openId), b.items.map(i => i.openId));
  const byId = new Map(b.items.map(i => [i.openId, i]));
  assert.equal(byId.size, b.items.length, 'IDs must be unique');
  // The persisted assignment file must exist once generated (committed to the repo).
  assert.ok(
    fs.existsSync(path.join(process.cwd(), 'docs/open-registry-ids.json')),
    'docs/open-registry-ids.json missing — run the generator',
  );
});

test('issue inventory is dynamic: a new issue needs no script edit', () => {
  const previous = [{ number: 999, title: 'Old cached issue', checkboxes: [] }];
  const inv = buildIssueInventory([{ number: 150, title: 'Independent audit gate' }], previous);
  const nums = inv.map(i => i.number);
  assert.ok(nums.includes(150), 'newly opened issue must be discovered');
  assert.ok(nums.includes(999), 'previously cached issue must be retained (closed/reopened history)');
  assert.equal(inv.find(i => i.number === 999).state, 'closed');
});

test('parseIssueBody reads ids, brackets and section grades', () => {
  const body = [
    '## Major',
    '- [ ] P0.1 First subtask of the audit.',
    '- [ ] [PR-044](https://example.invalid/x) approval bypass.',
    '- [x] F1 done one.',
    '## Nitpicks',
    '- [ ] A nitpick.',
  ].join('\n');
  const cbs = parseIssueBody(body);
  assert.deepEqual(cbs.map(c => [c.id, c.checked, c.grade]), [
    ['P0.1', false, 'P1'],
    ['PR-044', false, 'P1'],
    ['F1', true, 'P1'],
    [null, false, 'P3'],
  ]);
});

test('active AI-7 numbered queue entries are rows with their inline status', () => {
  const raw = scanSources();
  const ai7 = raw.filter(i => i.file === 'docs/coordination/AI-7.md' && i.line >= 13 && i.line <= 22);
  assert.equal(ai7.length, 10, 'AI-7 lines 13–22 are ten numbered [~] tasks');
  for (const it of ai7) {
    assert.equal(it.check, '~', `${it.sourceId} keeps its inline [~] marker`);
    assert.ok(it.sourceId, `${it.line} must parse a source ID`);
  }
});

test('finding locations never bleed across headings', () => {
  const raw = scanSources();
  const pr010 = raw.find(i => i.kind === 'findings' && i.sourceId === 'PR-010');
  const pr013 = raw.find(i => i.kind === 'findings' && i.sourceId === 'PR-013');
  assert.ok(pr010 && pr013);
  assert.notEqual(pr010.filePath, pr013.filePath, 'PR-010 must not inherit PR-013’s location');
  const { items } = buildRegistry();
  const row013 = items.find(i => i.kind === 'findings' && i.sourceId === 'PR-013');
  assert.notEqual(row013.status, 'duplicate', 'PR-013 stays its own row');
});

test('retired-lane rows are unassigned, not dispatched to retired agents', () => {
  const { items } = buildRegistry();
  const retired = items.filter(i =>
    i.kind === 'ai-queue' && /AI-(\d+)\.md$/.test(i.file)
    && Number(i.file.match(/AI-(\d+)\.md$/)[1]) > 7
    && i.status !== 'duplicate');
  assert.ok(retired.length > 0, 'expected retired-lane rows');
  for (const it of retired) {
    assert.equal(it.owner, 'unassigned', `${it.file}:${it.line} must not dispatch to a retired lane`);
    assert.ok(/retired lane|transfer/.test(it.evidence), `${it.openId} explains why it is unassigned`);
  }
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
