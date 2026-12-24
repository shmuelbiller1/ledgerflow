// Tests for scripts/open-registry.mjs — the generator behind docs/OPEN.md.
// Owner rules under test (13 Dec 2026): severity and status are evidence, never
// wording guesses; staleness is caught by --lint (structure) without blocking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  sourceSeverity,
  verifyItem,
  gradeFromHeading,
  scanSources,
  findDuplicates,
  buildRegistry,
  renderOpenMd,
  lintRegistry,
  buildIssueInventory,
  parseIssueBody,
  extractSourceId,
  inferStatus,
  parseAuditTables,
  listOpenIssues,
} from './open-registry.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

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
  // For every ID whose files are named in mergeIds, exactly one non-duplicate row may
  // survive among those files. Rows from files NOT named in the mapping are an
  // independently numbered queue (AI-12's N-12 is a bill-approval task, not TRACKER's
  // drill-down) and must stay separate — an ID alone is not an identity (Codex P2).
  const mergeIds = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/open-registry-overrides.json'), 'utf8')).mergeIds || {};
  const seen = new Map();
  for (const it of items) {
    if (it.status === 'duplicate' || it.kind === 'github' || it.kind === 'audit-frozen') continue;
    if (!it.sourceId || !/^[A-Z]{1,4}-\d/.test(it.sourceId)) continue;
    const mapped = new Set(mergeIds[it.sourceId] || []);
    if (!mapped.has(it.file)) continue;
    assert.ok(!seen.has(it.sourceId), `source ID ${it.sourceId} open twice among mapped files: ${seen.get(it.sourceId)} and ${it.openId}`);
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
    // A closed GitHub issue is lifecycle evidence — the cache records state 'closed'.
    const fromGithubClosed = it.kind === 'github' && it.githubClosed === true;
    const fromPr = it.kind === 'foryou' && it.evidence.includes('PRs verified merged');
    assert.ok(fromTick || fromGithub || fromGithubClosed || fromPr, `unverified done: ${it.file} ${it.title.slice(0, 60)}`);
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

test('a FINDINGS heading that ends "fixed in #N" is a tick; a partial fix is not', () => {
  const byId = new Map(scanSources().filter(i => i.kind === 'findings').map(i => [i.sourceId, i]));
  assert.equal(byId.get('PR-001').check, 'x');
  assert.deepEqual(byId.get('PR-001').prRefs, ['1094']);
  assert.equal(byId.get('PR-017').check, ' ', '"counting fixed in" is partial');
  assert.equal(byId.get('PR-019').check, ' ');
});

test('a missing code file reopens nothing that is ticked, but still flags an open row', () => {
  const gone = { filePath: 'src/no/such/file.ts:10' };
  assert.equal(verifyItem({ ...gone, check: 'x' }).status, 'done');
  assert.match(verifyItem({ ...gone, check: 'x' }).codeDrift, /not found/);
  assert.equal(verifyItem({ ...gone, check: ' ' }).status, 'needs-verification');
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

test('parseIssueBody keeps [~] partial and [X] ticked boxes as rows', () => {
  const body = ['- [~] B4 partly done, gaps named.', '- [X] B5 done with a capital X.', '- [x] B6 done.', '- [ ] B7 open.'].join('\n');
  const cbs = parseIssueBody(body);
  assert.deepEqual(cbs.map(c => [c.id, c.checked, Boolean(c.partial)]), [
    ['B4', false, true],
    ['B5', true, false],
    ['B6', true, false],
    ['B7', false, false],
  ]);
});

test('active AI-7 numbered queue entries are rows with their inline status', () => {
  const raw = scanSources();
  const ai7 = raw.filter(i => i.file === 'docs/coordination/AI-7.md' && i.line >= 13 && i.line <= 22);
  assert.equal(ai7.length, 10, 'AI-7 lines 13–22 are ten numbered queue entries');
  const sourceLines = fs.readFileSync(path.join(ROOT, 'docs/coordination/AI-7.md'), 'utf8').split(/\r?\n/);
  for (const it of ai7) {
    const sourceStatus = sourceLines[it.line - 1]?.match(/\[([ x~pP])\]/i)?.[1].toLowerCase();
    assert.ok(sourceStatus, `${it.sourceId} has an inline status marker`);
    assert.equal(it.check, sourceStatus, `${it.sourceId} parsing preserves its inline status marker`);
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
  assert.ok(a.includes('| ID | Sev | Owner | Status | Title | Source | Code check | Evidence |'));
  // Rows are single lines (newlines escaped) so the markdown tables stay parseable.
  for (const line of a.split('\n')) {
    if (line.startsWith('| OPEN-')) assert.ok(!/[^\\]\n/.test(line));
  }
});

test('extractSourceId: incidental mentions are not identities, labelled leads are', () => {
  // The anywhere-in-text fallback is gone: a nit that merely mentions SEC-13(n)
  // must not inherit SEC-13 and be suppressed as its duplicate (Codex P2).
  assert.equal(
    extractSourceId('- [ ] Nits: dead useDialog in useApiHubModel.ts:51; SEC-13(n) reviewedAtRevision'),
    null);
  // The lead position still reads IDs behind checkbox/numbering markers.
  assert.equal(extractSourceId('- [ ] C-71 the rest: empty states on lists.'), 'C-71');
  assert.equal(extractSourceId('1. N-12 the rest: drill-down from dashboard figures.'), 'N-12');
  // Bold labels and the EU-A4 pattern are unchanged.
  assert.equal(extractSourceId('**EU-A4 "Coming from QuickBooks?" on the first screen** (§A-4): offer'), 'EU-A4');
  assert.equal(extractSourceId('- [x] **N-12 "Held for approval" says who and why** — a bill'), 'N-12');
});

test('inferStatus requires EVERY referenced PR to be fetched and merged', () => {
  const heading = { kind: 'foryou', check: ' ', title: '3 Dec — saved facts (PRs #1142 and #1143)', prRefs: ['1142', '1143'] };
  // Only #1143 cached — the old filter(Boolean) closed the section anyway (Codex P2).
  assert.notEqual(inferStatus(heading, { '1143': { type: 'pr', state: 'merged' } }), 'done');
  // An open earlier PR blocks done even when the later one is merged.
  assert.notEqual(inferStatus(heading, { '1142': { type: 'pr', state: 'open' }, '1143': { type: 'pr', state: 'merged' } }), 'done');
  // Complete and merged — and only then.
  assert.equal(inferStatus(heading, { '1142': { type: 'pr', state: 'merged' }, '1143': { type: 'pr', state: 'merged' } }), 'done');
});

test('N-12 identity: AI-12 approval stays its own row, drill-down cluster still merges', () => {
  const { items } = buildRegistry();
  const a12 = items.find(i => i.file === 'docs/coordination/AI-12.md' && i.sourceId === 'N-12');
  assert.ok(a12, 'AI-12 N-12 row exists');
  assert.notEqual(a12.status, 'duplicate', 'independently numbered N-12 must not be suppressed as a duplicate');
  const tracker = items.find(i => i.file === 'docs/TRACKER.md' && i.sourceId === 'N-12');
  assert.ok(tracker, 'TRACKER N-12 row exists');
  assert.equal(tracker.status, 'duplicate', 'mapped drill-down files still merge (canonical is the active AI-3 row)');
  assert.ok(tracker.duplicateOf && tracker.duplicateOf.startsWith('docs/coordination/AI-3.md'),
    `drill-down canonical should be AI-3's row, got ${tracker.duplicateOf}`);
});

test('lintRegistry rejects a row that lost a column in the open table', () => {
  const original = fs.readFileSync(path.join(ROOT, 'docs/OPEN.md'), 'utf8');
  try {
    const lines = original.split('\n');
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('## Open —') ) { // first open table follows
        for (let j = i; j < lines.length; j++) {
          if (/^\| OPEN-\d+ \|/.test(lines[j])) { idx = j; break; }
        }
        break;
      }
    }
    assert.ok(idx >= 0, 'found an open row to mutate');
    const cells = lines[idx].split(/(?<!\\)\|/);
    assert.equal(cells.length, 10, 'open rows have 10 cells (Code check column included)');
    cells.splice(8, 1); // drop the evidence cell -> 8 cells, which used to pass
    lines[idx] = cells.join('|');
    fs.writeFileSync(path.join(ROOT, 'docs/OPEN.md'), lines.join('\n'));
    const { ok, errors } = lintRegistry();
    assert.equal(ok, false, 'lint must fail on a column-shifted open row');
    assert.ok(errors.some(e => /columns in the "Open/.test(e)), `expected a column-count error, got: ${errors.slice(0, 3).join(' | ')}`);
  } finally {
    fs.writeFileSync(path.join(ROOT, 'docs/OPEN.md'), original);
  }
});

test('closed GitHub issues are history, not outstanding work', () => {
  const cachePath = path.join(ROOT, 'docs/open-registry-github.json');
  const original = fs.readFileSync(cachePath);
  try {
    const cache = JSON.parse(original.toString('utf8'));
    cache.issues.push({ number: 999999, title: 'Fixture: closed with no checkboxes', state: 'closed', owner: 'unassigned', checkboxes: [] });
    fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2) + '\n');
    const { items } = buildRegistry();
    const row = items.find(i => i.githubIssue === 999999);
    assert.ok(row, 'closed issue still appears as history');
    assert.equal(row.status, 'done', 'closed issue must not be outstanding');
    assert.ok(row.evidence.includes('GitHub #999999 closed'), `evidence names the closure: ${row.evidence}`);
  } finally {
    fs.writeFileSync(cachePath, original);
  }
});

test('override keys are identities: file+title, never a line number or truncated title', () => {
  // OPEN-047..050 are four unrelated BUG_PATTERNS findings whose titles share the
  // same first 40 characters — one correction key used to close all four (Codex P2).
  const ovPath = path.join(ROOT, 'docs/open-registry-overrides.json');
  const original = fs.readFileSync(ovPath);
  try {
    const base = buildRegistry();
    const four = base.items.filter(i => ['OPEN-047', 'OPEN-048', 'OPEN-049', 'OPEN-050'].includes(i.openId));
    assert.equal(four.length, 4, 'the four findings exist');
    const target = four[0];
    assert.ok(!target.sourceId, 'these findings are unlabelled');
    const ov = JSON.parse(original.toString('utf8'));
    ov.overrides = { ...(ov.overrides || {}), [`${target.file}:${target.title}`]: { status: 'done', evidence: 'fixture override' } };
    fs.writeFileSync(ovPath, JSON.stringify(ov, null, 2) + '\n');
    const after = buildRegistry().items;
    const byId = new Map(after.map(i => [i.openId, i]));
    assert.equal(byId.get(target.openId).status, 'done', 'the addressed row takes the override');
    for (const other of four.slice(1)) {
      assert.equal(byId.get(other.openId).status, other.status,
        `${other.openId} must retain its original status rather than inheriting ${target.openId}'s override`);
      assert.deepEqual(byId.get(other.openId).override, other.override,
        `${other.openId} must retain its own override, including if it was already done`);
    }
  } finally {
    fs.writeFileSync(ovPath, original);
  }
});

test('OPEN IDs survive a line shift: identity is file+title, not a line number', () => {
  const src = path.join(ROOT, 'docs/TRACKER.md');
  const orig = fs.readFileSync(src, 'utf8');
  try {
    const before = buildRegistry();
    const target = before.items.find(i => i.file === 'docs/TRACKER.md' && !i.sourceId && i.status !== 'duplicate');
    assert.ok(target, 'TRACKER has an unlabelled row');
    assert.ok(target.openId, 'it has an ID');
    // Insert a line above everything: every line number in the file moves.
    fs.writeFileSync(src, '<!-- id-shift-fixture -->\n' + orig);
    const after = buildRegistry();
    const same = after.items.find(i => i.openId === target.openId);
    assert.ok(same, `${target.openId} must still exist after the shift`);
    assert.equal(same.title, target.title, 'the same finding keeps its ID');
    assert.equal(same.file, 'docs/TRACKER.md');
  } finally {
    fs.writeFileSync(src, orig);
  }
});

test('an override cannot be re-targeted by inserting a line above its row', () => {
  const ovPath = path.join(ROOT, 'docs/open-registry-overrides.json');
  const src = path.join(ROOT, 'docs/BUG_PATTERNS.md');
  const ovOrig = fs.readFileSync(ovPath);
  const srcOrig = fs.readFileSync(src);
  try {
    // Two open rows of its own: the real list may have none left.
    const rows = ['first', 'second'].map(name => '- [ ] `silent-catch` src/fixture-' + name + '.ts:1 — fixture');
    const listed = srcOrig.toString('utf8').trimEnd() + '\n' + rows.join('\n') + '\n';
    fs.writeFileSync(src, listed);
    const base = buildRegistry();
    const target = base.items.find(i => i.file === 'docs/BUG_PATTERNS.md' && i.title.includes('src/fixture-first.ts'));
    const sibling = base.items.find(i => i.file === 'docs/BUG_PATTERNS.md' && i.title.includes('src/fixture-second.ts'));
    assert.ok(target && sibling, 'two open unlabelled BUG_PATTERNS rows');
    for (const row of [target, sibling]) assert.ok(!row.sourceId && row.status !== 'done', 'open and unlabelled');
    const ov = JSON.parse(ovOrig.toString('utf8'));
    ov.overrides = { ...(ov.overrides || {}), [`${target.file}:${target.title}`]: { status: 'done', evidence: 'fixture override' } };
    fs.writeFileSync(ovPath, JSON.stringify(ov, null, 2) + '\n');
    // Codex repro: a new line above the list shifts every document line.
    fs.writeFileSync(src, '<!-- override-shift-fixture -->\n' + listed);
    const after = buildRegistry().items;
    const byTitle = new Map(after.map(i => [i.file + '|' + i.title, i]));
    const hit = byTitle.get(`${target.file}|${target.title}`);
    const miss = byTitle.get(`${sibling.file}|${sibling.title}`);
    assert.ok(hit && miss, 'both rows resolve');
    assert.equal(hit.status, 'done', 'the addressed row takes the override');
    assert.notEqual(miss.status, 'done', 'the shifted sibling must not inherit it');
  } finally {
    fs.writeFileSync(ovPath, ovOrig);
    fs.writeFileSync(src, srcOrig);
  }
});

test('frozen audit history is read, visible, and never live open', () => {
  const { items, unmergedSameId } = buildRegistry();
  const frozen = items.filter(i => i.kind === 'audit-frozen');
  assert.ok(frozen.length > 500, `expected the old audits to be read, got ${frozen.length}`);
  assert.ok(new Set(frozen.map(i => i.file)).size > 40, `expected many audit files, got ${new Set(frozen.map(i => i.file)).size}`);
  // Never in the live open/done headline sets.
  const live = items.filter(i => i.kind !== 'audit-frozen');
  const open = live.filter(i => !['done', 'duplicate', 'decided'].includes(i.status));
  for (const f of frozen) assert.ok(!open.includes(f), 'a frozen row is never live open');
  assert.ok(frozen.every(i => i.status !== 'duplicate'), 'frozen rows never merge into live clusters');
  // Structured markers map; prose states become needs-verification with verbatim evidence.
  assert.ok(frozen.some(i => i.check === 'x' && i.status === 'done'), 'stated-done audit rows are done');
  const unstated = frozen.find(i => i.unstatedStatus);
  assert.ok(unstated, 'some audits state no structured status');
  assert.equal(unstated.status, 'needs-verification');
  assert.ok(unstated.evidence.includes('audit recorded no structured status'), 'the audit wording is kept in evidence');
  // Unreconciled same-ID pairs are reported, not merged by guess.
  assert.ok(unmergedSameId['N-12'], 'AI-12 independently numbered N-12 stays separate and is reported');
  const md = renderOpenMd(buildRegistry());
  assert.ok(md.includes('## Frozen audit history'), 'the frozen section renders');
  assert.ok(md.includes('The headline decomposed'), 'the Counts headline decomposition renders');
});

test('code checks retain old fingerprints and invalidate verdicts when a cited file disappears or shrinks', () => {
  const dir = fs.mkdtempSync(path.join(ROOT, '.registry-fixture-'));
  const file = path.join(dir, 'sample.ts');
  const relativeFile = path.relative(ROOT, file);
  const previous = { file: relativeFile, line: 3, snippet: 'original', at: '2026-01-01T00:00:00.000Z' };
  try {
    const item = { filePath: `${relativeFile}:3`, check: ' ' };
    for (const recheck of [false, true]) {
      fs.writeFileSync(file, 'one\ntwo');
      const shrunk = verifyItem(item, { key: previous }, 'key', recheck);
      assert.equal(shrunk.status, 'needs-verification');
      assert.match(shrunk.codeDrift, /beyond EOF/);
      assert.deepEqual(shrunk.checkEntry, previous);
      fs.unlinkSync(file);
      const missing = verifyItem(item, { key: previous }, 'key', recheck);
      assert.equal(missing.status, 'needs-verification');
      assert.match(missing.codeDrift, /not found/);
      assert.deepEqual(missing.checkEntry, previous);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('code checks: a drifted code fingerprint flips open rows to needs-verification', () => {
  const ckPath = path.join(ROOT, 'docs/open-registry-code-checks.json');
  const orig = fs.existsSync(ckPath) ? fs.readFileSync(ckPath) : null;
  const src = path.join(ROOT, 'docs/BUG_PATTERNS.md');
  const srcOrig = fs.readFileSync(src);
  try {
    // An open row of its own, on a real line of code: the real list may have none left.
    fs.writeFileSync(src, srcOrig.toString('utf8').trimEnd() + '\n- [ ] `silent-catch` src/App.tsx:1 — fixture\n');
    fs.writeFileSync(ckPath, '{}\n');
    const base = buildRegistry();
    const target = base.items.find(i => i.kind === 'bugpatterns' && i.title.includes('src/App.tsx:1 — fixture') && i.status === 'open');
    assert.ok(target, 'an open BUG_PATTERNS row with a code location');
    const key = `${target.file}:${target.title}`;
    const fp = target.filePath.split(':')[0];
    const lm = target.filePath.match(/:(\d+)/);
    assert.ok(lm, 'filePath carries a line');
    const lineNo = Number(lm[1]);
    const fixture = { [key]: { file: fp, line: lineNo, snippet: '___deliberately wrong fingerprint___', at: '2026-01-01T00:00:00.000Z' } };
    fs.writeFileSync(ckPath, JSON.stringify(fixture, null, 2) + '\n');
    const after = buildRegistry().items.find(i => i.openId === target.openId);
    assert.equal(after.status, 'needs-verification', 'drifted code location needs a human re-check');
    assert.ok(after.evidence.includes('code check FAILED'), `drift named in evidence: ${after.evidence}`);
    // A matching fingerprint leaves the row alone.
    const lineRows = fs.readFileSync(path.join(ROOT, fp), 'utf8').split('\n');
    const line = (lineRows[lineNo - 1] ?? '').trim();
    fs.writeFileSync(ckPath, JSON.stringify({ [key]: { file: fp, line: lineNo, snippet: line, at: '2026-01-01T00:00:00.000Z' } }, null, 2) + '\n');
    const ok = buildRegistry().items.find(i => i.openId === target.openId);
    assert.equal(ok.status, 'open', 'matching fingerprint keeps the row open');
  } finally {
    fs.writeFileSync(src, srcOrig);
    if (orig !== null) fs.writeFileSync(ckPath, orig);
    else if (fs.existsSync(ckPath)) fs.unlinkSync(ckPath);
  }
});

test('audit issue identifiers stay distinct titles (no shared severity override key)', () => {
  const fixture = [
    '## Verified open defects',
    '',
    '| Issue | Sev | What it is | State | Lane |',
    '|---|---|---|---|---|',
    '| #143 | P1 | RMA approvals atomic on the server | Open | AI #1 |',
    '| #141 | P1 | Account Statement PDF ignores period | Open | AI #1 |',
    '| #131 | P1 | Inventory valuation mixes ledgers | Open | AI #1 |',
    '| #130 | P1 | Inventory cost edits change valuation | Open | AI #1 |',
  ].join('\n');
  const rows = parseAuditTables('audit/fixture-issues.md', fixture, 'audit-frozen', 'audit');
  assert.equal(rows.length, 4, 'all four issue rows parse');
  const ids = rows.map(r => r.title);
  assert.deepEqual(ids, ['#143', '#141', '#131', '#130'], 'issue identifiers are kept as titles');
  assert.equal(new Set(ids).size, 4, 'no two rows collapse onto one override key');
  // An ordinal column (no issue identity) still gets its finding text as the title.
  const ordinal = [
    '| # | Finding | Answer |',
    '|---|---|---|',
    '| 1 | Codex P1: figures labeled ILS | fixed |',
  ].join('\n');
  const ord = parseAuditTables('audit/fixture-ordinal.md', ordinal, 'audit-frozen', 'audit');
  assert.equal(ord[0].title, 'Codex P1: figures labeled ILS', 'ordinal rows take the finding column');
});

test('open-issue listing paginates to exhaustion and refuses a truncated inventory', () => {
  // Page 1 full → must fetch page 2; short page 2 → stop.
  const calls = [];
  // Page 1 is FULL but contains pull requests: the filtered issue count is below
  // perPage, and pagination must still continue (Codex P2 on the exhaustion check).
  const pages = [
    [
      ...Array.from({ length: 90 }, (_, i) => ({ number: i + 1, title: `issue ${i + 1}` })),
      ...Array.from({ length: 10 }, (_, i) => ({ number: 9000 + i, title: `pr ${i}`, pull_request: {} })),
    ],
    Array.from({ length: 3 }, (_, i) => ({ number: 200 + i, title: `tail ${i}` })),
  ];
  const runner = args => {
    const m = String(args[1]).match(/[?&]page=(\d+)/);
    calls.push(Number(m[1]));
    return JSON.stringify(pages[Number(m[1]) - 1]);
  };
  const all = listOpenIssues(runner, 100, 50);
  assert.deepEqual(calls, [1, 2], 'a full raw page (even PR-heavy) keeps paginating');
  assert.equal(all.length, 93, '90 issues from the mixed page + 3 from the tail page');
  assert.ok(all.every(x => x.number < 9000), 'pull requests never enter the inventory');
  // A short first page stops immediately.
  calls.length = 0;
  const single = args => {
    calls.push(String(args[1]));
    return JSON.stringify([{ number: 9, title: 'only' }]);
  };
  assert.equal(listOpenIssues(single, 100, 50).length, 1);
  assert.equal(calls.length, 1, 'no second fetch after a short page');
  // Hitting the safety bound throws instead of returning a silently capped list.
  const always = () => JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ number: i, title: 'x' })));
  assert.throws(() => listOpenIssues(always, 100, 3), /incomplete inventory/, 'refuses truncation');
});

test('--recheck-code in the writing branch refreshes persisted fingerprints', () => {
  const ckPath = path.join(ROOT, 'docs/open-registry-code-checks.json');
  const orig = fs.existsSync(ckPath) ? fs.readFileSync(ckPath) : null;
  try {
    assert.ok(orig, 'code-checks cache exists after a regen');
    const before = JSON.parse(orig.toString('utf8'));
    // Codex repro: the generator branch that writes the cache must honour the flag.
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/open-registry.mjs'), '--recheck-code'], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const after = JSON.parse(fs.readFileSync(ckPath, 'utf8'));
    assert.equal(Object.keys(after).length, Object.keys(before).length, 'same fingerprint set');
    assert.ok(
      Object.keys(after).some(k => before[k] && after[k].at !== before[k].at),
      'at least one fingerprint was re-recorded with a fresh timestamp',
    );
  } finally {
    if (orig !== null) fs.writeFileSync(ckPath, orig);
  }
});

test('plain-language findings in established issue-title tables are kept with their issue id', () => {
  // Codex P2: FINAL_ACCURATE_LIST_2026-11-08-ai4.md §5 rows were skipped because the
  // title cell did not start with an ID/bold/bracket marker.
  const fixture = [
    '| # | Issue Title | Verified Code State | Action / Status |',
    '|---|---|---|---|',
    '| **342** | Date display/year filtering TZ safety | Screen civil date fixed | Screens protected |',
    '| **274** | Settings shortcuts leave active panel off-screen | Targeted tests pass | UI responsive |',
    '| **161** | Chained rule overrides depend on array order | Probe confirms 0 chains | Latent; guarded |',
    '| **160** | Israeli VAT equipment split document adapter | Reads document metadata | Functional |',
  ].join('\n');
  const rows = parseAuditTables('audit/fixture-plain.md', fixture, 'audit-frozen', 'audit');
  assert.equal(rows.length, 4, 'all four plain-language findings survive the row gate');
  assert.deepEqual(
    rows.map(r => r.title),
    [
      'Date display/year filtering TZ safety',
      'Settings shortcuts leave active panel off-screen',
      'Chained rule overrides depend on array order',
      'Israeli VAT equipment split document adapter',
    ],
    'descriptive titles are kept verbatim',
  );
  assert.deepEqual(rows.map(r => r.sourceId), ['#342', '#274', '#161', '#160'], 'issue identifiers retained as identity');
});

test('verdicts attach by identity and every verdicted row carries assessed severity and evidence', () => {
  // Point-4 rule: a row marked read against the code must say how bad it is and quote what
  // was read; a fingerprint match alone never produces a verdict.
  const reg = buildRegistry();
  const withV = reg.items.filter(i => i.codeVerdict);
  assert.ok(withV.length >= 200, `expected the read rows to attach, got ${withV.length}`);
  for (const it of withV) {
    assert.ok(['still-open', 'fixed', 'unclear'].includes(it.codeVerdict), `${it.openId}: ${it.codeVerdict}`);
    assert.ok(it.assessedSeverity && /^(P[0-3]|none)$/.test(it.assessedSeverity),
      `${it.openId} must carry an assessed severity (P0..P3|none), got ${it.assessedSeverity}`);
    assert.ok(it.verdictEvidence && it.verdictEvidence.length >= 20,
      `${it.openId} must quote the code it read`);
    assert.ok(it.verdictCheckedAt, `${it.openId} must say when it was read`);
  }
  // Rows with no verdict stay visibly unchecked.
  const untouched = reg.items.find(i => !i.codeVerdict && i.kind === 'github');
  assert.ok(untouched, 'some rows have no verdict');
  assert.equal(untouched.codeVerdict, undefined);
  // The verdict file is keyed by identity (file:sourceId else file:title), never by line alone.
  const verdicts = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/open-registry-verdicts.json'), 'utf8'));
  const sample = withV[0];
  const key = sample.sourceId ? `${sample.file}:${sample.sourceId}` : `${sample.file}:${sample.title}`;
  assert.ok(verdicts[key], `verdict file must hold the identity key ${key}`);
});

test('rendered Code check line reports cited/checked honestly and never prints undefined', () => {
  const reg = buildRegistry();
  const md = renderOpenMd(reg, '2026-12-14');
  const line = md.split('\n').find(l => l.startsWith('**Code check —'));
  assert.ok(line, 'the summary line exists');
  assert.ok(!/undefined|NaN/.test(line), `no undefined counts: ${line}`);
  const cited = reg.items.filter(i =>
    i.kind !== 'audit-frozen' && !['done', 'duplicate', 'decided'].includes(i.status) && i.filePath);
  const checked = cited.filter(i => i.codeVerdict);
  assert.ok(line.includes(`${checked.length} of ${cited.length} open rows that cite code have been read`),
    `counts must match the registry: ${line}`);
  assert.ok(checked.length <= cited.length, 'checked never exceeds cited');
  // Per-item verdict table ships with the same totals in its header.
  const header = md.split('\n').find(l => l.startsWith('## Code check —'));
  if (checked.length) assert.ok(header && header.includes(`${checked.length} open rows read`), header);
});

test('lint enforces the verdict view columns and the assessed-severity gate', () => {
  const { ok, errors } = lintRegistry();
  assert.ok(ok, `real-tree lint must pass: ${errors.slice(0, 3).join(' | ')}`);
  // A verdict row missing its assessed severity is red, not silently shipped.
  const verdictsPath = path.join(ROOT, 'docs/open-registry-verdicts.json');
  const orig = fs.readFileSync(verdictsPath, 'utf8');
  try {
    const bad = JSON.parse(orig);
    const firstKey = Object.keys(bad)[0];
    delete bad[firstKey].assessed;
    fs.writeFileSync(verdictsPath, JSON.stringify(bad, null, 2) + '\n');
    const after = lintRegistry();
    assert.equal(after.ok, false, 'a verdict without an assessed severity must fail lint');
    assert.ok(after.errors.some(e => /assessed/i.test(e)), after.errors.slice(0, 3).join(' | '));
  } finally {
    fs.writeFileSync(verdictsPath, orig);
  }
});
