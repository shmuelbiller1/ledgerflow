/**
 * Every English sentence the server can refuse a request with, read from the code (`src/server`, `server.ts`).
 *
 * The server answers in English: its codes, logs, agents and tests read that text. A person who reads the app in Hebrew
 * sees the row of `server-answers` that holds the same English (`src/locales/serverSentence.ts`), so a sentence with no
 * row would stay English on their screen. `src/tests/server-answers.test.ts` compares the two lists.
 *
 *   npx tsx scripts/i18n-server-sentences.ts        prints the sentences that have no row yet
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { bareSentence } from '../src/locales/serverSentence';
import { allServerFilesWithEntry } from './source-sets.mjs';

/** Nobody reads these on a screen: start-up checks, the database's own layer, and what only a log or another company's program gets. */
const SERVER = '(?:src\\/server|src\\/areas\\/[^/]+\\/server)';
const AREA = 'src\\/areas\\/[^/]+';
const NOT_ON_A_SCREEN = new RegExp(
  `^${SERVER}\\/(?:config|db|jobs)\\/`
  + `|^${SERVER}\\/(?:auth\\/agentOAuth|integrations\\/mcpAdapter|services\\/agent(?:Operations|Books|Prepare|Partner\\w*|Handoff\\w*|Questions|WorkRequests))\\.ts$`
  + `|^${SERVER}\\/(?:openapi|vite|bootstrapEnv)`
  + `|^${SERVER}\\/services\\/(?:fieldReencryption|statusService|floQuality\\w*|modelEval\\w*)\\.ts$`
  + `|^${SERVER}\\/http\\/(?:cspReport|vite)\\w*\\.ts$`
  + '|^src\\/server\\/(?:routes\\/developerApiRoutes|commands\\/registry|reports\\/reportNotes)\\.ts$'
  + `|^${AREA}\\/(?:routes\\/developerApiRoutes|commands\\/registry)\\.ts$`
  + `|^${AREA}\\/reads\\/reportNotes\\.ts$`,
);
/** An error the server raises for itself (a missing setting, a broken promise in its own code); the person gets a general sentence. */
const FOR_THE_OPERATOR = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b(?:callback|registry|command definition|transaction handle|must be registered|savepoint|serverless|[Tt]est database|requires the live database|for tests only|shared rate-limit|rate-limit counter)\b|already_eliminated|safeFetch: |=\(|coalesce\(|::text|^<\?xml|^Bearer |^vercel\.json|^You have used all your steps|^Read this receipt or invoice/;
const REFUSES = /^(sendError|sendRefusal|sendSettingsError|fail|failure|refuse|refused|reject|refusal|deny|bad|invalid|httpError|httpErr|commandError|composioError|composioRefusal|commandFailureResponse|reportError|handleCommonError|assetAnswer|answer|paused|requireRole|requirePartnerWriter|ask|badRequest)$/;
const CHECKS = /^(min|max|length|regex|refine|email|url|uuid|int|positive|nonnegative|gt|gte|lt|lte|datetime|startsWith|string|number|enum|literal)$/;
const SAYS = /^(message|error|failed|badBody|remedy|reason|problem|hint|warning)$/;
/** A function that gives the words of a refusal, a list that gathers them, a table of them. */
const GIVES = /(Refusal|Refusals|Problem|Problems|Reason|Reasons|Issue|Issues|Note|Message|Words|Text|Sentence|Detail)$|^(why|describe|explain|refuse|refusal|problem|reason)/;
const GATHERS = /^(problems|errors|issues|reasons|blockers|warnings|notes|missing|refusals|details|hints)$/;
const TABLE = /^(WHY|REASONS?|MESSAGES?|PROBLEMS?|REFUSALS?|NOTES?|WORDS|\w+_(?:WHY|REASONS?|MESSAGES?|PROBLEMS?|REFUSALS?|NOTES?|WORDS|TEXT))$/;
const MOST_WAYS = 12;

/** The ways an expression can read, `{…}` where a value goes. Strings chosen by a condition give one sentence each. */
function ways(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return ways(node.expression);
  if (ts.isConditionalExpression(node)) return [...ways(node.whenTrue), ...ways(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const sign = node.operatorToken.kind;
    if (sign === ts.SyntaxKind.PlusToken) return join([ways(node.left), ways(node.right)]);
    if (sign === ts.SyntaxKind.BarBarToken || sign === ts.SyntaxKind.QuestionQuestionToken) return [...ways(node.left), ...ways(node.right)];
  }
  if (ts.isTemplateExpression(node)) {
    return join([[node.head.text], ...node.templateSpans.flatMap(span => [chosenWords(span.expression), [span.literal.text]])]);
  }
  return [`{${node.getText().replace(/\s+/g, ' ')}}`];
}

/** Inside a template, only a choice between words becomes separate sentences (`invoice${n === 1 ? '' : 's'}`). */
function chosenWords(node: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(node)) return chosenWords(node.expression);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node) || ts.isTemplateExpression(node)) return ways(node);
  return [`{${node.getText().replace(/\s+/g, ' ')}}`];
}

function join(parts: string[][]): string[] {
  let all = [''];
  for (const part of parts) {
    all = all.flatMap(start => part.map(end => start + end));
    if (all.length > MOST_WAYS) return [];
  }
  return all;
}

/** `{input.lines.length}` → `{length}`: a place in a row is one word, and two different values get two names. */
export function namedPlaces(sentence: string): string {
  const names = new Map<string, string>();
  return replacePlaces(sentence, code => {
    const known = names.get(code);
    if (known) return `{${known}}`;
    const words = code.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, ' ').match(/[A-Za-z_]\w*/g)?.filter(w => !/^(String|Number|Math|JSON|join|map|slice|toFixed|trim|toLowerCase|toUpperCase|replace|filter|length|errorMessage|get|message|undefined|null|new|as|const|x|r|e|m|i|s|d|l|a|b)$/.test(w)) ?? [];
    const last = (words.at(-1) ?? 'value').split('_').filter(Boolean).join('_') || 'value';
    const base = /^[A-Z][A-Z0-9_]*$/.test(last) ? last.toLowerCase().replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase()) : last;
    let name = base;
    for (let n = 2; [...names.values()].includes(name); n++) name = `${base}${n}`;
    names.set(code, name);
    return `{${name}}`;
  });
}

function replacePlaces(text: string, name: (code: string) => string): string {
  let out = '';
  let at = 0;
  while (at < text.length) {
    if (text[at] !== '{') { out += text[at]; at++; continue; }
    let depth = 1;
    let end = at + 1;
    while (end < text.length && depth > 0) { if (text[end] === '{') depth++; if (text[end] === '}') depth--; end++; }
    out += name(text.slice(at + 1, end - 1));
    at = end;
  }
  return out;
}

/** A sentence (two words or more of its own), not a key, a path or a single label. */
const isSentence = (text: string) => {
  const words = text.replace(/\{\w+\}/g, '…').split(/[ ,;:]+/).filter(word => /[A-Za-z]/.test(word));
  if (/^metadata\./.test(text)) return false;
  return (words.length > 1 ? /[A-Za-z]{2}/.test(words[0] + words[1]) : text.includes('{') && /[A-Za-z]{4}/.test(words[0] ?? '')) && /[a-z]{2}/.test(text.replace(/\{\w+\}/g, ''));
};

/** The name of the function a statement is in: its own, or the constant it is kept in. */
function functionName(node: ts.Node): string {
  let up: ts.Node = node.parent;
  while (up && !ts.isFunctionLike(up)) up = up.parent;
  if (!up) return '';
  if ((ts.isFunctionDeclaration(up) || ts.isMethodDeclaration(up)) && up.name) return up.name.getText();
  return ts.isVariableDeclaration(up.parent) || ts.isPropertyAssignment(up.parent) ? up.parent.name.getText() : '';
}

/** What the history says was done: `{ action: 'x.saved', description: 'Saved the price list' }`, or the details of an audit record. */
function isHistoryLine(node: ts.PropertyAssignment): boolean {
  if (node.name.getText() !== 'description' || !ts.isObjectLiteralExpression(node.parent)) return false;
  if (node.parent.properties.some(row => row.name?.getText() === 'action')) return true;
  let up: ts.Node = node.parent.parent;
  if (ts.isPropertyAssignment(up) && up.name.getText() === 'details') return true;
  while (up && !ts.isFunctionLike(up) && !ts.isSourceFile(up)) {
    if (ts.isCallExpression(up) && /audit/i.test(up.expression.getText())) return true;
    up = up.parent;
  }
  return Boolean(up) && /audit/i.test(functionName(node));
}

/** The values of a table of words: `{ drafts: 'there are drafts', … }`. */
function wordsIn(node: ts.Expression, keep: (value: ts.Expression) => void): void {
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) wordsIn(node.expression, keep);
  else if (ts.isObjectLiteralExpression(node)) node.properties.forEach(row => { if (ts.isPropertyAssignment(row)) wordsIn(row.initializer, keep); });
  else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(row => wordsIn(row, keep));
  else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) keep(node.body);
  else keep(node);
}

/** The title and the message of a notice in the bell: `notify(db, { title, message })`. The server emails them too, so their rows are in `notices`. */
const isNotice = (node: ts.PropertyAssignment) => /^(title|message)$/.test(node.name.getText()) && ts.isObjectLiteralExpression(node.parent)
  && ['title', 'message'].every(name => (node.parent as ts.ObjectLiteralExpression).properties.some(row => row.name?.getText() === name));

export function serverSentencesIn(file: string, source: string, only?: 'notices'): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const keep = (node: ts.Expression) => {
    for (const way of ways(node)) {
      const sentence = bareSentence(namedPlaces(way));
      if (isSentence(sentence) && !FOR_THE_OPERATOR.test(sentence.replace(/\{\w+\}/g, ''))) found.add(sentence);
    }
  };
  /** The step a command offers next (`Record a payment`): two words are enough here. */
  const labels = (node: ts.Expression) => { if (ts.isStringLiteralLike(node) && / /.test(node.text)) found.add(bareSentence(node.text)); };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && isNotice(node)) keep(node.initializer);
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'CHECK' && node.initializer) keep(node.initializer);
    if (only) { ts.forEachChild(node, visit); return; }
    if (ts.isNewExpression(node) && /(Error|Refused|Refusal|Skip|^CR)$/.test(node.expression.getText())) node.arguments?.forEach(keep);
    if (ts.isCallExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText();
      const onValue = ts.isPropertyAccessExpression(node.expression) && /^(console|logger|log|Sentry)$/.test(node.expression.expression.getText());
      if (!onValue && (REFUSES.test(name) || (CHECKS.test(name) && ts.isPropertyAccessExpression(node.expression)))) node.arguments.forEach(keep);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'push' && GATHERS.test(node.expression.expression.getText().split('.').at(-1) ?? '')) node.arguments.forEach(keep);
    if (ts.isReturnStatement(node) && node.expression && GIVES.test(functionName(node))) keep(node.expression);
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body) && GIVES.test(functionName(node.body))) keep(node.body);
    if (ts.isVariableDeclaration(node) && node.initializer && TABLE.test(node.name.getText())) wordsIn(node.initializer, keep);
    if (ts.isPropertyAssignment(node) && isHistoryLine(node)) keep(node.initializer);
    if (ts.isPropertyAssignment(node) && node.name.getText() === 'label' && ts.isObjectLiteralExpression(node.parent) && node.parent.properties.some(row => row.name?.getText() === 'command')) labels(node.initializer);
    if (ts.isPropertyAssignment(node) && SAYS.test(node.name.getText())) keep(node.initializer);
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isStringLiteralLike(node.initializer) && /^[A-Z][A-Z_]+$/.test(node.name.getText()) && / /.test(node.initializer.text) && !/^\s*(select|insert|update|delete|with)\b/i.test(node.initializer.text)) keep(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...found];
}

/** Every sentence, with the files that say it. */
export function serverSentences(only?: 'notices'): Map<string, string[]> {
  // Shared file set: today's src/server plus every new area server/commands/routes and server.ts.
  // Put server.ts last and keep declarations in, as the old scan did (548 files on main 92162c6a8).
  const files = allServerFilesWithEntry(process.cwd(), { includeDeclarations: true })
    .sort((a, b) => (a === 'server.ts' ? 1 : b === 'server.ts' ? -1 : a < b ? -1 : a > b ? 1 : 0))
    .filter(file => file.endsWith('.ts') && !NOT_ON_A_SCREEN.test(file));
  const all = new Map<string, string[]>();
  for (const file of files) for (const sentence of serverSentencesIn(file, fs.readFileSync(file, 'utf8'), only)) all.set(sentence, [...(all.get(sentence) ?? []), file]);
  return all;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rows = new Set(['server-answers', 'notices'].flatMap(area => Object.values(JSON.parse(fs.readFileSync(`src/locales/en/${area}.json`, 'utf8')) as Record<string, string>)));
  const missing = [...serverSentences()].filter(([sentence]) => !rows.has(sentence));
  for (const [sentence, files] of missing) console.log(`${files[0]}\t${sentence}`);
  console.error(`${missing.length} sentences without a row`);
}
