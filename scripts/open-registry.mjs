#!/usr/bin/env node
/**
 * open-registry.mjs — One list: docs/OPEN.md
 *
 * Owner rule (13 Dec 2026): every open finding, question and task lives in
 * docs/OPEN.md with one ID, severity, owner, status and evidence.
 * Every other file (TRACKER.md, TODO_2.md, BUG_PATTERNS.md, FINDINGS.md,
 * coordination/AI-*.md, FOR_YOU.md, audit/*) keeps its detail but only
 * points to OPEN.md. This script is the only way OPEN.md is built:
 *
 *   node scripts/open-registry.mjs           # regenerate docs/OPEN.md
 *   node scripts/open-registry.mjs --lint    # CI hard gate: structure only
 *                                            # (missing/mangled file, bad rows)
 *   node scripts/open-registry.mjs --check   # lint + freshness (local use and
 *                                            # the refresh workflow; CI only
 *                                            # reds this if a PR edited OPEN.md)
 *   node scripts/open-registry.mjs --json    # machine-readable registry
 *   node scripts/open-registry.mjs --refresh-gh  # re-fetch issue grades/states
 *
 * Honesty rules (owner criticism, 13 Dec — no guessing):
 *   - severity: only grades a source states (title grade, issue section grade,
 *     BUG_PATTERNS kind table, "Later P0"); everything else is `unrated`.
 *   - done: only source ticks, GitHub issue ticks, or PRs verified merged.
 *     FOR_YOU wording like "default taken" is `decided` (transcribed record),
 *     never `done`.
 *   - staleness never blocks a branch: CI warns, and
 *     .github/workflows/open-registry-refresh.yml opens the update PR on main.
 *
 * Sources scanned (local, no network needed for --check):
 *   docs/TRACKER.md, docs/TODO_2.md, docs/BUG_PATTERNS.md, FINDINGS.md,
 *   docs/coordination/AI-*.md, docs/COORDINATION.md, docs/FOR_YOU.md,
 *   audit/FINAL_ACCURATE_LIST_*.md + audit/AI*FINAL*.md (frozen history,
 *   scanned for checkboxes only), docs/open-registry-github.json
 *   (cached GitHub audit issues #1317-#1345, their section grades, and the
 *   PR/issue states of every #N a FOR_YOU title references; refresh: --refresh-gh).
 *
 * Manual severity/owner/status corrections live in
 * docs/open-registry-overrides.json — never hand-edit OPEN.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

// S4036 (Sonar vulnerability): never resolve the gh binary through PATH — a
// PATH entry could redirect it. Use a fixed absolute location instead; GitHub-hosted
// runners and Debian/Ubuntu packages install to /usr/bin or /usr/local/bin, Homebrew
// to /opt/homebrew/bin. Failing loudly beats a hijackable lookup, and a failed
// refresh already keeps the previous cache.
const GH_BIN = ['/usr/local/bin/gh', '/usr/bin/gh', '/opt/homebrew/bin/gh'].find(p => {
  try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; }
});
function gh(args) {
  if (!GH_BIN) {
    throw new Error('gh CLI not found at /usr/local/bin/gh, /usr/bin/gh or /opt/homebrew/bin/gh');
  }
  return execFileSync(GH_BIN, args, { encoding: 'utf8', cwd: ROOT });
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OPEN_MD = path.join(ROOT, 'docs/OPEN.md');
const OVERRIDES_PATH = path.join(ROOT, 'docs/open-registry-overrides.json');
const GITHUB_PATH = path.join(ROOT, 'docs/open-registry-github.json');
// Stable OPEN-### IDs: key -> id, persisted so adding or re-grading one finding never
// renumbers the rest (Codex P2: one new checkbox shifted all 1,354 IDs).
const IDS_PATH = path.join(ROOT, 'docs/open-registry-ids.json');
const CODE_CHECKS_PATH = path.join(ROOT, 'docs/open-registry-code-checks.json');
// Human/AI verdicts from actually reading the cited code: which open items are still
// really open, which are already fixed, how bad each one is once you look at the code.
const VERDICTS_PATH = path.join(ROOT, 'docs/open-registry-verdicts.json');

const SOURCES = [
  { file: 'docs/TRACKER.md', kind: 'tracker', owner: 'AI #1' },
  { file: 'docs/TODO_2.md', kind: 'todo2', owner: 'AI #3' },
  { file: 'docs/BUG_PATTERNS.md', kind: 'bugpatterns', owner: 'AI #4' },
  { file: 'FINDINGS.md', kind: 'findings', owner: 'AI #4' },
  { file: 'docs/COORDINATION.md', kind: 'coordination', owner: 'AI #1' },
  { file: 'docs/FOR_YOU.md', kind: 'foryou', owner: 'Owner' },
];

const AI_SOURCES = fs.existsSync(path.join(ROOT, 'docs/coordination'))
  ? fs.readdirSync(path.join(ROOT, 'docs/coordination'))
      .filter(f => /^AI-\d+\.md$/.test(f))
      .sort()
      .map(f => {
        const n = f.match(/AI-(\d+)\.md/)[1];
        return { file: `docs/coordination/${f}`, kind: 'ai-queue', owner: `AI #${n}` };
      })
  : [];

// Every audit snapshot under audit/ (recursively) is frozen history: read them all
// so findings that exist only in an old audit are visible (owner, 13 Dec — the old
// flat FINAL_* filter left ~66 files / ~900 findings unread).
function walkMarkdown(dir) {
  const out = [];
  if (!fs.existsSync(path.join(ROOT, dir))) return out;
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...walkMarkdown(rel));
    else if (e.name.endsWith('.md')) out.push(rel);
  }
  return out;
}
export const AUDIT_FROZEN = walkMarkdown('audit').map(f => ({ file: f, kind: 'audit-frozen', owner: 'AI #1' }));

// ---------- helpers ----------

function read(rel) {
  const p = path.join(ROOT, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
}

// (Title-similarity merging was removed on 13 Dec: wording resemblance is not
// evidence that two findings are the same — only an exact code location or an
// explicit shared source ID may merge rows.)

export function extractSourceId(text) {
  // TRACKER/TODO style: **G-27**, **P2-5**, **FLO-11**, **KBD-1**, **CA-05**;
  // EU queue style: **EU-A4**, **EU-A4b** (letter before the digits); dotted: P0.1.
  // Order matters: bold first (the label convention), then the start of the line —
  // otherwise a parenthetical like "(§A-4)" inside an EU-A4 row wins the scan.
  const core = '([A-Z]{1,4}\\d?(?:-[A-Z]?\\d+[A-Za-z]?)*(?:\\.\\d+)*)';
  const m = text.match(new RegExp('\\*\\*' + core));
  if (m && m[1].includes('-')) return m[1];
  // The lead position also skips checkbox/numbering markers (`- [ ] C-71`, `1. N-12`).
  // Deliberately NO anywhere-in-text fallback: a task that only *mentions* an ID in its
  // description (AI-2's `SEC-13(n)` nit) would inherit that ID and be suppressed as a
  // duplicate of the real task. Unlabelled tasks stay unlabelled (Codex P2, 13 Dec).
  const lead = text.match(new RegExp('^\\s*(?:[-*]\\s*)?(?:\\[[^\\]]*\\]\\s*)?(?:\\d+\\.\\s*)?(?:\\*\\*)?' + core));
  if (lead && lead[1].includes('-')) return lead[1];
  return null;
}

/**
 * Severity comes ONLY from what a source itself states — never from keyword guessing.
 * Anything a source does not grade is `unrated` until the check pass assigns it via
 * docs/open-registry-overrides.json.
 *
 * Source-stated grades recognised:
 *   - a grade word in the item's own title: (Critical) (High) (Major) (Medium) (Minor) (Low) (Nitpick)
 *     — mapped to the P0–P3 scale by the table below (documented translation, conservative:
 *       High/Major = P1; the check pass promotes what is really P0).
 *   - an explicit [P1] / (P2) grade in the text, or a GitHub issue item numbered P0.4 / P1.10.
 *   - the grade of the GitHub issue section a checkbox sits under (## Major, ### Nitpicks, ## P0).
 *   - roadmap "Later P0/P1/P2" — the source says Later, so it is P3 backlog.
 *   - BUG_PATTERNS kind table: server/SQL trust-boundary kinds = P1, client-side kinds = P2
 *     (a classification rule keyed by the scanner's own taxonomy, not by prose).
 */
const GRADE_MAP = { critical: 'P0', major: 'P1', high: 'P1', medium: 'P2', minor: 'P2', low: 'P3', nitpick: 'P3', nitpicks: 'P3' };
// Issue sections are plural in practice ("## Nitpicks"), so the pattern accepts both.
const GRADE_RE = /\b(critical|major|high|medium|minor|low|nitpicks?)\b/i;
const BUG_PATTERN_SEVERITY = {
  'server-partial-batch-commit': 'P1',
  'server-unkeyed-payment-path': 'P1',
  'sql-trusted-server-exemption': 'P1',
  'swallowing-action': 'P2',
  'success-after-call': 'P2',
  'unchecked-write': 'P2',
  'write-in-loop': 'P2',
  'stale-async': 'P2',
  'silent-catch': 'P2',
  'effect-before-write': 'P2',
};

/** Grade stated by a heading label ("## Major", "### Nitpicks", "## P0") — headings only,
 *  never body prose: "high-risk" in a finding's sentence is not a severity. */
export function gradeFromHeading(text) {
  const s = String(text || '');
  const m = s.match(GRADE_RE);
  if (m) return GRADE_MAP[m[1].toLowerCase()];
  const p = s.match(/^\s*(P[0-4])\b/);
  if (p) return p[1] === 'P4' ? 'P3' : p[1];
  return null;
}

export function sourceSeverity(item) {
  if (item.forcedSeverity) return item.forcedSeverity; // issue-section grade (refresh caches it)
  const t = item.title;
  if (item.kind === 'bugpatterns') {
    const kind = t.split(/\s+/)[0];
    return BUG_PATTERN_SEVERITY[kind] || 'unrated';
  }
  if (item.kind === 'github') {
    // Only the item's own numbering (P0.4 …) or an explicit parenthesised grade.
    const p = t.match(/^\s*(P[0-4])[.\s]/);
    if (p) return p[1] === 'P4' ? 'P3' : p[1];
    const paren = t.match(/\((critical|major|high|medium|minor|low|nitpicks?)\b/i);
    if (paren) return GRADE_MAP[paren[1].toLowerCase()];
    return 'unrated';
  }
  // Roadmap priority stated as "Later P0/P1/P2" → backlog.
  if (/\bLater P[012]\b/.test(t)) return 'P3';
  const bracket = t.match(/\[(P[0-3])\]/) || t.match(/\((P[0-3])\)/);
  if (bracket) return bracket[1];
  const grade = t.match(/\((critical|major|high|medium|minor|low|nitpicks?)\b/i);
  if (grade) return GRADE_MAP[grade[1].toLowerCase()];
  return 'unrated';
}

/**
 * Status for docs/FOR_YOU.md sections. Honesty rules (owner criticism, 13 Dec):
 *   - `done` only when a referenced PR is VERIFIED merged (GitHub cache) and the section
 *     does not still ask for the owner — a checked fact, not a wording guess.
 *   - `decided` when the source itself records the decision/default as taken (its own
 *     record, transcribed like a tick) — explicitly NOT verified against code.
 *   - `needs-owner` otherwise (questions, migrations to apply, "please", …).
 */
// FOR_YOU matching uses plain substring lists plus two tiny patterns: a single
// multi-alternative regex here was what the analysis bots kept flagging, and the
// substring form states the same rules more legibly.
const FORYOU_NEEDS_SUBSTRINGS = [
  'needs you', 'needs your', 'needs a decision', 'needs the owner', 'please',
  'your decision', 'what is next', 'answer any', 'say if', 'until you decide',
  'your call', 'waiting', 'cannot be checked', 'nothing is built yet', 'to confirm',
];
const FORYOU_NEEDS_PATTERNS = [
  /\?/,
  /should/i,
  /\b(?:one|two|three|four|\d{1,2})\s+decisions?\b/i,
];
function foryouNeeds(t) {
  return FORYOU_NEEDS_SUBSTRINGS.some(s => t.includes(s))
    || FORYOU_NEEDS_PATTERNS.some(re => re.test(t));
}
const FORYOU_DECIDED_SUBSTRINGS = [
  '(done)', '— done', 'decision taken', 'decisions taken', 'default taken',
  'defaults taken', 'default used', 'defaults used', 'your ok given',
  'nothing left to run', 'you chose it', 'made with a default',
  'chose with a default', '(default:',
];
function foryouDecided(t) {
  return /^done\b/.test(t) || FORYOU_DECIDED_SUBSTRINGS.some(s => t.includes(s));
}

export function inferStatus(item, refs = {}) {
  if (item.check === 'x') return 'done';
  if (item.check === '~') return 'in-progress';
  if (item.kind === 'foryou') {
    const t = item.title.toLowerCase();
    if (foryouNeeds(t)) return 'needs-owner';
    // Complete verification: EVERY referenced number must be present and merged.
    // The old filter(Boolean) silently dropped refs that were never fetched, so a
    // section could close on the one PR in the cache while an earlier one was never
    // checked (Codex P2 — FOR_YOU.md:266 names #1142 and #1143).
    const needed = item.prRefs || [];
    if (needed.length > 0) {
      const states = needed.map(n => refs[String(n)]);
      if (states.every(s => s && s.type === 'pr' && s.state === 'merged')) return 'done';
    }
    if (foryouDecided(t)) return 'decided';
    return 'needs-owner';
  }
  if (item.kind === 'audit-frozen') return 'open';
  return 'open';
}

function evidenceFor(item) {
  const parts = [];
  parts.push(`${item.file}:${item.line}`);
  if (item.sourceId) parts.push(`source ID ${item.sourceId}`);
  if (item.prRefs && item.prRefs.length) parts.push(item.prRefs.map(p => `#${p}`).join(', '));
  if (item.filePath) parts.push(item.filePath);
  if (item.githubClosed && item.githubIssue) parts.push(`GitHub #${item.githubIssue} closed`);
  return parts.join(' · ');
}

/** The first `path.ext:line` (or `:line-line`) reference in the text, or null. */
function firstFileRef(text) {
  // Whole path-like runs first, then the extension at the end of each: no start position is retried.
  for (const [ref, path, line] of text.matchAll(/([\w/.-]+)(:\d+(?:-\d+)?)?/g)) {
    if (line && /.\.(?:ts|tsx|js|mjs|sql|py)$/.test(path)) return ref;
  }
  return null;
}

function parseCheckboxes(file, text, kind, owner) {
  const items = [];
  const lines = text.split('\n');
  let section = '';
  let inHistorical = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = line.match(/^#{1,3}\s+(.*)/);
    if (h) {
      section = h[1].trim();
      // COORDINATION.md historical queue snapshots are frozen history, not open truth.
      inHistorical = /historical queue snapshot/i.test(section);
    }
    if (inHistorical) continue;
    // Standard dash checkbox: - [x] …
    let m = line.match(/^\s*-\s*\[([ x~pP])\]\s*(.*)/);
    let check;
    let rest;
    if (m) {
      check = m[1].toLowerCase();
      rest = m[2];
    } else {
      // Active-lane numbered format (AI-7): "1. **B-6 [~] — …**" — the status marker
      // sits inside the entry, not in a leading bracket. Only entries that carry a
      // marker are tasks; plain numbered prose is skipped.
      const num = line.match(/^\s*\d+\.\s+(.*)/);
      const marker = num && num[1].match(/\[([ x~pP])\]/);
      if (!marker) continue;
      check = marker[1].toLowerCase();
      rest = num[1].replace(/\[[ x~pP]\]/, ' ').replace(/\s+/g, ' ');
    }
    let title = rest.trim();
    // BUG_PATTERNS lines are like: `kind` file:line — name
    let filePath = null;
    const bp = title.match(/`([^`]+)`\s+(\S+:\d+)\s*[—-]\s*(.*)/);
    if (bp) {
      filePath = bp[2];
      title = `${bp[1]} ${bp[2]} — ${bp[3]}`;
    }
    // Strip markdown bold markers for title but keep source ID
    const sourceId = extractSourceId(rest);
    const prRefs = [...rest.matchAll(/#(\d{3,4})\b/g)].map(x => x[1]);
    // Truncate very long titles for table, keep full in detail
    const cleanTitle = title.replace(/\*\*/g, '').replace(/\s+/g, ' ').slice(0, 220);
    items.push({
      file, line: i + 1, kind, owner, section, check,
      title: cleanTitle, raw: rest.slice(0, 600),
      sourceId, prRefs, filePath,
    });
  }
  return items;
}

// Structured status cell → registry check marker. ONLY explicit markers or exact
// controlled words count; everything else is "the audit states no structured status"
// (needs-verification) with the raw cell preserved in evidence — never a wording guess.
export function auditStatusCell(cell) {
  const c = String(cell || '').trim().replace(/`/g, '');
  const m = c.match(/^\[([ x~P])\]/);
  if (m) return { check: { 'x': 'x', ' ': ' ', '~': '~', 'P': 'p' }[m[1]], stated: true };
  if (/^(done|fixed|verified)$/i.test(c)) return { check: 'x', stated: true };
  if (/^(open|unverified|not verified)$/i.test(c)) return { check: ' ', stated: true };
  if (/^(in progress|in-progress)$/i.test(c)) return { check: '~', stated: true };
  if (/^deferred$/i.test(c)) return { check: 'p', stated: true };
  return { check: ' ', stated: false };
}

// Audit snapshots are mostly tables (Item/Status/…, Issue/Verified state/…). A row is
// a finding when its table has a status/state column and its first cell looks like a
// finding (bold title, source ID, #number). Gate/check/command/field tables
// (Gate|Result, Check|Result, Field|Value) fail both tests and stay out.
export function parseAuditTables(file, text, kind, owner) {
  const items = [];
  const lines = text.split('\n');
  let section = '';
  let inTable = false;
  let statusCol = -1;
  let firstColIsFinding = false;
  let titleCol = 0; // column holding the finding text ("#" is a row number, not a title)
  let titleHdr = ''; // that column's header, to tell ordinals from issue identifiers
  let hasTitleHdr = false; // an established Issue/Title/Finding header was recognized
  const isSep = cells => cells.length > 0 && cells.every(c => /^(-+|:?-+:?)$/.test(c));
  const looksLikeFinding = s =>
    /^(\*\*|\[|[A-Z]{1,4}-\d|#\d|PR-\d)/.test(s) &&
    !/^(item|id|field|finding|title|gate|check|step|file|command|probe|artifact|kind|what|thing|source|value)\b/i.test(s);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = line.match(/^#{1,3}\s+(.*)/);
    if (h) { section = h[1].trim(); inTable = false; statusCol = -1; continue; }
    if (!line.startsWith('|')) { inTable = false; statusCol = -1; continue; }
    const cells = line.slice(1).split('|').map(s => s.trim());
    const body = cells[cells.length - 1] === '' ? cells.slice(0, -1) : cells;
    if (!inTable) {
      const next = (lines[i + 1] || '').trim();
      if (!next.startsWith('|')) continue;
      const nextCells = next.slice(1).split('|').map(s => s.trim());
      if (nextCells[nextCells.length - 1] === '') nextCells.pop();
      if (!isSep(nextCells)) continue;
      const hdr = body.map(s => s.replace(/`/g, '').toLowerCase());
      statusCol = hdr.findIndex(s => /^(status|state|tracked|current state|open\/closed)$/.test(s) || /state|status|tracked/.test(s));
      firstColIsFinding = /^(id|issue|item|finding|title|#)/.test(hdr[0] || '');
      const tc = hdr.findIndex(s => /^(finding|issue|item|title|bug|problem|summary)/.test(s));
      titleCol = tc >= 0 ? tc : 0;
      hasTitleHdr = tc >= 0;
      titleHdr = hdr[titleCol] || '';
      inTable = true;
      continue;
    }
    if (isSep(body)) continue;
    const c0 = (body[titleCol] != null && body[titleCol] !== '') ? body[titleCol] : body[0];
    if (statusCol === -1) {
      // No status column: only trust tables whose first column is an ID/Issue/Item/
      // Finding header (Finding ID(s)|Severity|…, Item|Verified finding|…) — gate,
      // check and Field|Value tables fail that and stay out. Rows count as unstated.
      if (!firstColIsFinding) continue;
      if (!c0 || !c0.trim()) continue;
    } else {
      if (statusCol >= body.length) continue;
      // Established issue/title headers take plain-language findings (an "Issue Title"
      // cell need not look like an ID); only unstructured tables still require the
      // ID-shaped row gate, and every table requires a non-empty title cell.
      if (!hasTitleHdr && !looksLikeFinding(c0)) continue;
      if (!c0 || !c0.trim()) continue;
    }
    const st = statusCol === -1 || statusCol >= body.length
      ? { check: ' ', stated: false }
      : auditStatusCell(body[statusCol]);
    // When the identity column (col 0) carries a GitHub issue number, keep it as the
    // row's source ID so the record stays addressable even with a plain-language title.
    let issueId = null;
    if (titleCol > 0 && hasTitleHdr) {
      const idCell = (body[0] || '').replace(/\*\*/g, '').replace(/^#/, '').trim();
      if (/^\d{2,5}$/.test(idCell)) issueId = `#${idCell}`;
    }
    let title = c0.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 220);
    // A pure row-number cell ("1", "2") is not a title: take the next cell's text —
    // but only when the column header is itself an ordinal. Issue identifiers like
    // "#143" are identities (an "Issue" column) and must be kept: swapping them for
    // the severity cell gave four different issues the same "…:P1" override key.
    const isOrdinalHdr = /^(#|no\.?|n|num(ber)?|index|row|seq|checkpoint)?$/.test(titleHdr);
    if ((!title || /^[\d.\s]+$/.test(title)) && isOrdinalHdr) {
      const altSrc = body[titleCol === 0 ? 1 : titleCol] || body[1] || '';
      const alt = altSrc.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 220);
      if (alt && !/^[\d.\s]+$/.test(alt)) title = alt;
    }
    if (!title) continue;
    const all = body.join(' ');
    const filePath = firstFileRef(all);
    items.push({
      file, line: i + 1, kind, owner, section,
      check: st.check,
      unstatedStatus: !st.stated,
      title,
      raw: all.replace(/\s+/g, ' ').slice(0, 600),
      sourceId: extractSourceId(c0) || issueId,
      prRefs: [...all.matchAll(/#(\d{3,4})\b/g)].map(x => x[1]),
      filePath,
    });
  }
  return items;
}

function parseFindings(text) {
  const items = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^## (PR-\d+):\s*(.*)/);
    if (!m) continue;
    const id = m[1];
    const title = m[2].trim();
    // Severity: only the grade the title itself states — (High) → P1 etc. via sourceSeverity.
    // Exact code location in the next 15 lines — a path WITHOUT a line number is not a
    // location and must not be stored (bare module paths made PR-044 merge into PR-037).
    let filePath = '';
    for (let j = i + 1; j < Math.min(i + 16, lines.length); j++) {
      // Never read past the next finding: short entries would otherwise inherit
      // the following entry's location and get merged with it (PR-010 ← PR-013).
      if (/^## /.test(lines[j])) break;
      const fm = lines[j].match(/`([^`]+\.(?:ts|tsx|sql):\d+(?:-\d+)?(?:,\d+(?:-\d+)*)?)`/);
      if (fm) { filePath = fm[1]; break; }
    }
    // FINDINGS.md has no checkboxes: a heading that ends "— fixed in #1234" is its tick.
    // "— counting fixed in #1234" is a partial fix and stays open.
    const fixedIn = title.match(/ — fixed in #(\d{3,4})\b/);
    items.push({
      file: 'FINDINGS.md', line: i + 1, kind: 'findings', owner: 'AI #4',
      section: 'Production-code review', check: fixedIn ? 'x' : ' ',
      title: `${id}: ${title}`, raw: title, sourceId: id, prRefs: fixedIn ? [fixedIn[1]] : [], filePath,
    });
  }
  return items;
}

function parseForYou(text) {
  const items = [];
  const lines = text.split('\n');
  let section = null; // current ## heading (null = inside the archive or before any heading)
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^## (.*)/);
    if (h) {
      const title = h[1].trim();
      if (/^Done and decided/.test(title)) { section = null; continue; }
      if (/^A\. Settings only|^B\. Decisions/.test(title)) {
        // Container: no row for the heading itself, but its numbered owner
        // actions below are rows (Codex P2 — they were skipped entirely).
        section = title;
        continue;
      }
      section = title;
      items.push({
        file: 'docs/FOR_YOU.md', line: i + 1, kind: 'foryou', owner: 'Owner',
        section: 'Owner decisions', check: ' ',
        title, raw: title, sourceId: null, prRefs: [...title.matchAll(/#(\d{3,4})\b/g)].map(x => x[1]),
        filePath: null,
      });
      continue;
    }
    if (!section) continue;
    const n = lines[i].match(/^(\d+)\.\s+(.*)/);
    if (!n) continue;
    const body = n[2].trim();
    items.push({
      file: 'docs/FOR_YOU.md', line: i + 1, kind: 'foryou', owner: 'Owner',
      section, check: ' ', numbered: true,
      title: body.replace(/\*\*/g, '').replace(/\s+/g, ' ').slice(0, 220),
      raw: body.slice(0, 600), sourceId: null,
      prRefs: [...body.matchAll(/#(\d{3,4})\b/g)].map(x => x[1]),
      filePath: null,
    });
  }
  return items;
}

function parseGithub() {
  if (!fs.existsSync(GITHUB_PATH)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(GITHUB_PATH, 'utf8'));
    const items = [];
    for (const issue of data.issues || []) {
      // Lifecycle evidence: a closed issue is history, not outstanding work — the
      // refresh fetches state on every run, including for issues that left the open
      // list (Codex P2: the issues:closed trigger must be able to clear the row).
      const closed = String(issue.state || '').toLowerCase() === 'closed';
      for (const cb of issue.checkboxes || []) {
        // Grade the source states: the issue section the box sits under (## Major), cached
        // by --refresh-gh. Body prose is never scanned for grade words — unrated if none.
        items.push({
          file: `GitHub #${issue.number}`, line: 0, kind: 'github',
          owner: issue.owner || 'unassigned', section: issue.title,
          check: cb.checked ? 'x' : cb.partial ? '~' : ' ',
          title: cb.text.slice(0, 220), raw: cb.text.slice(0, 600),
          sourceId: cb.id || null, prRefs: [...cb.text.matchAll(/#(\d{3,4})\b/g)].map(x => x[1]),
          filePath: null, githubIssue: issue.number, ...(closed ? { githubClosed: true } : {}),
          forcedSeverity: cb.grade || undefined,
        });
      }
      // Issues with no checkboxes still get one row so they are not lost
      if (!issue.checkboxes || issue.checkboxes.length === 0) {
        items.push({
          file: `GitHub #${issue.number}`, line: 0, kind: 'github',
          owner: issue.owner || 'unassigned', section: issue.title,
          check: ' ', title: issue.title, raw: issue.title,
          sourceId: null, prRefs: [], filePath: null, githubIssue: issue.number,
          ...(closed ? { githubClosed: true } : {}),
        });
      }
    }
    return items;
  } catch { return []; }
}

export function scanSources(root = ROOT) {
  const all = [];
  for (const s of SOURCES) {
    const text = read(s.file);
    if (!text) continue;
    if (s.kind === 'findings') all.push(...parseFindings(text));
    else if (s.kind === 'foryou') all.push(...parseForYou(text));
    else all.push(...parseCheckboxes(s.file, text, s.kind, s.owner));
  }
  for (const s of AI_SOURCES) {
    const text = read(s.file);
    if (!text) continue;
    all.push(...parseCheckboxes(s.file, text, s.kind, s.owner));
  }
  for (const s of AUDIT_FROZEN) {
    const text = read(s.file);
    if (!text) continue;
    // Frozen snapshots: checkbox rows AND table rows (Item|Status, Issue|Verified
    // state, …) — every audit finding becomes a visible history row, never live truth.
    const items = [
      ...parseCheckboxes(s.file, text, s.kind, s.owner),
      ...parseAuditTables(s.file, text, s.kind, s.owner),
    ];
    for (const it of items) it.frozen = true;
    all.push(...items);
  }
  all.push(...parseGithub());
  return all;
}

export function findDuplicates(items, mergeIds = null) {
  // mergeIds: the same explicit mapping buildRegistry uses — when passed, cross-file
  // same-ID groups are shown only for files named in the mapping (display must match
  // the merge, or the "merged automatically" section would lie).
  const groups = [];
  const used = new Set();
  // Exact file:line duplicates only (BUG_PATTERNS double-counts the same site).
  // A bare file path is NOT a location: two different findings in one module must
  // never merge (owner P1, 13 Dec — PR-044 was folded into PR-037 this way).
  const bySite = new Map();
  for (const it of items) {
    if (it.kind === 'audit-frozen') continue; // history never merges with live truth
    if (it.filePath && /:\d+/.test(it.filePath)) {
      const key = it.filePath;
      if (!bySite.has(key)) bySite.set(key, []);
      bySite.get(key).push(it);
    }
  }
  for (const [site, list] of bySite) {
    if (list.length > 1) {
      groups.push({ reason: `same code site ${site}`, items: list });
      for (const it of list) used.add(it);
    }
  }
  // Same explicit source ID (G-17, PR-034 …) across files — display only;
  // the automatic merge for these lives in buildRegistry() so evidence/conflicts
  // are computed there. No title-similarity merging: wording guesses are banned.
  const bySourceId = new Map();
  for (const it of items) {
    if (used.has(it) || it.kind === 'audit-frozen' || !it.sourceId) continue;
    if (!/^[A-Z]{1,4}\d?-[A-Z]?\d/.test(it.sourceId)) continue;
    if (!bySourceId.has(it.sourceId)) bySourceId.set(it.sourceId, []);
    bySourceId.get(it.sourceId).push(it);
  }
  for (const [id, list] of bySourceId) {
    let members = list;
    if (mergeIds && new Set(list.map(i => i.file)).size > 1) {
      const allowed = mergeIds[id];
      if (!allowed) continue;
      const allowSet = new Set(allowed);
      members = list.filter(i => allowSet.has(i.file));
    }
    if (members.length > 1) {
      groups.push({ reason: `same source ID ${id}`, items: members });
      for (const it of members) used.add(it);
    }
  }
  return groups;
}

// Code verification ("checked against the code"): every row that cites a code location
// gets a recorded fingerprint of that line in docs/open-registry-code-checks.json.
// Later runs compare the live file to the fingerprint: when the cited code changed,
// the row flips to needs-verification with the drift in its evidence — an open item
// may already be fixed, and a done item's claim may no longer hold. Nothing is
// auto-closed or auto-reopened; the flag asks a human to re-check, and
// `--recheck-code` re-records fingerprints after that re-check.
export function verifyItem(item, codeChecks = null, key = null, recheckCode = false) {
  // Returns {status, note, checkEntry?, codeDrift?}
  let checkEntry;
  let codeDrift;
  if (item.filePath) {
    const fp = item.filePath.split(':')[0];
    const exists = fs.existsSync(path.join(ROOT, fp));
    if (!exists) {
      const note = `code file ${fp} not found — moved or deleted, verify by hand`;
      const prior = key && codeChecks ? codeChecks[key] : undefined;
      // A ticked row keeps its status, like line drift below: the note says what could not be checked.
      if (item.check === 'x') return { status: 'done', note: 'ticked in source', codeDrift: note, ...(prior ? { checkEntry: prior } : {}) };
      return { status: 'needs-verification', note, codeDrift: note, ...(prior ? { checkEntry: prior } : {}) };
    }
    // Start line of a range (file:12-40) or a plain file:line citation.
    const lineMatch = item.filePath.match(/:(\d+)\s*$/) || item.filePath.match(/:(\d+)/);
    const lineNum = lineMatch ? Number(lineMatch[1]) : 0;
    if (lineNum > 0) {
      let snippet = null;
      try {
        const content = fs.readFileSync(path.join(ROOT, fp), 'utf8').split('\n');
        if (lineNum > content.length) {
          const note = `${fp}:${lineNum} beyond EOF (${content.length} lines) — file shrank, verify`;
          const prior = key && codeChecks ? codeChecks[key] : undefined;
          return { status: 'needs-verification', note, codeDrift: note, ...(prior ? { checkEntry: prior } : {}) };
        }
        snippet = (content[lineNum - 1] ?? '').trim();
      } catch { /* unreadable — no fingerprint possible */ }
      if (key && snippet !== null) {
        const stored = codeChecks ? codeChecks[key] : null;
        if (recheckCode || !stored) {
          checkEntry = { file: fp, line: lineNum, snippet, at: new Date().toISOString() };
        } else if (stored.file !== fp || stored.snippet !== snippet) {
          codeDrift = `code check FAILED: ${fp}:${lineNum} changed since ${String(stored.at).slice(0, 10)} — the cited code moved; re-verify (it may already be fixed)`;
          checkEntry = stored; // keep the old fingerprint so the flag persists
        } else {
          checkEntry = stored; // matches — carry forward unchanged
        }
      }
    }
  }
  const result = {};
  if (item.check === 'x') Object.assign(result, { status: 'done', note: 'ticked in source' });
  else if (item.check === '~') Object.assign(result, { status: 'in-progress', note: 'partially done in source' });
  else if (item.check === 'p') Object.assign(result, { status: 'parked', note: 'parked [P] in source — deferred, kept in the backlog' });
  else if (item.unstatedStatus) Object.assign(result, { status: 'needs-verification', note: 'audit snapshot states no structured status — verify against the live source or code' });
  else if (item.githubClosed) Object.assign(result, { status: 'done', note: 'GitHub issue closed' });
  else Object.assign(result, { status: 'open', note: 'still open in source' });
  if (codeDrift) result.codeDrift = codeDrift;
  if (checkEntry) result.checkEntry = checkEntry;
  return result;
}

function loadOverrides() {
  if (!fs.existsSync(OVERRIDES_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(OVERRIDES_PATH, 'utf8')); } catch { return {}; }
}

// Which source wins when the same source ID (G-17, A-290, FLO-12 …) appears in
// several files. Active AI queues carry the real owner, TRACKER carries the
// feature truth, COORDINATION.md queues are superseded history.
function sourcePriority(it) {
  // CURRENT_WORK.md §1: the six working lanes AI #2–#7 (plus the lead's TRACKER) are
  // active; AI #8+ are retired historical lanes. When the same ID sits in both, the
  // active lane owns it (SEC-10 must not be canonical in AI-20.md over AI-4.md).
  if (it.kind === 'ai-queue') {
    const n = Number((it.file.match(/AI-(\d+)\.md$/) || [])[1]);
    return Number.isFinite(n) && n >= 2 && n <= 7 ? 0 : 1;
  }
  if (it.kind === 'tracker') return 2;
  if (it.kind === 'todo2') return 3;
  if (it.kind === 'findings') return 4;
  if (it.kind === 'foryou') return 5;
  if (it.kind === 'coordination') return 7;
  if (it.kind === 'bugpatterns') return 8;
  if (it.kind === 'github') return 10;
  return 9;
}

const SEV_RANK = { P0: 0, P1: 1, P2: 2, P3: 3, unrated: 4 };

// Byte-wise string compare: localeCompare orders differently per host locale, which would
// make --check fail on CI for an unchanged OPEN.md.
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function loadGithubRefs() {
  if (!fs.existsSync(GITHUB_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(GITHUB_PATH, 'utf8')).refs || {}; } catch { return {}; }
}

export function buildRegistry({ recheckCode = false } = {}) {
  const raw = scanSources();
  const overrides = loadOverrides();
  const ov = overrides.overrides || {};
  // Explicit reconciliation mapping (Codex P2): an ID alone is not an identity across
  // files — independently numbered queues reuse IDs for unrelated tasks (AI-12's N-12
  // is a bill-approval task, not TRACKER's report drill-down). mergeIds names the files
  // that genuinely share each ID; anything unmapped merges only within one file.
  const mergeIds = overrides.mergeIds || {};
  const refs = loadGithubRefs(); // PR/issue states for FOR_YOU verification (checked, not guessed)
  let codeChecks = {};
  try { codeChecks = JSON.parse(fs.readFileSync(CODE_CHECKS_PATH, 'utf8')); } catch { /* no fingerprints yet */ }
  const nextChecks = {};
  let verdicts = {};
  try { verdicts = JSON.parse(fs.readFileSync(VERDICTS_PATH, 'utf8')); } catch { /* nothing read against the code yet */ }
  const dupGroups = findDuplicates(raw, mergeIds);

  // Pass 1: same code site (BUG_PATTERNS double-counts) → first is canonical.
  const dupOf = new Map(); // item -> canonical item
  for (const g of dupGroups) {
    if (!g.reason.startsWith('same code site')) continue;
    const [canonical, ...rest] = g.items;
    for (const r of rest) dupOf.set(r, canonical);
  }

  // Pass 2: same source ID across files (G-17 open in TRACKER AND in AI-7's
  // queue AND in COORDINATION.md is one item, not three). GitHub rows participate
  // too: a ticked #1081 checkbox for PR-034 must reconcile with its FINDINGS.md
  // row (conflict → needs-verification, named evidence) instead of silently
  // leaving the local row open. Skip frozen audit snapshots; issue-local IDs
  // without a dash (F1, W11, P0.1) never cluster.
  const clusters = new Map(); // sourceId -> items[]
  for (const it of raw) {
    if (it.kind === 'audit-frozen') continue;
    if (!it.sourceId || !/^[A-Z]{1,4}\d?-[A-Z]?\d/.test(it.sourceId)) continue;
    if (!clusters.has(it.sourceId)) clusters.set(it.sourceId, []);
    clusters.get(it.sourceId).push(it);
  }
  const idDupOf = new Map(); // item -> canonical item (cross-file merge)
  const idClusters = new Map(); // canonical item -> full cluster
  const idConflict = new Map(); // canonical item -> conflict note

  for (const [id, list] of clusters) {
    if (list.length < 2) continue;
    // Cross-file members only when mergeIds names the files that share this ID;
    // one-file clusters are the file's own numbering and always stand.
    let members = list;
    if (new Set(list.map(i => i.file)).size > 1) {
      const allowed = mergeIds[id];
      if (!allowed) continue;
      const allowSet = new Set(allowed);
      members = list.filter(i => allowSet.has(i.file));
      if (members.length < 2) continue;
    }
    const sorted = [...members].sort((a, b) =>
      (sourcePriority(a) - sourcePriority(b)) || cmpStr(a.file, b.file) || a.line - b.line);
    const canonical = sorted[0];
    for (const other of sorted.slice(1)) idDupOf.set(other, canonical);
    idClusters.set(canonical, sorted);
    // docs/COORDINATION.md's queues are superseded by the per-AI files (the file says so
    // itself), so a stale "open" there must not fight a done in an active source. Conflicts
    // count only active sources; if a cluster has none (COORDINATION-only), all count.
    const active = sorted.filter(i => i.kind !== 'coordination' && i.kind !== 'audit-frozen');
    const considered = active.length ? active : sorted;
    const statuses = new Set(considered.map(i =>
      (i.check === 'x' || (i.githubClosed && i.check !== '~' && i.check !== 'p')) ? 'done'
        : i.check === '~' ? 'in-progress' : 'open'));
    if (statuses.has('done') && statuses.size > 1) {
      idConflict.set(canonical,
        `CONFLICT: ${considered.map(i => `${i.file} says ${i.check === 'x' ? 'done' : i.check === '~' ? 'partial' : 'open'}`).join('; ')} — verify by hand before closing`);
    }
  }

  const sevRankOf = s => SEV_RANK[s] ?? 4;

  // Assign OPEN IDs sorted by severity, then source, then line
  const enriched = raw.map(it => {
    // Independently addressable key (Codex P2): a truncated title let four unrelated
    // BUG_PATTERNS findings (OPEN-047..050) share one correction key, so a `done`
    // override for one silently closed the others. Labelled rows keep file:sourceId;
    // unlabelled rows key on their exact location; only GitHub checkbox rows (line 0)
    // fall back to the title prefix.
    // Identity key, never a line number: when a source gains a line above a finding,
    // a line-keyed override silently re-targets the wrong row (Codex P2 — TimeTimer
    // stop/start). Labelled rows key on file:sourceId; unlabelled on file:full title.
    const key = `${it.file}:${it.sourceId || it.title}`;
    const o = ov[key] || ov[it.sourceId] || {};
    let severity = o.severity || sourceSeverity(it);
    let owner = o.owner || it.owner;
    const v = verifyItem(it, codeChecks, key, recheckCode);
    if (v.checkEntry) nextChecks[key] = v.checkEntry;
    const vd = verdicts[key];
    if (vd && vd.verdict) {
      // If the cited code has drifted since the verdict was recorded, invalidate the
      // verdict rather than presenting stale evidence as current. An open row whose cited
      // code changed is marked 'unclear' (not still-open, not fixed) until a human re-reads
      // — the old verdict may be wrong now that the code is different.
      if (v.codeDrift) {
        it.codeVerdict = 'unclear';
        // keep the last assessed severity so a stale row never loses how bad it was; the note and
        // evidence say it must be re-read before anyone relies on it
        it.assessedSeverity = vd.assessed || null;
        it.verdictEvidence = `${vd.evidence} — VERDICT STALE: ${v.codeDrift}`;
        it.verdictCheckedAt = vd.checkedAt || '';
        it.verdictNote = 'verdict invalidated by code drift — re-read required';
      } else {
        it.codeVerdict = vd.verdict;
        it.assessedSeverity = vd.assessed || null;
        it.verdictEvidence = vd.evidence || '';
        it.verdictCheckedAt = vd.checkedAt || '';
        it.verdictNote = vd.note || '';
      }
    }
    let status = o.status || (it.kind === 'foryou' ? inferStatus(it, refs) : v.status);
    let evidence = o.evidence || evidenceFor(it);
    if (it.kind === 'foryou' && status === 'done') {
      // A merged PR does not close a section that still lists numbered owner
      // actions — count them first (structural check, not a wording guess).
      const outstanding = raw.filter(r =>
        r.kind === 'foryou' && r.numbered && r.section === it.title
        && inferStatus(r, refs) === 'needs-owner').length;
      if (outstanding > 0) {
        status = 'needs-verification';
        evidence = `${evidence} · ${outstanding} numbered action(s) still outstanding in this section`;
      } else {
        evidence = `${evidence} · PRs verified merged (GitHub cache)`;
      }
    }
    // Code fingerprint drift: the cited code changed since it was recorded. Open or
    // in-progress rows become needs-verification (it may already be fixed); done and
    // owner/parked rows keep their status but carry the failed check in evidence.
    if (v.codeDrift) {
      evidence = `${evidence} · ${v.codeDrift}`;
      if (!o.status && (status === 'open' || status === 'in-progress')) status = 'needs-verification';
    }
    // Frozen audit rows that state no structured status keep the audit's own wording
    // in evidence — the reader sees exactly what the snapshot recorded.
    if (it.kind === 'audit-frozen' && it.unstatedStatus) {
      evidence = `${evidence} · audit recorded no structured status — verbatim: “${String(it.raw || '').slice(0, 180)}”`;
    }
    let duplicateOf = null;

    const siteCanonical = dupOf.get(it);
    const idCanonical = idDupOf.get(it);
    const canonical = siteCanonical || idCanonical;
    if (canonical && !o.status) {
      status = 'duplicate';
      duplicateOf = `${canonical.file}:${canonical.line}`;
      evidence = `${evidence} · duplicate of ${duplicateOf} (${canonical.title.slice(0, 80)})`;
    } else if (idClusters.has(it) && !o.status && !siteCanonical) {
      // this item IS the canonical row of a cross-file cluster: merge evidence,
      // take the most severe rating, surface done/open conflicts.
      const clusterItems = idClusters.get(it);
      const also = clusterItems.filter(i => i !== it)
        .map(i => `${i.file}:${i.line}`).join(', ');
      if (also) evidence = `${evidence} · also ${also}`;
      // An explicit severity override wins over every cluster member's source
      // grade — the correction mechanism must be able to lower a severity.
      if (!o.severity) {
        for (const i of clusterItems) {
          const s = sourceSeverity(i);
          if (sevRankOf(s) < sevRankOf(severity)) severity = s;
        }
      }
      const conflict = idConflict.get(it);
      if (conflict && status !== 'in-progress') {
        status = 'needs-verification';
        evidence = `${evidence} · ${conflict}`;
      }
    }
    // Manual merge via overrides: {"status": "duplicate", "duplicateOf": "<file>:<line>"}.
    // The target is mandatory in spirit — default to a visible marker so the row never
    // renders an empty "Duplicate of" cell and the duplicate invariant holds.
    if (o.status === 'duplicate' && !duplicateOf) {
      duplicateOf = o.duplicateOf || 'manual merge — set "duplicateOf": "<file>:<line>" in overrides';
      if (!evidence.includes('duplicate of')) evidence = `${evidence} · duplicate of ${duplicateOf}`;
    }
    // Retired lanes (AI #8+, CURRENT_WORK §1) are historical records, not dispatch
    // targets: rows stay visible but the owner is unassigned pending reconciliation
    // (owner P1 — no guessing from topic defaults), and an explicit in-source
    // transfer ("moved to AI #3 as A-225") maps the row onto its target.
    if (it.kind === 'ai-queue' && !o.owner) {
      const lane = Number((it.file.match(/AI-(\d+)\.md$/) || [])[1]);
      const active = Number.isFinite(lane) && lane >= 2 && lane <= 7;
      if (!active && !duplicateOf) {
        owner = 'unassigned';
        const moved = String(it.raw || '').match(/moved to[^*\n~]{0,60}?as\s+([A-Z]{1,4}-\d+[A-Za-z]?)/i);
        if (moved) {
          const target = raw.find(r => r !== it && r.sourceId === moved[1]);
          if (target) {
            status = 'duplicate';
            duplicateOf = `${target.file}:${target.line}`;
            evidence = `${evidence} · source records the transfer to ${moved[1]} (${target.file}:${target.line})`;
          } else {
            evidence = `${evidence} · source records a transfer to ${moved[1]} — target row not found, reconcile`;
          }
        } else {
          evidence = `${evidence} · retired lane AI #${lane} (historical) — reassign or close`;
        }
      }
    }
    return { ...it, key, severity, owner, status, evidence, verifyNote: v.note, override: o, duplicateOf };
  });

  enriched.sort((a, b) => ((SEV_RANK[a.severity] ?? 4) - (SEV_RANK[b.severity] ?? 4)) || cmpStr(a.file, b.file) || a.line - b.line);

  // Stable IDs: reuse the persisted assignment (docs/open-registry-ids.json); only new
  // rows get fresh numbers, appended after the current max. Saved IDs of rows that no
  // longer exist stay reserved, so a returning row keeps the ID it had.
  let savedIds = {};
  try { savedIds = JSON.parse(fs.readFileSync(IDS_PATH, 'utf8')); } catch { /* first run */ }
  let maxSaved = 0;
  for (const id of Object.values(savedIds)) {
    const n = Number(String(id).split('-')[1]);
    if (Number.isFinite(n) && n > maxSaved) maxSaved = n;
  }
  const reserved = new Set(Object.values(savedIds).map(String));
  const usedLegacy = new Set(); // legacy keys superseded by their new-format twin
  const claimed = new Set();
  const occurrence = new Map();
  let nextNum = maxSaved + 1;
  const freshIds = {};
  for (const it of enriched) {
    // Identity = kind:file:sourceId (labelled) or file:full-title (unlabelled).
    // A line number is not an identity: editing a file above a row must not change
    // its OPEN ID (owner, 13 Dec — "IDs aren't stable").
    const base = it.sourceId
      ? `${it.kind}:${it.githubIssue ?? it.file}:${it.sourceId}`
      : `${it.file}:${it.title}`;
    const n = (occurrence.get(base) || 0) + 1;
    occurrence.set(base, n);
    const k = n === 1 ? base : `${base}#${n}`;
    let id = savedIds[k];
    let legacyKey = null;
    if (!id && !it.sourceId) {
      // Saved keys from earlier versions embedded the line number
      // (file:line:title-prefix). Adopt the row's own legacy key when its line is
      // unchanged; after an edit, match on file + title-prefix, disambiguating
      // same-prefix rows by nearest line so a shift cannot steal another row's ID.
      const t40 = it.title.slice(0, 40);
      const exact = `${it.file}:${it.line}:${t40}`;
      if (savedIds[exact]) {
        id = savedIds[exact]; legacyKey = exact;
      } else {
        const rest0 = it.file + ':';
        const cands = Object.keys(savedIds).filter(sk => {
          if (!sk.startsWith(rest0)) return false;
          if (claimed.has(savedIds[sk])) return false;
          const mm = sk.slice(rest0.length).match(/^(\d+):(.*)$/);
          return mm && mm[2] === t40;
        });
        if (cands.length === 1) { id = savedIds[cands[0]]; legacyKey = cands[0]; }
        else if (cands.length > 1) {
          const ranked = cands
            .map(sk => ({ sk, line: Number(sk.slice(rest0.length).split(':')[0]) }))
            .filter(x => Number.isFinite(x.line))
            .sort((a, b) => Math.abs(a.line - it.line) - Math.abs(b.line - it.line));
          if (ranked.length === 1) {
            id = savedIds[ranked[0].sk]; legacyKey = ranked[0].sk;
          } else if (ranked.length > 1 &&
              Math.abs(ranked[0].line - it.line) < Math.abs(ranked[1].line - it.line)) {
            id = savedIds[ranked[0].sk]; legacyKey = ranked[0].sk;
          }
        }
      }
    }
    if (!id || claimed.has(id)) {
      do { id = `OPEN-${String(nextNum).padStart(3, '0')}`; nextNum += 1; } while (claimed.has(id) || reserved.has(id));
    }
    claimed.add(id);
    freshIds[k] = id;
    if (legacyKey) usedLegacy.add(legacyKey);
    it.openId = id;
  }
  const idAssignments = Object.fromEntries([
    ...Object.entries(savedIds).filter(([sk]) => !usedLegacy.has(sk)),
    ...Object.entries(freshIds),
  ]);

  // dupGroups hold raw scan rows (no openId) — attach the enriched row IDs so the
  // render never prints "undefined" (owner audit, 13 Dec: OPEN.md:1171).
  const identityOf = it => it.sourceId ? `${it.file}:${it.sourceId}` : `${it.file}:${it.title}`;
  const idByIdentity = new Map(enriched.map(it => [identityOf(it), it.openId]));
  for (const g of dupGroups) {
    for (const rawIt of g.items) {
      rawIt.openId = idByIdentity.get(identityOf(rawIt)) || "(unassigned)";
    }
  }

  // Same-ID rows that stayed separate: two or more live, non-duplicate rows share a
  // source ID across different files (their identity is not in mergeIds, or one file
  // was deliberately excluded). They are listed in the Counts section so a "duplicate
  // not yet reconciled" is visible instead of silently looking like separate work.
  const unmergedSameId = {};
  const bySidRows = new Map();
  for (const it of enriched) {
    if (it.kind === 'audit-frozen' || it.status === 'duplicate') continue;
    if (!it.sourceId || !/^[A-Z]{1,4}\d?-[A-Z]?\d/.test(it.sourceId)) continue;
    if (!bySidRows.has(it.sourceId)) bySidRows.set(it.sourceId, []);
    bySidRows.get(it.sourceId).push(it);
  }
  for (const [sid, rows] of bySidRows) {
    if (rows.length > 1 && new Set(rows.map(r => r.file)).size > 1) unmergedSameId[sid] = rows.length;
  }
  return { items: enriched, dupGroups, rawCount: raw.length, overrides, idAssignments, codeChecks: nextChecks, unmergedSameId };
}

// Escape backslashes FIRST, then pipes: escaping only `|` leaves input backslashes
// unescaped (CodeQL flags exactly that), and a cell ending in `\` would swallow the
// separator on the next parse.
function esc(s) { return String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' '); }

export function renderOpenMd(registry, generatedAt = new Date().toISOString().slice(0, 10)) {
  const { items, dupGroups, unmergedSameId = {} } = registry;
  // Frozen audit history is never live truth: it gets its own section and never
  // counts toward the open/done/decided headline numbers (owner, 13 Dec).
  const isLive = i => i.kind !== 'audit-frozen';
  const open = items.filter(i => isLive(i) && !['done', 'duplicate', 'decided'].includes(i.status));
  const done = items.filter(i => isLive(i) && i.status === 'done');
  const dups = items.filter(i => isLive(i) && i.status === 'duplicate');
  const decided = items.filter(i => isLive(i) && i.status === 'decided');
  const frozen = items.filter(i => i.kind === 'audit-frozen');
  // Source-stated severity only: P0–P2 first, then unrated (needs the check pass), then P3 backlog.
  const rated = open.filter(i => i.severity === 'P0' || i.severity === 'P1' || i.severity === 'P2');
  const unrated = open.filter(i => i.severity === 'unrated');
  const backlog = open.filter(i => i.severity === 'P3');
  const bySev = { P0: 0, P1: 0, P2: 0, P3: 0, unrated: 0 };
  const byOwner = {};
  const byStatus = {};
  const bySource = {};
  for (const it of open) {
    bySev[it.severity] = (bySev[it.severity] || 0) + 1;
    byOwner[it.owner] = (byOwner[it.owner] || 0) + 1;
    byStatus[it.status] = (byStatus[it.status] || 0) + 1;
    bySource[it.file] = (bySource[it.file] || 0) + 1;
  }
  // What the CODE says, not what the source file says: verdict = read against the
  // cited code at verdictAt (still-open / fixed / unclear), assessed = how bad it
  // looks from the code itself. "unchecked" = cites code but nobody has read it yet.
  const codeCell = it => {
    if (it.codeVerdict === 'still-open') return `**still open** (assessed ${it.assessedSeverity || '?'})`;
    if (it.codeVerdict === 'fixed') return `**fixed in code** — close candidate`;
    if (it.codeVerdict === 'unclear') return `unclear — needs a human`;
    return it.filePath ? 'unchecked' : 'no code cited';
  };
  const row = it => {
    const src = it.sourceId ? `${it.file} (${it.sourceId})` : it.file;
    return `| ${it.openId} | ${it.severity} | ${esc(it.owner)} | ${it.status} | ${esc(it.title)} | ${esc(src)} | ${codeCell(it)} | ${esc(it.evidence)} |`;
  };
  const table = list => {
    const out = [`| ID | Sev | Owner | Status | Title | Source | Code check | Evidence |`, `|---|---|---|---|---|---|---|---|`];
    for (const it of list) out.push(row(it));
    return out;
  };
  const L = [];
  L.push(`# OPEN — the one list (generated, do not edit by hand)`);
  L.push(``);
  L.push(`> **Generated by \`node scripts/open-registry.mjs\`. Never edit this file by hand.**`);
  L.push(`> **Add a finding only to its source file** (TRACKER / TODO_2 / BUG_PATTERNS / FINDINGS / AI queue / FOR_YOU / GitHub issue).`);
  L.push(`> CI does **not** block a branch for staleness: it warns, and the \`OPEN.md refresh\` workflow opens the update PR on`);
  L.push(`> \`main\` after each merge (nobody regenerates this file in a branch — that is what would cause merge conflicts).`);
  L.push(`> Red CI only if this file is missing or structurally broken (\`node scripts/open-registry.mjs --lint\`) — fix by running the script once.`);
  L.push(`> Severity/owner/status corrections and duplicate merges: \`docs/open-registry-overrides.json\`, then re-run the script.`);
  L.push(`> Every other file keeps its detail but only points here.`);
  L.push(``);
  L.push(`Generated: ${generatedAt} · Rows scanned: ${registry.rawCount} · Open: ${open.length} (source-stated P0–P2: ${rated.length}, unrated: ${unrated.length}, backlog P3: ${backlog.length}) · Decided: ${decided.length} · Done: ${done.length} · Duplicates merged: ${dups.length}`);
  L.push(``);
  L.push(`## How to read this`);
  L.push(``);
  L.push(`- **ID** \`OPEN-001\` is the canonical ID and is **stable**: persisted in`);
  L.push(`  \`docs/open-registry-ids.json\`, so adding or re-grading one finding never renumbers the others.`);
  L.push(`  The source ID (e.g. \`G-27\`, \`PR-034\`) is kept in the Source column.`);
  L.push(`- **Severity is what a source states — never guessed from prose.** Recognised: a grade in the item's own title`);
  L.push(`  (\`(High)\`, \`[P1]\`, \`P0.4\`), the grade of the GitHub issue section it sits under (\`## Major\`), the BUG_PATTERNS kind`);
  L.push(`  table (server/SQL trust-boundary kinds = P1, client kinds = P2), and roadmap \`Later P0\` (= P3 backlog).`);
  L.push(`  Grade words map: Critical→P0, Major/High→P1, Medium/Minor→P2, Low/Nitpick→P3 (conservative; promote via overrides).`);
  L.push(`  \`unrated\` = the source grades nothing: assign severity in the check pass via \`docs/open-registry-overrides.json\`.`);
  L.push(`- **P0** = wrong money / security / data loss, fix first. **P1** = major bug or blocked journey. **P2** = minor. **P3** = backlog.`);
  L.push(`- **Owner** is which AI (or the Owner) works it next. See \`CURRENT_WORK.md\` §1 for lanes.`);
  L.push(`- **Status**: \`open\` / \`in-progress\` / \`needs-owner\` / \`needs-verification\` (file moved, or two sources`);
  L.push(`  disagree — a tick here, open there; verify by hand) / \`parked\` ([P] in source, deferred) /`);
  L.push(`  \`decided\` (the source records the decision/default as taken — transcribed, **not** verified against code) /`);
  L.push(`  \`duplicate\` (merged into a canonical row) / \`done\` (**checked**: source tick \`[x]\`, GitHub issue tick, or a`);
  L.push(`  referenced PR verified merged — never because a title "sounds done").`);
  L.push(`- **Evidence** is the exact source file and line, plus any PR/issue.`);
  L.push(``);
  L.push(`## Counts`);
  L.push(``);
  L.push(`**The headline decomposed — "Open" is not one thing** (live sources only; frozen audit history is its own section and is not counted here):`);
  L.push(``);
  L.push(`| Open bucket | Rows | What it means |`);
  L.push(`|---|---|---|`);
  L.push(`| Still open in its source | ${byStatus['open'] || 0} | listed and unticked in the source file |`);
  L.push(`| In progress | ${byStatus['in-progress'] || 0} | started, not finished ([~]) |`);
  L.push(`| Waiting for an owner | ${byStatus['needs-owner'] || 0} | questions/decisions that need the owner first |`);
  L.push(`| Needs re-verification | ${byStatus['needs-verification'] || 0} | evidence may be stale — includes code-fingerprint drift |`);
  L.push(`| Stopped / deferred | ${byStatus['parked'] || 0} | parked on purpose ([P]) |`);
  L.push(`| **Total open** | **${open.length}** | sum of the rows above |`);
  L.push(``);
  L.push(`Severity coverage of those ${open.length}: **${unrated.length} carry no severity** (no source states a grade — the check pass assigns it), ${rated.length} are source-graded P0–P2, ${backlog.length} are P3 backlog.`);
  L.push(``);
  const cited = open.filter(i => i.filePath);
  const checked = cited.filter(i => i.codeVerdict);
  const stillOpen = checked.filter(i => i.codeVerdict === 'still-open');
  const fixedInCode = checked.filter(i => i.codeVerdict === 'fixed');
  const unclear = checked.filter(i => i.codeVerdict === 'unclear');
  const unchecked = cited.length - checked.length;
  const noCited = open.length - cited.length;
  const checkedDates = [...new Set(checked.map(i => i.verdictCheckedAt).filter(Boolean))].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const checkedRange = checkedDates.length
    ? (checkedDates.length === 1 ? `on ${checkedDates[0]}` : `between ${checkedDates[0]} and ${checkedDates[checkedDates.length - 1]}`)
    : 'so far';
  L.push(`**Code check — read against the actual code, not just the citation:** ${checked.length} of ${cited.length} open rows that cite code have been read (${checkedRange}): ${stillOpen.length} still open in the code, ${fixedInCode.length} fixed in code (close candidates), ${unclear.length} unclear; ${unchecked} cited rows not yet read. The other ${noCited} open rows cite no code (owner questions/decisions — they are not code-checkable).`);
  L.push(``);
  if (checked.length) {
    const assessedCounts = {};
    for (const i of stillOpen) assessedCounts[i.assessedSeverity || 'unassessed'] = (assessedCounts[i.assessedSeverity || 'unassessed'] || 0) + 1;
    L.push(`How bad the ${stillOpen.length} code-verified-still-open rows are, judged from the code: ${Object.entries(assessedCounts).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${v} ${k}`).join(' · ')}.`);
    L.push(``);
  }
  const unmergedEntries = Object.entries(unmergedSameId);
  if (unmergedEntries.length) {
    const rows = unmergedEntries.reduce((s, [, n]) => s + n, 0);
    L.push(`Same-ID rows not yet reconciled (${rows} rows: ${unmergedEntries.map(([id]) => id).join(', ')}) — no mergeIds mapping names the files that share these IDs, so they stay separate instead of merging by guess. Add the files to mergeIds in docs/open-registry-overrides.json once the identity is confirmed.`);
    L.push(``);
  }
  L.push(`| Severity | Open |`);
  L.push(`|---|---|`);
  for (const s of ['P0', 'P1', 'P2', 'P3', 'unrated']) L.push(`| ${s} | ${bySev[s] || 0} |`);
  L.push(``);
  L.push(`| Owner | Open |`);
  L.push(`|---|---|`);
  // Explicit comparators: Object.entries() pairs are arrays, and a default sort would
  // compare their string coercions ("open,653"), not the keys.
  for (const [k, v] of Object.entries(byOwner).sort((a, b) => (b[1] - a[1]) || cmpStr(a[0], b[0]))) L.push(`| ${esc(k)} | ${v} |`);
  L.push(``);
  L.push(`| Status | Open |`);
  L.push(`|---|---|`);
  for (const [k, v] of Object.entries(byStatus).sort((a, b) => cmpStr(a[0], b[0]))) L.push(`| ${esc(k)} | ${v} |`);
  L.push(``);
  // Per-item verdicts: what reading the actual code showed, row by row.
  const verdictRows = [...checked].sort((a, b) => {
    const rank = { 'still-open': 0, unclear: 1, fixed: 2 };
    return (rank[a.codeVerdict] - rank[b.codeVerdict]) ||
      ((SEV_RANK[a.assessedSeverity] ?? 9) - (SEV_RANK[b.assessedSeverity] ?? 9)) ||
      cmpStr(a.openId, b.openId);
  });
  if (verdictRows.length) {
    L.push(`## Code check — ${checked.length} open rows read against the code (${stillOpen.length} still open · ${fixedInCode.length} fixed · ${unclear.length} unclear)`);
    L.push(``);
    L.push(`Each row was read at the cited location in the current code. **assessed** is how bad the bug looks from the code itself (judgement from this review, separate from the source-stated Sev column). **fixed in code** = the cited condition is gone — source file still lists it, so it is a close candidate, not silently closed here.`);
    L.push(``);
    L.push(`| ID | Verdict | Assessed | Source sev | Where | What the code shows |`);
    L.push(`|---|---|---|---|---|---|`);
    for (const it of verdictRows) {
      const where = it.filePath ? `${esc(it.filePath)}` : esc(it.file);
      L.push(`| ${it.openId} | ${it.codeVerdict} | ${it.assessedSeverity || '—'} | ${it.severity} | ${where} | ${esc(it.verdictEvidence)} |`);
    }
    L.push(``);
  }
  if (unchecked) {
    L.push(`**Not yet read against the code:** ${unchecked} open rows cite code but have no verdict (their ID's Code check cell says \`unchecked\`). ${noCited} open rows cite no code at all.`);
    L.push(``);
  }
  L.push(`## Open — source-stated P0–P2 (${rated.length}) — work these first`);
  L.push(``);
  L.push(...table(rated));
  L.push(``);
  L.push(`## Open — unrated (${unrated.length}): the source states no severity — assign it in the check pass`);
  L.push(``);
  L.push(...table(unrated));
  L.push(``);
  L.push(`## Backlog P3 (${backlog.length}) — source says Later/Research; do not work until a real customer needs them`);
  L.push(``);
  L.push(...table(backlog));
  L.push(``);
  if (decided.length) {
    L.push(`## Decided (${decided.length}) — the source records the decision/default as taken; not verified against code`);
    L.push(``);
    L.push(...table(decided));
    L.push(``);
  }
  if (dups.length) {
    L.push(`## Duplicates merged (${dups.length}) — same code site, one canonical row above`);
    L.push(``);
    L.push(`| ID | Title | Source | Duplicate of |`);
    L.push(`|---|---|---|---|`);
    for (const it of dups) L.push(`| ${it.openId} | ${esc(it.title)} | ${esc(it.file)}:${it.line} | ${esc(it.duplicateOf || '')} |`);
    L.push(``);
  }
  const manualGroups = dupGroups.filter(g => !g.reason.startsWith("same code site"));
  if (manualGroups.length) {
    L.push(`## Likely duplicates — same source ID across files, merged automatically (${manualGroups.length} groups)`);
    L.push(``);
    L.push(`Each group is one finding tracked in several files; the canonical row is the active lane. Exact-code-site dups (same \`file:line\`) are merged the same way. Anything else is **never** merged automatically — title similarity is not evidence. To merge by hand: mark rows \`duplicate\` (plus \`duplicateOf\`) in \`docs/open-registry-overrides.json\`.`);
    L.push(``);
    manualGroups.slice(0, 60).forEach((g, gi) => {
      L.push(`### Group ${gi + 1}: ${g.reason}`);
      L.push(``);
      for (const it of g.items) L.push(`- ${it.openId || ""} ${it.file}:${it.line} — ${esc(it.title.slice(0, 140))}`);
      L.push(``);
    });
    if (manualGroups.length > 60) L.push(`…and ${manualGroups.length - 60} more groups (see \`--json\`).`);
    L.push(``);
  }
  L.push(`## Done (${done.length}) — kept for audit, not counted as open`);
  L.push(``);
  L.push(`| ID | Sev | Owner | Title | Source | Evidence |`);
  L.push(`|---|---|---|---|---|---|`);
  for (const it of done.slice(0, 200)) {
    const src = it.sourceId ? `${it.file} (${it.sourceId})` : it.file;
    L.push(`| ${it.openId} | ${it.severity} | ${esc(it.owner)} | ${esc(it.title)} | ${esc(src)} | ${esc(it.evidence)} |`);
  }
  if (done.length > 200) L.push(`| … | | | ${done.length - 200} more done rows (see \`--json\`) | | |`);
  L.push(``);
  L.push(`## Frozen audit history (${frozen.length} rows across ${new Set(frozen.map(i => i.file)).size} files) — pinned to old code, not live truth`);
  L.push(``);
  L.push(`Every \`.md\` under \`audit/\` is read (recursively). These rows are what the snapshots recorded; they are never counted as live open, and a row whose audit stated no structured status is \`needs-verification\` with the audit's own wording kept in its evidence — verify against the live source or the code before believing it.`);
  L.push(``);
  const frozenBy = {};
  for (const i of frozen) frozenBy[i.status] = (frozenBy[i.status] || 0) + 1;
  L.push(`Snapshot statuses: ${Object.entries(frozenBy).sort((a, b) => cmpStr(a[0], b[0])).map(([k, v]) => `${v} ${k}`).join(' · ')}.`);
  L.push(``);
  L.push(`| ID | Audit status | Title | Source | Evidence |`);
  L.push(`|---|---|---|---|---|`);
  for (const it of frozen) L.push(`| ${it.openId} | ${it.status} | ${esc(it.title)} | ${esc(it.file)}:${it.line} | ${esc(it.evidence)} |`);
  L.push(``);
  L.push(`## Sources`);
  L.push(``);
  L.push(`| Source file | Open rows |`);
  L.push(`|---|---|`);
  for (const [k, v] of Object.entries(bySource).sort((a, b) => b[1] - a[1])) L.push(`| ${esc(k)} | ${v} |`);
  L.push(``);
  L.push(`Frozen audit history: every \`.md\` under \`audit/\` (recursively) — checkbox rows and status tables — is its own section at the bottom. It is pinned to old code, never counted as live open, and each row keeps the audit's own wording in its evidence.`);
  // Cache timestamp must be visible in the document (owner P1, 13 Dec), not only
  // inside the JSON — and a partial refresh reports exactly what is stale.
  let cacheGenerated = 'never refreshed';
  let cacheStale = '';
  try {
    const cache = JSON.parse(fs.readFileSync(GITHUB_PATH, 'utf8'));
    if (cache.generatedAt) cacheGenerated = cache.generatedAt;
    if (Array.isArray(cache.stale) && cache.stale.length) {
      cacheStale = `(STALE for #${cache.stale.join(', #')} — last fetch failed, cached data kept) `;
    }
  } catch { /* no cache yet */ }
  L.push(`GitHub audit issues are cached in \`docs/open-registry-github.json\` - cache generated: ${cacheGenerated} ${cacheStale}; refresh: \`node scripts/open-registry.mjs --refresh-gh\`).`);
  L.push(``);
  return L.join('\n');
}

const SEVERITIES = ['P0', 'P1', 'P2', 'P3', 'unrated'];
const STATUSES = ['open', 'in-progress', 'needs-owner', 'needs-verification', 'parked', 'decided', 'duplicate', 'done'];

/**
 * `--lint`: structural validation only — OPEN.md exists, keeps its generated shape, rows are
 * well-formed, the registry builds. This never depends on freshness, so it can be a hard red
 * in CI without blocking AIs who add findings (freshness is `--check`, handled separately).
 */
export function lintRegistry() {
  const errors = [];
  const registry = buildRegistry();
  if (!fs.existsSync(OPEN_MD)) {
    errors.push('docs/OPEN.md is missing. Run: node scripts/open-registry.mjs');
    return { ok: false, errors, registry };
  }
  if (!fs.existsSync(IDS_PATH)) {
    errors.push('docs/open-registry-ids.json is missing (stable OPEN IDs). Run: node scripts/open-registry.mjs');
  }
  const actual = fs.readFileSync(OPEN_MD, 'utf8');
  if (!actual.includes('# OPEN — the one list')) {
    errors.push('docs/OPEN.md lost its generated header — it was hand-edited or truncated. Run: node scripts/open-registry.mjs');
  }
  // Track the table each row sits in: the open tables have 9 cells, Done has 8,
  // Duplicates merged has 6. A global minimum let a row that lost a column (or
  // shifted fields) pass the only blocking check (Codex P2, 13 Dec).
  const expectedCells = h => {
    if (!h) return null;
    if (h.startsWith('Open') || h.startsWith('Backlog') || h.startsWith('Decided')) return 10; // + Code check column
    if (h.startsWith('Code check —')) return 8; // verdict view: ID | Verdict | Assessed | Source sev | Where | What
    if (h.startsWith('Done')) return 8;
    if (h.startsWith('Duplicates merged')) return 6;
    if (h.startsWith('Frozen audit history')) return 7; // ID | Audit status | Title | Source | Evidence
    return null;
  };
  const rows = [];
  let table = null;
  for (const line of actual.split('\n')) {
    if (line.startsWith('## ')) table = line.slice(3);
    if (/^\| OPEN-\d+ \|/.test(line)) rows.push({ line, table });
  }
  if (rows.length === 0) errors.push('docs/OPEN.md has no OPEN- rows.');
  const seen = new Set();
  for (const { line, table: tbl } of rows) {
    const cells = line.split(/(?<!\\)\|/); // ['', ID, …, '']
    const id = (cells[1] || '').trim();
    if (!/^OPEN-\d{3,}$/.test(id)) { errors.push(`Malformed ID in docs/OPEN.md: ${id.slice(0, 60)}`); continue; }
    // The Code check section re-lists the same IDs as a second view of one row — not a duplicate.
    const inVerdictView = String(tbl).startsWith('Code check —');
    if (!inVerdictView) {
      if (seen.has(id)) errors.push(`Duplicate ID ${id} in docs/OPEN.md`);
      seen.add(id);
    }
    const expected = expectedCells(tbl);
    if (expected === null) {
      errors.push(`${id}: row sits outside a known table ("${String(tbl).slice(0, 50)}") in docs/OPEN.md`);
      continue;
    }
    if (cells.length !== expected) {
      errors.push(`${id}: row has ${cells.length - 2} columns in the "${String(tbl).slice(0, 50)}" table, expected ${expected - 2} (docs/OPEN.md)`);
      continue;
    }
    if (expected === 10) {
      const sev = (cells[2] || '').trim();
      const status = (cells[4] || '').trim();
      if (!SEVERITIES.includes(sev)) errors.push(`${id}: bad severity "${sev}" in docs/OPEN.md`);
      if (!STATUSES.includes(status)) errors.push(`${id}: bad status "${status}" in docs/OPEN.md`);
    }
  }
  // Registry (generated side) must be well-formed too.
  const ids = new Set();
  for (const it of registry.items) {
    if (!it.openId || !/^OPEN-\d{3,}$/.test(it.openId)) errors.push(`Bad ID for ${it.file}:${it.line}`);
    if (ids.has(it.openId)) errors.push(`Duplicate ID ${it.openId}`);
    ids.add(it.openId);
    if (!SEVERITIES.includes(it.severity)) errors.push(`${it.openId}: bad severity ${it.severity}`);
    if (!STATUSES.includes(it.status)) errors.push(`${it.openId}: bad status ${it.status}`);
    if (!it.owner) errors.push(`${it.openId}: missing owner`);
    if (!it.evidence) errors.push(`${it.openId}: missing evidence`);
  }
  const raw = scanSources();
  if (raw.length === 0) errors.push('No source items found — parser may be broken.');
  if (registry.items.length !== raw.length) errors.push(`Registry (${registry.items.length}) != scanned (${raw.length})`);
  // A read-against-the-code verdict must say how bad the bug is and quote what was read;
  // a fingerprint match alone never counts (owner rule, point 4). Orphan keys mean an
  // identity drifted — the verdict silently stopped applying to its row.
  const verdictKeys = new Set(registry.items.map(it => `${it.file}:${it.sourceId || it.title}`));
  let verdicts = {};
  try { verdicts = JSON.parse(fs.readFileSync(VERDICTS_PATH, 'utf8')); }
  catch { errors.push('docs/open-registry-verdicts.json is unreadable — run: node scripts/open-registry.mjs'); }
  for (const [k, v] of Object.entries(verdicts)) {
    if (!v || !['still-open', 'fixed', 'unclear'].includes(v.verdict)) {
      errors.push(`verdict ${k}: bad verdict "${v && v.verdict}" (still-open | fixed | unclear)`);
      continue;
    }
    if (!v.assessed || !/^(P[0-3]|none)$/.test(v.assessed)) {
      errors.push(`verdict ${k}: missing/bad assessed severity "${v.assessed}" (P0..P3 | none)`);
    }
    if (!v.evidence || String(v.evidence).length < 20) {
      errors.push(`verdict ${k}: evidence too short — quote the code that was read`);
    }
    if (!v.checkedAt) errors.push(`verdict ${k}: missing checkedAt`);
    if (!verdictKeys.has(k)) errors.push(`verdict ${k}: no row has this identity (drifted key)`);
  }
  return { ok: errors.length === 0, errors, registry };
}

/** `--check`: lint + freshness (docs/OPEN.md byte-matches what the sources generate). */
export function checkRegistry() {
  const { ok: lintOk, errors, registry } = lintRegistry();
  const all = [...errors];
  if (lintOk) {
    const expected = renderOpenMd(registry);
    const actual = fs.readFileSync(OPEN_MD, 'utf8');
    const strip = s => s.replace(/^Generated:.*$/m, 'Generated: <date>');
    if (strip(actual) !== strip(expected)) {
      all.push('docs/OPEN.md is out of date vs sources. Run: node scripts/open-registry.mjs and commit the result.');
      const a = strip(actual).split('\n'), e = strip(expected).split('\n');
      for (let i = 0; i < Math.max(a.length, e.length); i++) {
        if (a[i] !== e[i]) { all.push(`First diff at line ${i + 1}:\n  OPEN.md: ${(a[i] || '').slice(0, 160)}\n  expected: ${(e[i] || '').slice(0, 160)}`); break; }
      }
    }
  }
  return { ok: all.length === 0, errors: all, registry };
}

// ---------- GitHub refresh (optional, needs `gh`) ----------
// Pure inventory: every currently-open issue (discovered dynamically — no fixed
// array, so a newly opened issue needs no script edit) plus previously cached
// issues that are no longer open, so closed/reopened history is retained.
export function buildIssueInventory(openList, previousIssues) {
  const cached = new Map((previousIssues || []).map(i => [i.number, i]));
  const out = [];
  const seen = new Set();
  for (const o of openList || []) {
    out.push({ number: o.number, title: o.title || '', state: 'open', cached: cached.get(o.number) || null });
    seen.add(o.number);
  }
  for (const p of previousIssues || []) {
    if (seen.has(p.number)) continue;
    out.push({ number: p.number, title: p.title || '', state: p.state || 'closed', cached: p });
    seen.add(p.number);
  }
  return out;
}

// Checkboxes of one issue body (pure — testable without network).
export function parseIssueBody(body) {
  const checkboxes = [];
  let heading = '';
  for (const line of String(body || '').split('\n')) {
    const h = line.match(/^#{1,4}\s+(.*)/);
    if (h) { heading = h[1].replace(/\*\*/g, '').trim(); continue; }
    // [~] is how AGENTS.md marks partial work and [X] is a valid tick: both must stay rows,
    // not vanish from the registry (2026-12-15 reconciliation).
    const m = line.match(/^\s*-\s*\[([ xX~])\]\s*(.*)/);
    if (!m) continue;
    const text = m[2].replace(/\*\*/g, '').trim();
    // IDs: F1, W11, QT1, P0.1 (dotted subtasks stay distinct), PR-044 (dash form,
    // often wrapped in [brackets] as a link label).
    const idm = text.match(/^\[?([A-Z]{1,4}\d*(?:-[A-Z0-9]+)*(?:\.\d+)*)(?![A-Za-z0-9])/);
    // Every real ID form carries a digit (F1, W11, P0.1, PR-044, SEC-10); reject
    // bare letter runs like a leading "AI" so they never become source IDs.
    const id = idm && /\d/.test(idm[1]) ? idm[1] : null;
    // The grade the source states: the section label the box sits under (## Major, ## P0).
    const grade = gradeFromHeading(heading);
    checkboxes.push({ id, checked: m[1].toLowerCase() === 'x', ...(m[1] === '~' ? { partial: true } : {}), text: text.slice(0, 500), ...(grade ? { grade } : {}) });
  }
  return checkboxes;
}

// Open-issue inventory, paginated to exhaustion. A fixed `--limit` would silently drop
// issues once the repository grows past one page's worth (Codex P3); this walks pages
// until a short page, and refuses to return a truncated list (the caller falls back to
// the cached inventory and marks the refresh STALE instead of pretending completeness).
// Exported with an injectable runner so the page boundary is testable.
export function listOpenIssues(runGh = gh, perPage = 100, maxPages = 50) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    // Exhaustion must be judged on the RAW page, before filtering out pull requests:
    // a full page of mixed issues+PRs would otherwise look short after the filter and
    // stop pagination while later pages still hold issues (Codex P2).
    const raw = JSON.parse(runGh([
      'api',
      `repos/{owner}/{repo}/issues?state=open&per_page=${perPage}&page=${page}`,
    ]));
    if (!Array.isArray(raw)) throw new Error('unexpected issue-list payload');
    all.push(...raw
      .filter(x => x && x.pull_request == null)
      .map(x => ({ number: x.number, title: x.title || '' })));
    if (raw.length < perPage) return all;
  }
  throw new Error(`open-issue listing hit the ${maxPages}-page safety bound — refusing an incomplete inventory`);
}

function refreshGithub() {
  // Previous cache: a failed refresh must never shrink or empty it (Codex P2 — a broken
  // `gh` used to wipe the populated cache and exit 0).
  let previous = { issues: [], refs: {} };
  try { previous = JSON.parse(fs.readFileSync(GITHUB_PATH, 'utf8')); } catch { /* no cache yet */ }
  const previousByNumber = new Map((previous.issues || []).map(i => [i.number, i]));
  const out = { generatedAt: new Date().toISOString(), issues: [], refs: { ...(previous.refs || {}) }, stale: [] };

  // 1) Discover the open issue set dynamically. On failure the refresh ABORTS without
  //    writing: a cache rebuilt from the previous inventory would carry a fresh
  //    generatedAt, no stale marker, and silently omit newly opened issues — the
  //    generated document would claim completeness it does not have (Codex P2).
  let openList = [];
  try {
    openList = listOpenIssues();
  } catch (e) {
    console.error(`refresh-gh: open-issue discovery failed (${e.message.slice(0, 160)}) — cache NOT updated, previous inventory stays authoritative.`);
    process.exitCode = 1;
    return;
  }
  const inventory = buildIssueInventory(openList, previous.issues || []);

  // 2) Owner = GitHub assignee, else the [AI #N] author of an open PR that works
  //    the issue — never a hardcoded topic default (owner P1, 13 Dec). Unknown →
  //    unassigned pending reconciliation; do not dispatch from guesses.
  const ownerByIssue = new Map();
  try {
    const prs = JSON.parse(gh(['pr', 'list', '--state', 'open', '--limit', '300', '--json', 'number,title']));
    for (const pr of prs) {
      const ai = pr.title.match(/\[AI #(\d+)\]/);
      if (!ai) continue;
      for (const ref of pr.title.matchAll(/#(\d{3,4})\b/g)) {
        const num = Number(ref[1]);
        if (!ownerByIssue.has(num)) ownerByIssue.set(num, `AI #${ai[1]}`);
      }
    }
  } catch (e) {
    console.warn(`refresh-gh: pr list failed (${e.message.slice(0, 80)}) — owners fall back to assignee/unassigned`);
  }

  let failures = 0;
  for (const entry of inventory) {
    const n = entry.number;
    try {
      const data = JSON.parse(gh(['issue', 'view', String(n), '--json', 'title,body,state,assignees']));
      const checkboxes = parseIssueBody(data.body);
      const login = ((data.assignees || [])[0] || {}).login || '';
      const aiLogin = login.match(/^ai-?(\d+)$/i);
      const owner = aiLogin ? `AI #${aiLogin[1]}` : (ownerByIssue.get(n) || 'unassigned');
      const state = String(data.state || 'open').toLowerCase();
      out.issues.push({ number: n, title: data.title, state, owner, checkboxes });
      console.log(`#${n}: ${checkboxes.length} checkboxes · owner ${owner}${state !== 'open' ? ` · ${state}` : ''}`);
    } catch (e) {
      failures += 1;
      out.stale.push(n);
      const cached = previousByNumber.get(n);
      if (cached) {
        out.issues.push(cached);
        console.warn(`#${n}: fetch failed (${e.message.slice(0, 80)}) — kept previous cache entry`);
      } else {
        console.warn(`#${n}: failed and no cached entry (${e.message.slice(0, 80)})`);
      }
    }
  }
  if (failures > 0) {
    console.warn(`refresh-gh: INCOMPLETE — ${failures}/${inventory.length} issue(s) failed; stale entries kept (numbers: ${out.stale.join(', ')})`);
  }
  if (failures === inventory.length && inventory.length > 0 && (previous.issues || []).length > 0) {
    console.error('refresh-gh: every fetch failed — NOT writing the cache (previous cache preserved)');
    process.exit(1);
  }
  out.issues.sort((a, b) => a.number - b.number); // deterministic cache diffs
  // States of every #N referenced by docs/FOR_YOU.md titles: a FOR_YOU section counts as
  // `done` only when its PRs are verified merged (checked fact, not a wording guess).
  const forYou = fs.existsSync(path.join(ROOT, 'docs/FOR_YOU.md')) ? fs.readFileSync(path.join(ROOT, 'docs/FOR_YOU.md'), 'utf8') : '';
  // Every #N in every heading — a greedy `.*` only lands on the last number, which
  // left #1142 unfetched next to #1143 (Codex P2).
  const refNums = [...new Set([...forYou.matchAll(/^## .*/gm)]
    .flatMap(m => [...m[0].matchAll(/#(\d{3,4})\b/g)].map(x => x[1])))];
  for (const num of refNums) {
    try {
      const state = gh(['pr', 'view', String(num), '--json', 'state', '--jq', '.state']).trim().toLowerCase();
      out.refs[num] = { type: 'pr', state: state === 'merged' ? 'merged' : 'open' };
      console.log(`ref #${num}: PR ${out.refs[num].state}`);
    } catch {
      try {
        const state = gh(['issue', 'view', String(num), '--json', 'state', '--jq', '.state']).trim().toLowerCase();
        out.refs[num] = { type: 'issue', state };
        console.log(`ref #${num}: issue ${state}`);
      } catch {
        console.warn(`ref #${num}: not found`);
      }
    }
  }
  // Codex P2: a refresh that changed nothing must not bump generatedAt — otherwise
  // every run opens a timestamp-only bot PR (OPEN.md embeds the cache timestamp, so it
  // churns with it). Keep the committed timestamp when the fetched data is identical.
  const stripTs = o => { const c = { ...o }; delete c.generatedAt; return JSON.stringify(c); };
  if (previous && previous.generatedAt && stripTs(previous) === stripTs(out)) {
    out.generatedAt = previous.generatedAt;
    console.log('refresh-gh: no data change — keeping the committed generatedAt');
  }
  fs.writeFileSync(GITHUB_PATH, JSON.stringify(out, null, 2) + '\n');
  console.log(`Wrote ${GITHUB_PATH}`);
}

// ---------- CLI ----------
const args = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const isOpen = i => i.kind !== 'audit-frozen' && !['done', 'duplicate', 'decided'].includes(i.status);
  if (args.includes('--refresh-gh')) {
    refreshGithub();
  } else if (args.includes('--lint')) {
    const { ok, errors, registry } = lintRegistry();
    if (!ok) {
      console.error('OPEN registry LINT FAILED (structure, not freshness):');
      for (const e of errors) console.error(' - ' + e);
      process.exit(1);
    }
    console.log(`OPEN lint OK: docs/OPEN.md exists, ${registry.items.length} rows scanned, structure valid.`);
  } else if (args.includes('--check')) {
    const { ok, errors, registry } = checkRegistry();
    if (!ok) {
      console.error('OPEN registry check FAILED:');
      for (const e of errors) console.error(' - ' + e);
      process.exit(1);
    }
    const live = i => i.kind !== 'audit-frozen';
    console.log(`OPEN registry OK: ${registry.items.length} rows scanned (${registry.items.filter(i => !live(i)).length} frozen audit history), ${registry.items.filter(isOpen).length} live open, ${registry.items.filter(i => live(i) && i.status === 'done').length} done, ${registry.items.filter(i => live(i) && i.status === 'decided').length} decided, ${registry.items.filter(i => live(i) && i.status === 'duplicate').length} duplicates merged.`);
  } else if (args.includes('--json')) {
    const registry = buildRegistry({ recheckCode: args.includes('--recheck-code') });
    process.stdout.write(JSON.stringify(registry, null, 2) + '\n');
  } else {
    // The branch that persists docs/open-registry-code-checks.json must honour
    // --recheck-code, or a completed re-check can never clear the stored drift.
    const registry = buildRegistry({ recheckCode: args.includes('--recheck-code') });
    const md = renderOpenMd(registry);
    fs.writeFileSync(OPEN_MD, md);
    const idsJson = JSON.stringify(registry.idAssignments, null, 2) + '\n';
    if (!fs.existsSync(IDS_PATH) || fs.readFileSync(IDS_PATH, 'utf8') !== idsJson) {
      fs.writeFileSync(IDS_PATH, idsJson);
    }
    const checksJson = JSON.stringify(registry.codeChecks, null, 2) + '\n';
    if (!fs.existsSync(CODE_CHECKS_PATH) || fs.readFileSync(CODE_CHECKS_PATH, 'utf8') !== checksJson) {
      fs.writeFileSync(CODE_CHECKS_PATH, checksJson);
    }
    const open = registry.items.filter(isOpen).length;
    const isLiveN = i => i.kind !== 'audit-frozen';
    const frozenN = registry.items.filter(i => !isLiveN(i)).length;
    const doneL = registry.items.filter(i => isLiveN(i) && i.status === 'done').length;
    const dupsL = registry.items.filter(i => isLiveN(i) && i.status === 'duplicate').length;
    const decidedL = registry.items.filter(i => isLiveN(i) && i.status === 'decided').length;
    const citedN = registry.items.filter(i => i.kind !== 'audit-frozen' && !['done', 'duplicate', 'decided'].includes(i.status) && i.filePath).length;
    // Pair like the Counts section: verdicts on rows that actually cite code, over the cited rows.
    const checkedN = registry.items.filter(i => i.kind !== 'audit-frozen' && !['done', 'duplicate', 'decided'].includes(i.status) && i.filePath && i.codeVerdict).length;
    console.log(`Wrote docs/OPEN.md: ${open} live open, ${frozenN} frozen audit rows (own section), ${decidedL} decided, ${doneL} done, ${dupsL} duplicates merged (${registry.items.length} rows scanned; code check: ${checkedN}/${citedN} cited rows read).`);
  }
}
