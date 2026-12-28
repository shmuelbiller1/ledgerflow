/**
 * How much code the program really has (owner, 28 Dec). `.github/workflows/code-count.yml` runs it after every merge
 * and puts the page on the branch `code-count`, never on `main`.
 *
 * - A line counts when it holds code: no empty lines, no comments. TypeScript itself reads the files, so a `//` in a
 *   text or an address is not taken for a comment.
 * - "Live" is what a user's app is made of: every file that `src/main.tsx` or `server.ts` reaches through its imports.
 *   Tests, documents, tools, translations, data and code written by a tool are not in it.
 * - App code that nothing reaches is counted by itself: it is not live, and may be old.
 *
 * node scripts/code-count.mjs [--ref <commit>] [--out <folder>]   without --out it only prints the figures
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const ENTRANCES = ['src/main.tsx', 'server.ts', 'api/index.mjs'];
const SCRIPT = /\.(?:tsx?|mts|cts|mjs|cjs|js|jsx)$/;
const COUNTED = /\.(?:tsx?|mts|cts|mjs|cjs|js|jsx|sql|css|html|sh)$/;
const TEST = /(?:(?:^|\/)(?:tests?|e2e|__tests__|fixtures)\/)|(?:\.(?:test|spec)\.[a-z]+$)/;
const GENERATED = /(?:(?:^|\/)generated\/)|(?:\.generated\.)/;

/** Which box a file belongs to; null when it is not code (documents, data, pictures, translations in JSON). */
export function kindOf(file) {
  if (!COUNTED.test(file) || /^(?:docs|audit|i18n-review|dist|build)\//.test(file) || /\.d\.[mc]?ts$/.test(file)) return null;
  if (TEST.test(file) || /^playwright\./.test(file)) return 'tests';
  if (GENERATED.test(file)) return 'generated';
  if (/^src\/locales\/(?:en|he|es|both|areas)\//.test(file)) return 'words';
  if (/^supabase\/.*\.sql$/.test(file)) return 'database';
  if (/^(?:src|api)\//.test(file) || file === 'server.ts' || file === 'index.html') return 'app';
  return 'tools';
}

/** Which part of the app a file belongs to, for the table. */
export function partOf(file) {
  if (/^(?:api\/|server\.ts$|src\/server\/)|^src\/areas\/[^/]+\/(?:server|commands)\//.test(file)) return 'Server';
  if (/\.tsx$|\.css$|\.html$|^src\/(?:components|hooks|stores)\/|^src\/areas\/[^/]+\/ui\//.test(file)) return 'Screens';
  return 'Bookkeeping rules and shared code';
}

/** Lines that hold code in a TypeScript or JavaScript file, and the files it imports. */
export function readScript(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, /x$/.test(file) ? ts.ScriptKind.TSX : /js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const lines = new Set();
  const imports = [];
  const starts = source.getLineStarts();
  const lineAt = position => source.getLineAndCharacterOfPosition(position).line;
  const mark = (from, to) => {
    // a text over several lines has empty lines too
    for (let line = lineAt(from); line <= lineAt(Math.max(from, to - 1)); line++) {
      if (text.slice(Math.max(from, starts[line]), Math.min(to, starts[line + 1] ?? text.length)).trim()) lines.add(line);
    }
  };
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
  /** The signs between two parts of a node (`{`, `=>`, `;`) are not parts themselves. */
  const between = (from, to) => {
    if (from >= to) return;
    scanner.setText(text, from, to - from);
    while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) mark(scanner.getTokenStart(), scanner.getTokenEnd());
  };
  const visit = node => {
    // the end of the file, and `{/* a comment between tags */}`
    if (node.kind === ts.SyntaxKind.EndOfFileToken || (ts.isJsxExpression(node) && !node.expression)) return;
    const spec = node.moduleSpecifier
      ?? (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.escapedText === 'require') ? node.arguments[0] : null)
      ?? (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : null);
    if (spec && ts.isStringLiteralLike(spec)) imports.push(spec.text);
    let at = node.kind === ts.SyntaxKind.JsxText ? node.pos : node.getStart(source);
    const parts = [];
    ts.forEachChild(node, child => { parts.push(child); });
    if (parts.length === 0) { mark(at, node.end); return; }
    parts.sort((a, b) => a.pos - b.pos);
    for (const part of parts) {
      const start = part.kind === ts.SyntaxKind.JsxText ? part.pos : part.getStart(source);
      between(at, start);
      visit(part);
      at = Math.max(at, part.end);
    }
    between(at, node.end);
  };
  visit(source);
  return { code: lines.size, imports };
}

/** SQL, CSS, HTML and shell: lines left after the comments are taken out; a `--` inside a text stays. */
export function countPlain(file, text) {
  if (/\.sh$/.test(file)) return text.split('\n').filter(line => line.trim() && !/^\s*#(?!!)/.test(line)).length;
  const comments = /\.sql$/.test(file) ? /('(?:[^']|'')*'|"[^"]*")|--[^\n]*|\/\*[\s\S]*?\*\//g
    : /\.html$/.test(file) ? /()<!--[\s\S]*?-->/g : /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\//g;
  return text.replace(comments, (all, kept) => kept || all.replace(/[^\n]/g, '')).split('\n').filter(line => line.trim()).length;
}

/** The file an import means, or null for a package. */
export function resolveImport(from, spec, files) {
  const base = spec.startsWith('.') ? path.posix.join(path.posix.dirname(from), spec) : spec.startsWith('/src/') ? spec.slice(1) : null;
  if (!base) return null;
  const bare = base.replace(/\.(?:js|mjs|jsx)$/, '');
  return [base, ...['.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts', '/index.tsx'].flatMap(end => [base + end, bare + end])].find(name => files.has(name)) ?? null;
}

/** Everything the entrances reach. The one folder that is found by its name instead of an import is `src/plugins`. */
export function reached(files, entrances = ENTRANCES) {
  const seen = new Set();
  const todo = [...entrances, ...[...files.keys()].filter(file => /^src\/plugins\/[^/]+\.tsx$/.test(file) && kindOf(file) === 'app')];
  for (let file = todo.pop(); file; file = todo.pop()) {
    if (seen.has(file) || !files.has(file)) continue;
    seen.add(file);
    for (const spec of files.get(file).imports) {
      const next = resolveImport(file, spec, files);
      if (next && !seen.has(next)) todo.push(next);
    }
  }
  return seen;
}

const git = (args, input) => execFileSync('/usr/bin/git', args, { input, maxBuffer: 1 << 30 });

/** Counts one commit. `known` keeps what was read before, so that the same file is not read twice. */
export function countCommit(ref, known = new Map()) {
  const rows = git(['ls-tree', '-r', '-z', ref]).toString().split('\0').filter(Boolean).map(row => {
    const [info, file] = row.split('\t');
    return { sha: info.split(' ')[2], file, link: info.startsWith('120000') };
  }).filter(({ file, link }) => !link && kindOf(file));
  const unread = [...new Map(rows.filter(row => !known.has(`${row.sha}${path.extname(row.file)}`)).map(row => [`${row.sha}${path.extname(row.file)}`, row])).values()];
  const blobs = unread.length ? git(['cat-file', '--batch'], unread.map(({ sha }) => sha).join('\n') + '\n') : Buffer.alloc(0);
  let at = 0;
  for (const { sha, file } of unread) {
    const head = blobs.indexOf(10, at);
    const size = Number(blobs.subarray(at, head).toString().split(' ')[2]);
    const text = blobs.subarray(head + 1, head + 1 + size).toString();
    at = head + 1 + size + 1;
    known.set(`${sha}${path.extname(file)}`, SCRIPT.test(file) ? readScript(file, text) : { code: countPlain(file, text), imports: [] });
  }
  const files = new Map(rows.map(({ sha, file }) => [file, known.get(`${sha}${path.extname(file)}`)]));
  return summarize(files);
}

export function summarize(files) {
  const live = reached(files);
  const total = { live: 0, liveFiles: 0, unused: 0, database: 0, generated: 0, tests: 0, tools: 0 };
  const parts = {};
  const unused = [];
  for (const [file, { code }] of files) {
    const kind = kindOf(file);
    if (kind === 'words') continue;
    if (kind !== 'app') { total[kind] += code; continue; }
    if (!live.has(file) && !/\.(?:css|html)$/.test(file)) { total.unused += code; unused.push([file, code]); continue; }
    total.live += code;
    total.liveFiles++;
    parts[partOf(file)] = (parts[partOf(file)] ?? 0) + code;
  }
  return { ...total, parts, unusedFiles: unused.sort((a, b) => b[1] - a[1]) };
}

const number = value => value.toLocaleString('en-US');
const change = value => (value === null ? '–' : value === 0 ? 'the same' : `${value > 0 ? '+' : '−'}${number(Math.abs(value))}`);

/** The figure as it was `days` before `now`: the newest one that is at least that old. */
export function before(history, now, days, key) {
  const limit = Date.parse(now) - days * 86_400_000;
  const old = history.filter(row => Date.parse(row.at) <= limit).at(-1);
  return old?.[key] ?? null;
}

/** One point a day: the last one of the day stays. */
export function addToHistory(history, point) {
  const day = point.at.slice(0, 10);
  return [...history.filter(row => row.at.slice(0, 10) !== day), point].sort((a, b) => a.at.localeCompare(b.at));
}

export function chart(history) {
  const [width, height, left, right, top, bottom] = [760, 300, 64, 84, 20, 34];
  const time = history.map(row => Date.parse(row.at));
  const [first, last] = [time[0], time.at(-1)];
  const most = Math.ceil(Math.max(...history.map(row => row.live), 1) / 50_000) * 50_000;
  const x = value => left + (last === first ? 1 : (value - first) / (last - first)) * (width - left - right);
  const y = value => height - bottom - value / most * (height - top - bottom);
  const points = history.map((row, i) => `${x(time[i]).toFixed(1)},${y(row.live).toFixed(1)}`);
  const grid = Array.from({ length: most / 50_000 + 1 }, (_, i) => i * 50_000).filter(value => most <= 300_000 || value % 100_000 === 0);
  const end = history.at(-1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" font-family="system-ui,sans-serif" font-size="12" role="img" aria-label="Live lines of code by day">
<rect width="${width}" height="${height}" fill="#fff"/>
${grid.map(value => `<path d="M${left} ${y(value)}H${width - right}" stroke="#e3e6e8"/><text x="${left - 8}" y="${y(value) + 4}" text-anchor="end" fill="#5b6470">${number(value)}</text>`).join('\n')}
<polyline points="${points.join(' ')}" fill="none" stroke="#0b6e69" stroke-width="2.5" stroke-linejoin="round"/>
<circle cx="${x(last)}" cy="${y(end.live)}" r="4" fill="#0b6e69"/>
<text x="${x(last) + 8}" y="${y(end.live) + 4}" font-weight="600" fill="#17202a">${number(end.live)}</text>
<text x="${left}" y="${height - 10}" fill="#5b6470">${history[0].at.slice(0, 10)}</text>
<text x="${width - right}" y="${height - 10}" text-anchor="end" fill="#5b6470">${end.at.slice(0, 10)}</text>
</svg>
`;
}

export function page(count, history, { at, commit, repo }) {
  const since = (key, days) => { const old = before(history, at, days, key); return change(old === null ? null : count[key] - old); };
  const row = (label, key) => `| ${label} | ${number(count[key])} | ${since(key, 1)} | ${since(key, 7)} | ${since(key, 30)} |`;
  return `# ${number(count.live)} lines of live code

Counted after the last merge: ${at.slice(0, 16).replace('T', ' ')} UTC, [\`${commit.slice(0, 10)}\`](https://github.com/${repo}/commit/${commit}). This page renews itself; reload it to see the newest figure.

**Live** is the code the app really runs, in ${number(count.liveFiles)} files. Not in it: tests, documents, translations, data, tools, code written by a tool, comments and empty lines.

![Live lines of code by day](chart.svg)

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
${row('**Live code**', 'live')}

## What the live code is

| Part | Lines | Share |
|---|---:|---:|
${Object.entries(count.parts).sort((a, b) => b[1] - a[1]).map(([part, lines]) => `| ${part} | ${number(lines)} | ${(lines / count.live).toLocaleString('en-US', { style: 'percent' })} |`).join('\n')}

## Beside it, not in the figure

| | Lines now | 1 day | 7 days | 30 days |
|---|---:|---:|---:|---:|
${row('Database (all updates since the start)', 'database')}
${row('Tests', 'tests')}
${row('Tools and checks', 'tools')}
${row('Written by a tool', 'generated')}
${row('App code that nothing uses', 'unused')}

${count.unusedFiles.length ? `<details><summary>App code that nothing uses: ${count.unusedFiles.length} files</summary>\n\nNo screen and no part of the server reaches these files. Some are used by tests or tools only.\n\n${count.unusedFiles.slice(0, 60).map(([file, lines]) => `- \`${file}\` (${number(lines)})`).join('\n')}\n\n</details>\n` : ''}
A line of code is not a measure of worth: taking old code out makes the program better and the figure smaller. Made by \`scripts/code-count.mjs\`.
`;
}

function main() {
  const option = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
  const ref = option('--ref') ?? 'HEAD';
  const out = option('--out');
  const count = countCommit(ref);
  const { parts, unusedFiles, ...figures } = count;
  console.log(JSON.stringify({ ...figures, parts, unusedFiles: unusedFiles.length }, null, 1));
  if (!out) return;
  const [commit, at] = git(['log', '-1', '--format=%H %cI', ref]).toString().trim().split(' ');
  const point = { at: new Date(at).toISOString(), commit, ...figures };
  const kept = path.join(out, 'history.json');
  const history = addToHistory(fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')) : [], point);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(kept, `[\n${history.map(row => JSON.stringify(row)).join(',\n')}\n]\n`);
  fs.writeFileSync(path.join(out, 'chart.svg'), chart(history));
  fs.writeFileSync(path.join(out, 'README.md'), page(count, history, { at: point.at, commit, repo: process.env.GITHUB_REPOSITORY ?? 'shmuelbiller1/ledgerflow' }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
