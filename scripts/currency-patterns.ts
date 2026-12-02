/**
 * Currency-pattern scanner (owner, 22 Nov: "lock it, so it can't get worse").
 *
 * Money in LedgerFlow is an integer in the currency's minor unit: cents for USD, yen for JPY (no
 * decimals), fils for KWD (three decimals). Currency bugs keep coming back because code assumes two
 * decimals or USD. This reads every production file's syntax tree and counts each place one of these
 * can happen:
 *
 *  usd-fallback   a missing currency silently becomes USD: `x || 'USD'`, `x ?? 'USD'`, a parameter
 *                 default `currency = 'USD'` (CUR-1: `toHomeMinor` assumed USD books)
 *  no-currency    a money helper called without the currency: `formatCurrency(cents)`,
 *                 `readAmountCents(text)`, `parseAmountToCents(text)`, `csvMoney(...)`
 *  fixed-hundred  `amount * 100` / `cents / 100` on money: right for USD, 100× off for JPY, 10× for KWD
 *  to-fixed-2     `.toFixed(2)` on money: always two decimals
 *
 * `src/tests/currency-patterns.test.ts` keeps every count from rising (`currency-baseline.json`, per
 * kind and lane) and blocks a new place even when another was fixed (`currency-sites.json`). A count
 * that goes down must be written down too, so the slack can't be reused:
 *
 *   npm run currency:scan                      list the places, by folder
 *   npm run currency:scan -- --write-baseline  after a fix: lower the baseline (never raises it)
 *
 * Correct by law in one currency (a US tax form is in USD, Israeli NI in ILS)? Say so on the line or the
 * line above: `// currency-fixed: USD (IRS form 941)`. Such places are listed, not counted.
 *
 * Lanes: `owner` is money and server code (src/server, src/lib, src/kernel, src/modules, server.ts):
 * the owner reviews every change there. `screens` is everything else (components, hooks, stores, …):
 * helper agents fix these, one folder per PR.
 */
import ts from 'typescript';
import fs from 'fs';
import path from 'path';

export type Kind = 'usd-fallback' | 'no-currency' | 'fixed-hundred' | 'to-fixed-2';
export type Lane = 'owner' | 'screens';
export const KINDS: Kind[] = ['usd-fallback', 'no-currency', 'fixed-hundred', 'to-fixed-2'];
export const LANES: Lane[] = ['owner', 'screens'];
export interface Finding { kind: Kind; lane: Lane; file: string; line: number; name: string; text: string; fixedBy?: string }
export type Counts = Record<Kind, Record<Lane, number>>;

const MONEY = /cents|amount|balance|total|price|cost|salary|fee|dollars|money|paid|due|payout|wage|budget|cash|revenue|expense|income|tax(?!Rate)|debit|credit|subtotal|net|gross|value/i;
const NOT_MONEY = /percent|pct|ratio|rate|bps?\b|basis|margin|share|progress|score|width|height|growth|change|weight|qty|quantity|count|days|hours|minutes|seconds|ms\b|index|opacity|zoom|scale|pixel|px/i;
const PARSE = /^(Number\.)?(parseFloat|parseInt|Number)$/;
const OWNER = /^(src\/(server|lib|kernel|modules)\/|server\.ts$)/;
const MARKER = /currency-fixed:\s*([^\n*]*)/;

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'tests' || e.name === 'node_modules' || e.name === '__mocks__' ? [] : files(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$|\.d\.ts$|\.generated\./.test(e.name) ? [p] : [];
  });
}

const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n);

function fnName(fn: ts.Node | undefined): string {
  if (!fn) return '(module)';
  const p = fn.parent;
  if ((ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) && fn.name) return fn.name.text;
  if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
  if (p && ts.isPropertyAssignment(p)) return p.name.getText();
  if (ts.isMethodDeclaration(fn)) return fn.name.getText();
  return fnName(nearestNamedFn(fn));
}
function nearestNamedFn(n: ts.Node): ts.Node | undefined { let p = n.parent; while (p && !isFn(p)) p = p.parent; return p; }

function calleeName(c: ts.CallExpression): string {
  if (ts.isIdentifier(c.expression)) return c.expression.text;
  if (ts.isPropertyAccessExpression(c.expression)) return c.expression.getText();
  return '';
}

/** One file's places. Exported for the scanner's own test. */
export function scanSource(rel: string, text: string): Finding[] {
  const out: Finding[] = [];
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = text.split('\n');
  const lane: Lane = OWNER.test(rel) ? 'owner' : 'screens';
  const add = (kind: Kind, n: ts.Node) => {
    const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    const marker = MARKER.exec(lines[line - 1] || '') || MARKER.exec(lines[line - 2] || '');
    out.push({ kind, lane, file: rel, line, name: fnName(isFn(n) ? n : nearestNamedFn(n)), text: n.getText(sf).replace(/\s+/g, ' ').slice(0, 100),
      ...(marker ? { fixedBy: marker[1].trim() || 'currency-fixed' } : {}) });
  };
  const isUsd = (x?: ts.Node) => !!x && ts.isStringLiteralLike(x) && x.text === 'USD';
  const visit = (n: ts.Node) => {
    // usd-fallback
    if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.BarBarToken || n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) && isUsd(n.right)) add('usd-fallback', n);
    if ((ts.isParameter(n) || ts.isBindingElement(n)) && isUsd(n.initializer)) add('usd-fallback', n);
    // no-currency
    if (ts.isCallExpression(n)) {
      const c = calleeName(n);
      const k = n.arguments.length;
      const second = k >= 2 ? n.arguments[1].getText(sf) : '';
      if ((c === 'formatCurrency' && k < 2)
        || ((c === 'readAmountCents' || c === 'parseAmountToCents') && (k < 2 || !/currency|cur\b|ccy/i.test(second)))
        || (c === 'TruthEngine.parseAmountToCents' && k < 2)
        || c === 'csvMoney') add('no-currency', n);
    }
    // fixed-hundred
    if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.AsteriskToken || n.operatorToken.kind === ts.SyntaxKind.SlashToken)) {
      const lit = (x: ts.Node) => ts.isNumericLiteral(x) && x.text === '100';
      const other = lit(n.right) ? n.left : lit(n.left) && n.operatorToken.kind === ts.SyntaxKind.AsteriskToken ? n.right : null;
      if (other) {
        const t = other.getText(sf);
        const parsed = ts.isCallExpression(other) && PARSE.test(calleeName(other));
        if ((MONEY.test(t) || parsed) && !NOT_MONEY.test(t) && !/\b10000\b/.test(t)) add('fixed-hundred', n);
      }
    }
    // to-fixed-2
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'toFixed'
      && n.arguments.length === 1 && n.arguments[0].getText(sf) === '2') {
      const t = n.expression.expression.getText(sf);
      if ((MONEY.test(t) || /\/\s*100\b/.test(t)) && !NOT_MONEY.test(t)) add('to-fixed-2', n);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export function scan(root = process.cwd()): Finding[] {
  const all = [...files(path.join(root, 'src')), ...(fs.existsSync(path.join(root, 'server.ts')) ? [path.join(root, 'server.ts')] : [])];
  return all.flatMap(f => scanSource(path.relative(root, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));
}

/** Places that count (not marked `currency-fixed:`). */
export const counted = (found: Finding[]) => found.filter(f => !f.fixedBy);

export function counts(found: Finding[]): Counts {
  const c = Object.fromEntries(KINDS.map(k => [k, { owner: 0, screens: 0 }])) as Counts;
  for (const f of counted(found)) c[f.kind][f.lane]++;
  return c;
}

export const siteKey = (f: Finding) => [f.kind, f.file, f.name].join('|');
export function sites(found: Finding[]): Record<string, number> {
  const s: Record<string, number> = {};
  for (const f of counted(found)) s[siteKey(f)] = (s[siteKey(f)] || 0) + 1;
  return Object.fromEntries(Object.entries(s).sort(([a], [b]) => a.localeCompare(b)));
}

export const BASELINE = 'currency-baseline.json';
export const SITES = 'currency-sites.json';

if (process.argv[1] && /currency-patterns\.ts$/.test(process.argv[1])) {
  const found = scan();
  const now = counts(found);
  if (process.argv.includes('--write-baseline')) {
    const old: Counts | null = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : null;
    const rises = old ? KINDS.flatMap(k => LANES.filter(l => now[k][l] > (old[k]?.[l] ?? 0)).map(l => `${k}/${l}: ${old[k]?.[l] ?? 0} → ${now[k][l]}`)) : [];
    if (rises.length && !process.argv.includes('--allow-rise')) {
      console.error(`Refusing to raise the currency baseline:\n  ${rises.join('\n  ')}\nFix the new places (pass the currency) instead.`);
      process.exit(1);
    }
    fs.writeFileSync(BASELINE, `${JSON.stringify(now, null, 2)}\n`);
    fs.writeFileSync(SITES, `${JSON.stringify(sites(found), null, 1)}\n`);
    console.log(`${BASELINE} and ${SITES} written.`);
  }
  const byDir: Record<string, number> = {};
  for (const f of counted(found)) { const d = f.file.split('/').slice(0, 3).join('/'); byDir[d] = (byDir[d] || 0) + 1; }
  console.log(KINDS.map(k => `${k.padEnd(14)} owner ${String(now[k].owner).padStart(4)}   screens ${String(now[k].screens).padStart(4)}`).join('\n'));
  console.log(`total ${counted(found).length} (plus ${found.length - counted(found).length} marked currency-fixed)\n`);
  console.log(Object.entries(byDir).sort((a, b) => b[1] - a[1]).map(([d, n]) => `${String(n).padStart(4)} ${d}`).join('\n'));
  if (process.argv.includes('--list')) for (const f of counted(found)) console.log(`${f.kind}\t${f.file}:${f.line}\t${f.name}\t${f.text}`);
}
