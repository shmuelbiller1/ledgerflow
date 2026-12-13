#!/usr/bin/env node
/**
 * open-registry.mjs — One list: docs/OPEN.md
 *
 * Owner rule (13 Dec 2026): every open finding, question and task lives in
 * docs/OPEN.md with one ID, severity (P0-P3), owner, status and evidence.
 * Every other file (TRACKER.md, TODO_2.md, BUG_PATTERNS.md, FINDINGS.md,
 * coordination/AI-*.md, FOR_YOU.md, audit/*) keeps its detail but only
 * points to OPEN.md. This script is the only way OPEN.md is built:
 *
 *   node scripts/open-registry.mjs          # regenerate docs/OPEN.md
 *   node scripts/open-registry.mjs --check  # CI: fail if OPEN.md is stale
 *                                           # or a source item is missing
 *   node scripts/open-registry.mjs --json   # machine-readable registry
 *
 * Sources scanned (local, no network needed for --check):
 *   docs/TRACKER.md, docs/TODO_2.md, docs/BUG_PATTERNS.md, FINDINGS.md,
 *   docs/coordination/AI-*.md, docs/COORDINATION.md, docs/FOR_YOU.md,
 *   audit/FINAL_ACCURATE_LIST_*.md + audit/AI*FINAL*.md (frozen history,
 *   scanned for checkboxes only), docs/open-registry-github.json
 *   (cached GitHub audit issues #1317-#1345; refresh with --refresh-gh).
 *
 * Manual severity/owner/status corrections live in
 * docs/open-registry-overrides.json — never hand-edit OPEN.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OPEN_MD = path.join(ROOT, 'docs/OPEN.md');
const OVERRIDES_PATH = path.join(ROOT, 'docs/open-registry-overrides.json');
const GITHUB_PATH = path.join(ROOT, 'docs/open-registry-github.json');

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

const AUDIT_FROZEN = fs.existsSync(path.join(ROOT, 'audit'))
  ? fs.readdirSync(path.join(ROOT, 'audit'))
      .filter(f => /FINAL_ACCURATE_LIST|FINAL_ACCURATE_STATUS/.test(f) && f.endsWith('.md'))
      .sort()
      .map(f => ({ file: `audit/${f}`, kind: 'audit-frozen', owner: 'AI #1' }))
  : [];

// ---------- helpers ----------

function read(rel) {
  const p = path.join(ROOT, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
}

function normalizeTitle(s) {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function tokens(s) {
  return new Set(normalizeTitle(s).split(' ').filter(w => w.length > 2));
}

function jaccard(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

function extractSourceId(text) {
  // TRACKER/TODO style: **G-27**, **P2-5**, **FLO-11**, **KBD-1**, **CA-05**, etc.
  const m = text.match(/\*\*([A-Z]{1,4}-\d+[A-Z]?)\b/);
  if (m) return m[1];
  const m2 = text.match(/\b([A-Z]{1,4}-\d+[A-Z]?)\b/);
  if (m2 && /[A-Z]/.test(m2[1])) return m2[1];
  return null;
}

function inferSeverity(item) {
  const t = (item.title + ' ' + (item.detail || '')).toLowerCase();
  // Roadmap "Later P0/P1/P2" is backlog priority, not bug severity.
  if (/later p[012]|research|add-on/.test(t)) return 'P3';
  if (/\b(high|critical)\b/.test(t) || /sends money|bypass|leak|takeover|hijack|security gap|wrong money|wrong books/.test(t)) return 'P0';
  if (/\(p0\)|p0\.\d/.test(t)) return 'P0';
  if (/\b(medium|major)\b/.test(t) || /server-partial|sql-trusted|server-unkeyed|stripe|webhook.*signature|void.*invoice|delete.*invoice|redirect.*deposit/.test(t)) return 'P1';
  if (/\(p1\)|p1\.\d/.test(t)) return 'P1';
  if (/\b(low)\b/.test(t)) return 'P2';
  if (item.kind === 'bugpatterns') {
    if (/server-|sql-/.test(t)) return 'P1';
    return 'P2';
  }
  if (item.kind === 'todo2') {
    if (/tier 1/.test(item.section || '')) return 'P1';
    if (/tier 2/.test(item.section || '')) return 'P2';
    return 'P3';
  }
  if (item.kind === 'tracker') {
    // Roadmap Later/Research sections are P3 backlog, not bugs.
    if (/later|research|add-on/.test(t) || /SECTION (CA|CB|CC|CD|CE|CF|CG|DA|Z-|BI-|BJ-|BK-|BL-|BN-|BO-|BP-)/.test(item.section || '')) return 'P3';
    if (/correctness|security|money|tax|ledger|period|close/.test(item.section || '')) return 'P1';
    return 'P2';
  }
  if (item.kind === 'findings') {
    if (/\(high\)/i.test(item.title)) return 'P0';
    if (/\(medium\)/i.test(item.title)) return 'P1';
    return 'P2';
  }
  if (item.kind === 'foryou') {
    if (/security|money|stripe|migration|apply|lock|two-step/.test(t)) return 'P1';
    return 'P2';
  }
  if (item.kind === 'github') {
    if (/critical|major|high/.test(t)) return 'P0';
    if (/minor|medium/.test(t)) return 'P1';
    return 'P2';
  }
  return 'P2';
}

function inferStatus(item) {
  if (item.check === 'x') return 'done';
  if (item.check === '~') return 'in-progress';
  if (item.kind === 'foryou') {
    const t = item.title.toLowerCase();
    // Still needs the owner even if a default exists.
    if (/needs you|needs your|needs a decision|needs the owner|please|your decision|what is next|answer any|say if|until you decide|your call|waiting|cannot be checked|nothing is built yet|one decision/.test(t)) {
      return 'needs-owner';
    }
    // Decided / informational: the owner already gave the answer or the default was taken.
    if (/^done\b|\(done\)|— done\b|decisions? taken|defaults? (taken|used)|your ok given|nothing left to run|you chose it|made with a default|chose with a default|\(default:/.test(t)) {
      return 'done';
    }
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
  return parts.join(' · ');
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
    const m = line.match(/^\s*-\s*\[([ x~])\]\s*(.*)/);
    if (!m) continue;
    const check = m[1];
    let title = m[2].trim();
    // BUG_PATTERNS lines are like: `kind` file:line — name
    let filePath = null;
    const bp = title.match(/`([^`]+)`\s+(\S+:\d+)\s*[—-]\s*(.*)/);
    if (bp) {
      filePath = bp[2];
      title = `${bp[1]} ${bp[2]} — ${bp[3]}`;
    }
    // Strip markdown bold markers for title but keep source ID
    const sourceId = extractSourceId(m[2]);
    const prRefs = [...m[2].matchAll(/#(\d{3,4})\b/g)].map(x => x[1]);
    // Truncate very long titles for table, keep full in detail
    const cleanTitle = title.replace(/\*\*/g, '').replace(/\s+/g, ' ').slice(0, 220);
    items.push({
      file, line: i + 1, kind, owner, section, check,
      title: cleanTitle, raw: m[2].slice(0, 600),
      sourceId, prRefs, filePath,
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
    // severity in title like (Medium) (High) (Low)
    let sev = 'P2';
    if (/\(high\)/i.test(title)) sev = 'P0';
    else if (/\(medium\)/i.test(title)) sev = 'P1';
    else if (/\(low/i.test(title)) sev = 'P2';
    // find first code path in next 15 lines
    let filePath = '';
    for (let j = i + 1; j < Math.min(i + 16, lines.length); j++) {
      const fm = lines[j].match(/`([^`]+\.(ts|tsx|sql))(?::\d+)?`/);
      if (fm) { filePath = fm[1]; break; }
    }
    items.push({
      file: 'FINDINGS.md', line: i + 1, kind: 'findings', owner: 'AI #4',
      section: 'Production-code review', check: ' ',
      title: `${id}: ${title}`, raw: title, sourceId: id, prRefs: [], filePath,
      forcedSeverity: sev,
    });
  }
  return items;
}

function parseForYou(text) {
  const items = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^## (.*)/);
    if (!m) continue;
    const title = m[1].trim();
    // Skip the two meta sections A/B which are containers, not items
    if (/^A\. Settings only|^B\. Decisions/.test(title)) continue;
    // Skip archive pointer
    if (/^Done and decided/.test(title)) continue;
    items.push({
      file: 'docs/FOR_YOU.md', line: i + 1, kind: 'foryou', owner: 'Owner',
      section: 'Owner decisions', check: ' ',
      title, raw: title, sourceId: null, prRefs: [...title.matchAll(/#(\d{3,4})\b/g)].map(x => x[1]),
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
      for (const cb of issue.checkboxes || []) {
        items.push({
          file: `GitHub #${issue.number}`, line: 0, kind: 'github',
          owner: issue.owner || 'AI #5', section: issue.title,
          check: cb.checked ? 'x' : ' ',
          title: cb.text.slice(0, 220), raw: cb.text.slice(0, 600),
          sourceId: cb.id || null, prRefs: [...cb.text.matchAll(/#(\d{3,4})\b/g)].map(x => x[1]),
          filePath: null, githubIssue: issue.number,
        });
      }
      // Issues with no checkboxes still get one row so they are not lost
      if (!issue.checkboxes || issue.checkboxes.length === 0) {
        items.push({
          file: `GitHub #${issue.number}`, line: 0, kind: 'github',
          owner: issue.owner || 'AI #5', section: issue.title,
          check: ' ', title: issue.title, raw: issue.title,
          sourceId: null, prRefs: [], filePath: null, githubIssue: issue.number,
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
    const items = parseCheckboxes(s.file, text, s.kind, s.owner);
    // Frozen snapshots: only keep open items, mark as history
    for (const it of items) it.frozen = true;
    all.push(...items);
  }
  all.push(...parseGithub());
  return all;
}

export function findDuplicates(items) {
  const groups = [];
  const used = new Set();
  // Exact file:line duplicates (BUG_PATTERNS double-counts same site)
  const bySite = new Map();
  for (const it of items) {
    if (it.filePath) {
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
  // Title similarity
  for (let i = 0; i < items.length; i++) {
    if (used.has(items[i])) continue;
    const cluster = [items[i]];
    for (let j = i + 1; j < items.length; j++) {
      if (used.has(items[j])) continue;
      if (items[i].sourceId && items[j].sourceId && items[i].sourceId === items[j].sourceId) {
        cluster.push(items[j]);
        continue;
      }
      const sim = jaccard(items[i].title, items[j].title);
      if (sim >= 0.62) cluster.push(items[j]);
    }
    if (cluster.length > 1) {
      groups.push({ reason: `similar title (Jaccard ≥ 0.62)`, items: cluster });
      for (const it of cluster) used.add(it);
    }
  }
  return groups;
}

function verifyItem(item) {
  // Returns {status, note}
  if (item.filePath) {
    const fp = item.filePath.split(':')[0];
    const exists = fs.existsSync(path.join(ROOT, fp));
    if (!exists) return { status: 'needs-verification', note: `code file ${fp} not found — moved or deleted, verify by hand` };
    // For BUG_PATTERNS, check the line still exists (file may have shifted)
    const lineNum = parseInt((item.filePath.split(':')[1] || '0'), 10);
    if (lineNum > 0) {
      try {
        const content = fs.readFileSync(path.join(ROOT, fp), 'utf8').split('\n');
        if (lineNum > content.length) return { status: 'needs-verification', note: `${fp}:${lineNum} beyond EOF (${content.length} lines) — file shrank, verify` };
      } catch { /* ignore */ }
    }
  }
  if (item.check === 'x') return { status: 'done', note: 'ticked in source' };
  if (item.check === '~') return { status: 'in-progress', note: 'partially done in source' };
  return { status: 'open', note: 'still open in source' };
}

function loadOverrides() {
  if (!fs.existsSync(OVERRIDES_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(OVERRIDES_PATH, 'utf8')); } catch { return {}; }
}

// Which source wins when the same source ID (G-17, A-290, FLO-12 …) appears in
// several files. Active AI queues carry the real owner, TRACKER carries the
// feature truth, COORDINATION.md queues are superseded history.
function sourcePriority(it) {
  if (it.kind === 'ai-queue') return 0;
  if (it.kind === 'tracker') return 1;
  if (it.kind === 'todo2') return 2;
  if (it.kind === 'findings') return 3;
  if (it.kind === 'foryou') return 4;
  if (it.kind === 'coordination') return 6;
  if (it.kind === 'bugpatterns') return 7;
  return 8;
}

const SEV_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 };

// Byte-wise string compare: localeCompare orders differently per host locale, which would
// make --check fail on CI for an unchanged OPEN.md.
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function buildRegistry() {
  const raw = scanSources();
  const overrides = loadOverrides();
  const ov = overrides.overrides || {};
  const dupGroups = findDuplicates(raw);

  // Pass 1: same code site (BUG_PATTERNS double-counts) → first is canonical.
  const dupOf = new Map(); // item -> canonical item
  for (const g of dupGroups) {
    if (!g.reason.startsWith('same code site')) continue;
    const [canonical, ...rest] = g.items;
    for (const r of rest) dupOf.set(r, canonical);
  }

  // Pass 2: same source ID across files (G-17 open in TRACKER AND in AI-7's
  // queue AND in COORDINATION.md is one item, not three). Skip GitHub checkbox
  // IDs (issue-local, e.g. F1/W1) and frozen audit snapshots.
  const clusters = new Map(); // sourceId -> items[]
  for (const it of raw) {
    if (it.kind === 'github' || it.kind === 'audit-frozen') continue;
    if (!it.sourceId || !/^[A-Z]{1,4}-\d/.test(it.sourceId)) continue;
    if (!clusters.has(it.sourceId)) clusters.set(it.sourceId, []);
    clusters.get(it.sourceId).push(it);
  }
  const idDupOf = new Map(); // item -> canonical item (cross-file merge)
  const idClusters = new Map(); // canonical item -> full cluster
  const idConflict = new Map(); // canonical item -> conflict note
  for (const [id, list] of clusters) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) =>
      (sourcePriority(a) - sourcePriority(b)) || cmpStr(a.file, b.file) || a.line - b.line);
    const canonical = sorted[0];
    for (const other of sorted.slice(1)) idDupOf.set(other, canonical);
    idClusters.set(canonical, sorted);
    // docs/COORDINATION.md's queues are superseded by the per-AI files (the file says so
    // itself), so a stale "open" there must not fight a done in an active source. Conflicts
    // count only active sources; if a cluster has none (COORDINATION-only), all count.
    const active = sorted.filter(i => i.kind !== 'coordination' && i.kind !== 'audit-frozen');
    const considered = active.length ? active : sorted;
    const statuses = new Set(considered.map(i => (i.check === 'x' ? 'done' : i.check === '~' ? 'in-progress' : 'open')));
    if (statuses.has('done') && statuses.size > 1) {
      idConflict.set(canonical,
        `CONFLICT: ${considered.map(i => `${i.file} says ${i.check === 'x' ? 'done' : i.check === '~' ? 'partial' : 'open'}`).join('; ')} — verify by hand before closing`);
    }
  }

  const sevRankOf = s => SEV_RANK[s] ?? 2;

  // Assign OPEN IDs sorted by severity, then source, then line
  const enriched = raw.map(it => {
    const key = `${it.file}:${it.sourceId || it.title.slice(0, 40)}`;
    const o = ov[key] || ov[it.sourceId] || {};
    let severity = o.severity || it.forcedSeverity || inferSeverity(it);
    const owner = o.owner || it.owner;
    const v = verifyItem(it);
    let status = o.status || (it.kind === 'foryou' ? inferStatus(it) : v.status);
    let evidence = o.evidence || evidenceFor(it);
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
      for (const i of clusterItems) {
        const s = i.forcedSeverity || inferSeverity(i);
        if (sevRankOf(s) < sevRankOf(severity)) severity = s;
      }
      const conflict = idConflict.get(it);
      if (conflict && status !== 'in-progress') {
        status = 'needs-verification';
        evidence = `${evidence} · ${conflict}`;
      }
    }
    return { ...it, key, severity, owner, status, evidence, verifyNote: v.note, override: o, duplicateOf };
  });

  const sevRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
  enriched.sort((a, b) => (sevRank[a.severity] - sevRank[b.severity]) || cmpStr(a.file, b.file) || a.line - b.line);
  enriched.forEach((it, idx) => { it.openId = `OPEN-${String(idx + 1).padStart(3, '0')}`; });

  return { items: enriched, dupGroups, rawCount: raw.length, overrides };
}

function esc(s) { return String(s).replace(/\|/g, '\\|').replace(/\n/g, ' '); }

export function renderOpenMd(registry, generatedAt = new Date().toISOString().slice(0, 10)) {
  const { items, dupGroups } = registry;
  const open = items.filter(i => i.status !== 'done' && i.status !== 'duplicate');
  const done = items.filter(i => i.status === 'done');
  const dups = items.filter(i => i.status === 'duplicate');
  // Backlog (P3 Later/Research) is listed separately so the headline is real bugs/decisions.
  const backlog = open.filter(i => i.severity === 'P3');
  const bugs = open.filter(i => i.severity !== 'P3');
  const bySev = { P0: 0, P1: 0, P2: 0, P3: 0 };
  const byOwner = {};
  const byStatus = {};
  const bySource = {};
  for (const it of open) {
    bySev[it.severity]++;
    byOwner[it.owner] = (byOwner[it.owner] || 0) + 1;
    byStatus[it.status] = (byStatus[it.status] || 0) + 1;
    bySource[it.file] = (bySource[it.file] || 0) + 1;
  }
  const L = [];
  L.push(`# OPEN — the one list (generated, do not edit by hand)`);
  L.push(``);
  L.push(`> **This file is generated by \`node scripts/open-registry.mjs\`.** Do not edit it by hand.`);
  L.push(`> To change severity, owner or status, edit \`docs/open-registry-overrides.json\` and re-run the script.`);
  L.push(`> To add a finding, add it to its source file (TRACKER / TODO_2 / BUG_PATTERNS / FINDINGS / AI queue / FOR_YOU / GitHub issue)`);
  L.push(`> and re-run the script. CI (\`node scripts/open-registry.mjs --check\`) fails if a source item has no OPEN row.`);
  L.push(`> Every other file keeps its detail but only points here.`);
  L.push(``);
  L.push(`Generated: ${generatedAt} · Sources scanned: ${registry.rawCount} rows · Open bugs/decisions: ${bugs.length} (P0–P2) · Backlog P3: ${backlog.length} · Duplicates merged: ${dups.length} · Done: ${done.length} · Duplicate groups flagged: ${dupGroups.length}`);
  L.push(``);
  L.push(`## How to read this`);
  L.push(``);
  L.push(`- **ID** \`OPEN-001\` is the canonical ID. The source ID (e.g. \`G-27\`, \`PR-034\`, \`P2-5\`) is kept in the Source column.`);
  L.push(`- **Severity** P0 = wrong money / security / data loss, fix first. P1 = major bug or blocked journey. P2 = minor bug / polish. P3 = backlog / Later / Research.`);
  L.push(`- **Owner** is which AI (or the Owner) works it next. See \`CURRENT_WORK.md\` §1 for lanes.`);
  L.push(`- **Status** \`open\` / \`in-progress\` / \`needs-owner\` / \`needs-verification\` / \`done\`. \`needs-verification\` means the code file moved — check by hand before working it.`);
  L.push(`- **Evidence** is the exact source file and line, plus any PR/issue. Tick the source box only when the fix is merged; OPEN.md follows on re-run.`);
  L.push(``);
  L.push(`## Counts`);
  L.push(``);
  L.push(`| Severity | Open |`);
  L.push(`|---|---|`);
  for (const s of ['P0', 'P1', 'P2', 'P3']) L.push(`| ${s} | ${bySev[s]} |`);
  L.push(``);
  L.push(`| Owner | Open |`);
  L.push(`|---|---|`);
  for (const [k, v] of Object.entries(byOwner).sort((a, b) => b[1] - a[1])) L.push(`| ${esc(k)} | ${v} |`);
  L.push(``);
  L.push(`| Status | Open |`);
  L.push(`|---|---|`);
  for (const [k, v] of Object.entries(byStatus).sort()) L.push(`| ${esc(k)} | ${v} |`);
  L.push(``);
  L.push(`## Open bugs and decisions (${bugs.length}) — work these first`);
  L.push(``);
  L.push(`| ID | Sev | Owner | Status | Title | Source | Evidence |`);
  L.push(`|---|---|---|---|---|---|---|`);
  for (const it of bugs) {
    const src = it.sourceId ? `${it.file} (${it.sourceId})` : it.file;
    L.push(`| ${it.openId} | ${it.severity} | ${esc(it.owner)} | ${it.status} | ${esc(it.title)} | ${esc(src)} | ${esc(it.evidence)} |`);
  }
  L.push(``);
  L.push(`## Backlog P3 Later/Research (${backlog.length}) — not bugs, do not work until a real customer needs them`);
  L.push(``);
  L.push(`| ID | Sev | Owner | Status | Title | Source | Evidence |`);
  L.push(`|---|---|---|---|---|---|---|`);
  for (const it of backlog) {
    const src = it.sourceId ? `${it.file} (${it.sourceId})` : it.file;
    L.push(`| ${it.openId} | ${it.severity} | ${esc(it.owner)} | ${it.status} | ${esc(it.title)} | ${esc(src)} | ${esc(it.evidence)} |`);
  }
  L.push(``);
  if (dups.length) {
    L.push(`## Duplicates merged (${dups.length}) — same code site, one canonical row above`);
    L.push(``);
    L.push(`| ID | Title | Source | Duplicate of |`);
    L.push(`|---|---|---|---|`);
    for (const it of dups) L.push(`| ${it.openId} | ${esc(it.title)} | ${esc(it.file)}:${it.line} | ${esc(it.duplicateOf || '')} |`);
    L.push(``);
  }
  if (dupGroups.length) {
    L.push(`## Likely duplicates — merge by hand, then record in overrides (${dupGroups.length} groups)`);
    L.push(``);
    L.push(`These groups share a code site or a very similar title. They are **not** auto-merged: check them, keep one OPEN row as canonical, and mark the others \`duplicate\` in \`docs/open-registry-overrides.json\`.`);
    L.push(``);
    dupGroups.slice(0, 60).forEach((g, gi) => {
      L.push(`### Group ${gi + 1}: ${g.reason}`);
      L.push(``);
      for (const it of g.items) L.push(`- ${it.openId} ${it.file}:${it.line} — ${esc(it.title.slice(0, 140))}`);
      L.push(``);
    });
    if (dupGroups.length > 60) L.push(`…and ${dupGroups.length - 60} more groups (see \`--json\`).`);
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
  L.push(`## Sources`);
  L.push(``);
  L.push(`| Source file | Open rows |`);
  L.push(`|---|---|`);
  for (const [k, v] of Object.entries(bySource).sort((a, b) => b[1] - a[1])) L.push(`| ${esc(k)} | ${v} |`);
  L.push(``);
  L.push(`Frozen history (not counted as open truth, scanned for checkboxes only): \`audit/FINAL_ACCURATE_LIST_*.md\`, \`audit/AI*FINAL*.md\` — each carries a banner pointing here.`);
  L.push(`GitHub audit issues are cached in \`docs/open-registry-github.json\` (refresh: \`node scripts/open-registry.mjs --refresh-gh\`).`);
  L.push(``);
  return L.join('\n');
}

export function checkRegistry() {
  const errors = [];
  const registry = buildRegistry();
  const expected = renderOpenMd(registry);
  if (!fs.existsSync(OPEN_MD)) {
    errors.push('docs/OPEN.md is missing. Run: node scripts/open-registry.mjs');
    return { ok: false, errors, registry };
  }
  const actual = fs.readFileSync(OPEN_MD, 'utf8');
  // Ignore the Generated: date line when comparing
  const strip = s => s.replace(/^Generated:.*$/m, 'Generated: <date>');
  if (strip(actual) !== strip(expected)) {
    errors.push('docs/OPEN.md is out of date vs sources. Run: node scripts/open-registry.mjs and commit the result.');
    // Show first differing line
    const a = strip(actual).split('\n'), e = strip(expected).split('\n');
    for (let i = 0; i < Math.max(a.length, e.length); i++) {
      if (a[i] !== e[i]) { errors.push(`First diff at line ${i + 1}:\n  OPEN.md: ${(a[i] || '').slice(0, 160)}\n  expected: ${(e[i] || '').slice(0, 160)}`); break; }
    }
  }
  // Structural validation on the generated registry
  const ids = new Set();
  for (const it of registry.items) {
    if (!it.openId || !/^OPEN-\d{3,}$/.test(it.openId)) errors.push(`Bad ID for ${it.file}:${it.line}`);
    if (ids.has(it.openId)) errors.push(`Duplicate ID ${it.openId}`);
    ids.add(it.openId);
    if (!['P0', 'P1', 'P2', 'P3'].includes(it.severity)) errors.push(`${it.openId}: bad severity ${it.severity}`);
    if (!it.owner) errors.push(`${it.openId}: missing owner`);
    if (!it.status) errors.push(`${it.openId}: missing status`);
    if (!it.evidence) errors.push(`${it.openId}: missing evidence`);
  }
  // Every source checkbox must be in the registry (by construction it is, but guard against silent parser drops)
  const raw = scanSources();
  if (raw.length === 0) errors.push('No source items found — parser may be broken.');
  if (registry.items.length !== raw.length) errors.push(`Registry (${registry.items.length}) != scanned (${raw.length})`);
  return { ok: errors.length === 0, errors, registry };
}

// ---------- GitHub refresh (optional, needs `gh`) ----------
function refreshGithub() {
  const issues = [1317, 1321, 1322, 1324, 1325, 1329, 1332, 1333, 1335, 1319, 1337, 1345, 1343, 1081, 1029, 1067, 1207, 1223];
  const owners = { 1317: 'AI #5', 1321: 'AI #5', 1322: 'AI #5', 1324: 'AI #5', 1325: 'AI #1', 1329: 'AI #5', 1332: 'AI #6', 1333: 'AI #3', 1335: 'AI #1', 1319: 'AI #1', 1337: 'AI #1', 1345: 'AI #6', 1343: 'AI #1', 1081: 'AI #4', 1029: 'AI #4', 1067: 'AI #6', 1207: 'AI #6', 1223: 'AI #7' };
  const out = { generatedAt: new Date().toISOString(), issues: [] };
  for (const n of issues) {
    try {
      const title = execSync(`gh issue view ${n} --json title --jq .title`, { encoding: 'utf8', cwd: ROOT }).trim();
      const body = execSync(`gh issue view ${n} --json body --jq .body`, { encoding: 'utf8', cwd: ROOT });
      const checkboxes = [];
      for (const line of body.split('\n')) {
        const m = line.match(/^\s*-\s*\[([ x])\]\s*(.*)/);
        if (!m) continue;
        const text = m[2].replace(/\*\*/g, '').trim();
        const idm = text.match(/^([A-Z]{1,4}\d+)\b/);
        checkboxes.push({ id: idm ? idm[1] : null, checked: m[1] === 'x', text: text.slice(0, 500) });
      }
      out.issues.push({ number: n, title, owner: owners[n] || 'AI #1', checkboxes });
      console.log(`#${n}: ${checkboxes.length} checkboxes`);
    } catch (e) {
      console.warn(`#${n}: failed (${e.message.slice(0, 120)})`);
    }
  }
  fs.writeFileSync(GITHUB_PATH, JSON.stringify(out, null, 2) + '\n');
  console.log(`Wrote ${GITHUB_PATH}`);
}

// ---------- CLI ----------
const args = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (args.includes('--refresh-gh')) {
    refreshGithub();
  } else if (args.includes('--check')) {
    const { ok, errors, registry } = checkRegistry();
    if (!ok) {
      console.error('OPEN registry check FAILED:');
      for (const e of errors) console.error(' - ' + e);
      process.exit(1);
    }
    const openCount = registry.items.filter(i => i.status !== 'done' && i.status !== 'duplicate').length;
    console.log(`OPEN registry OK: ${registry.items.length} rows scanned, ${openCount} open, ${registry.items.filter(i => i.status === 'done').length} done, ${registry.items.filter(i => i.status === 'duplicate').length} duplicates merged.`);
  } else if (args.includes('--json')) {
    const registry = buildRegistry();
    process.stdout.write(JSON.stringify(registry, null, 2) + '\n');
  } else {
    const registry = buildRegistry();
    const md = renderOpenMd(registry);
    fs.writeFileSync(OPEN_MD, md);
    const open = registry.items.filter(i => i.status !== 'done' && i.status !== 'duplicate').length;
    const dups = registry.items.filter(i => i.status === 'duplicate').length;
    const done = registry.items.filter(i => i.status === 'done').length;
    console.log(`Wrote docs/OPEN.md: ${open} open, ${done} done, ${dups} duplicates merged (${registry.items.length} rows scanned).`);
  }
}
