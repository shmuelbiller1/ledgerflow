// Prototype of the currency ratchet scanner (hand-off measurement only). Run: npx tsx <this file> from the repo root.
import ts from 'typescript'; import fs from 'fs'; import path from 'path';
const MONEY = /cents|amount|balance|total|price|cost|salary|fee|dollars|money|paid|due|payout|wage|budget|cash|revenue|expense|income|tax(?!Rate)|debit|credit|subtotal|net|gross|value/i;
const NOT_MONEY = /percent|pct|ratio|rate|bps|margin|share|progress|score|width|height|growth|change|weight|qty|quantity|count|days|hours|minutes|seconds|ms\b|index|opacity|zoom|scale|pixel|px/i;
const PARSE = /^(Number\.)?(parseFloat|parseInt|Number)$/;
type Kind = 'fixed-hundred' | 'to-fixed-2' | 'no-currency' | 'usd-fallback';
const out: { kind: Kind; file: string; line: number; text: string }[] = [];
function walk(d: string): string[] { return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => { const p = path.join(d, e.name);
  if (e.isDirectory()) return e.name === 'tests' || e.name === 'node_modules' ? [] : walk(p);
  return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$|\.d\.ts$|\.generated/.test(e.name) ? [p] : []; }); }
const calleeName = (c: ts.CallExpression) => ts.isIdentifier(c.expression) ? c.expression.text : ts.isPropertyAccessExpression(c.expression) ? c.expression.getText() : '';
for (const f of walk('src')) {
  const sf = ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true);
  const add = (kind: Kind, n: ts.Node) => out.push({ kind, file: f, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, text: n.getText(sf).slice(0, 90) });
  const visit = (n: ts.Node) => {
    if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.AsteriskToken || n.operatorToken.kind === ts.SyntaxKind.SlashToken)) {
      const [a, b] = [n.left, n.right]; const lit = (x: ts.Node) => ts.isNumericLiteral(x) && x.text === '100';
      const other = lit(b) ? a : lit(a) && n.operatorToken.kind === ts.SyntaxKind.AsteriskToken ? b : null;
      if (other) { const t = other.getText(sf);
        const parsed = ts.isCallExpression(other) && PARSE.test(calleeName(other));
        if ((MONEY.test(t) || parsed) && !NOT_MONEY.test(t)) add('fixed-hundred', n); }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'toFixed'
        && n.arguments.length === 1 && n.arguments[0].getText(sf) === '2') {
      const t = n.expression.expression.getText(sf); if ((MONEY.test(t) || /\/\s*100\b/.test(t)) && !NOT_MONEY.test(t)) add('to-fixed-2', n); }
    if (ts.isCallExpression(n)) { const c = calleeName(n); const k = n.arguments.length;
      if ((c === 'formatCurrency' && k < 2) || ((c === 'readAmountCents' || c === 'parseAmountToCents') && (k < 2 || !/currency/.test(n.arguments[1].getText(sf))))
        || (c === 'TruthEngine.parseAmountToCents' && k < 2) || c === 'csvMoney') add('no-currency', n); }
    // a missing currency silently becomes USD: `x || 'USD'`, `x ?? 'USD'`, `(currency = 'USD')`
    const isUsd = (x?: ts.Node) => !!x && ts.isStringLiteral(x) && x.text === 'USD';
    if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.BarBarToken || n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) && isUsd(n.right)) add('usd-fallback', n);
    if ((ts.isParameter(n) || ts.isBindingElement(n)) && isUsd(n.initializer)) add('usd-fallback', n);
    ts.forEachChild(n, visit); };
  visit(sf);
}
const lane = (f: string) => /^src\/(server|lib|kernel|modules)\//.test(f) ? 'server/money (owner)' : 'screens (helpers)';
const tally: Record<string, Record<string, number>> = {};
for (const o of out) { const l = lane(o.file); tally[o.kind] ??= {}; tally[o.kind][l] = (tally[o.kind][l] || 0) + 1; }
console.log(JSON.stringify(tally, null, 1)); console.log('total', out.length, 'files', new Set(out.map(o => o.file)).size);
const byDir: Record<string, number> = {}; for (const o of out) { const d = o.file.split('/').slice(0, 3).join('/'); byDir[d] = (byDir[d] || 0) + 1; }
console.log(Object.entries(byDir).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([d, n]) => `${n} ${d}`).join('\n'));
fs.writeFileSync(process.env.OUT || '/tmp/currency-sites.json', JSON.stringify(out, null, 1));
