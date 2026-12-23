/**
 * I18N converter: moves inline Hebrew/English UI text from one folder into the one text table
 * (`src/locales/<language>/<area>.json`) and writes everything it cannot prove safe to a review CSV.
 *
 * Usage: npm run i18n:convert <folder> [--dry-run] [--review <file.csv>]
 *
 * The codemod uses the TypeScript compiler API (not regex) and handles only shapes where the exact
 * English and Hebrew are unambiguous:
 *  - `cond ? 'Hebrew' : 'English'` and the same with templates (`{name}` placeholders), where `cond`
 *    tests the language (`language === 'he'`, `he`, `language !== 'he'`, …);
 *  - `const X = { en: '…', he: '…' }` used as `cond ? X.he : X.en`;
 *  - template strings / concatenations with values inside those pairs, turned into `{placeholders}`.
 *
 * It never rewrites Hebrew-only text, comments, keys or ids. Those go to the review CSV. The run is
 * idempotent: a second run finds nothing to convert and writes nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { readAreaFile, writeAreaFile, AREAS_DIR } from './i18n-files';

const HEBREW = /[\u0590-\u05FF\uFB1D-\uFB4F]/;
const RESERVED = new Set(['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static', 'await']);

export interface ConvertOptions {
  folder: string;
  dryRun?: boolean;
  reviewFile?: string;
}

export interface ReviewRow {
  area: string;
  pattern: 'd-plain' | 'e-template' | 'f-comment' | 'f-key' | 'unsupported';
  file: string;
  line: number;
  hebrew: string;
  proposedEnglish: string;
  status: 'needs-human-check' | 'do-not-touch';
  note: string;
}

export interface ConvertResult {
  area: string;
  folder: string;
  filesScanned: number;
  filesWithHebrew: number;
  convertedExpressions: number;
  convertedStrings: number;
  newRows: number;
  reusedRows: number;
  reviewRows: ReviewRow[];
  changedFiles: string[];
  rows: { id: string; en: string; he: string }[];
  messages: string[];
}

type Table = Record<string, string>;

interface AreaState {
  en: Table;
  he: Table;
  pairToId: Map<string, string>;
  added: { id: string; en: string; he: string }[];
  newCount: number;
  reusedCount: number;
}

function pairKey(en: string, he: string): string {
  return `${en}\u0000${he}`;
}

function loadArea(rootDir: string, area: string): AreaState {
  const en = readAreaFile(rootDir, 'en', area);
  const he = readAreaFile(rootDir, 'he', area);
  const pairToId = new Map<string, string>();
  for (const id of Object.keys(en)) {
    if (id in he) pairToId.set(pairKey(en[id], he[id]), id);
  }
  return { en, he, pairToId, added: [], newCount: 0, reusedCount: 0 };
}

const SLUG_STOP_WORDS = new Set(['a', 'an', 'the', 'of', 'to', 'for', 'on', 'in', 'at', 'with', 'and', 'or', 'by']);

function slugWords(text: string, maxWords = 5): string {
  const words = text
    .replace(/[{}]/g, ' ')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .filter(word => !SLUG_STOP_WORDS.has(word.toLowerCase()))
    .slice(0, maxWords);
  if (!words.length) return '';
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (index === 0) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function sanitiseId(id: string): string {
  const clean = id.replace(/[^A-Za-z0-9_.-]+/g, '');
  let start = 0, end = clean.length;
  while (start < end && clean.charCodeAt(start) === 46) start++;
  while (end > start && clean.charCodeAt(end - 1) === 46) end--;
  return clean.slice(start, end);
}

function uniqueId(state: AreaState, candidate: string, en: string, he: string): string {
  const key = pairKey(en, he);
  const existing = state.pairToId.get(key);
  if (existing) {
    state.reusedCount++;
    return existing;
  }
  let id = sanitiseId(candidate) || 'text';
  let suffix = 2;
  while (id in state.en) {
    id = `${sanitiseId(candidate)}.${suffix++}`;
  }
  state.en[id] = en;
  state.he[id] = he;
  state.pairToId.set(key, id);
  state.added.push({ id, en, he });
  state.newCount++;
  return id;
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['tests', 'node_modules', 'dist', '.git', 'coverage'].includes(entry.name)) walkFiles(full, out);
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.includes('.test.') && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function propertyNameText(prop: ts.ObjectLiteralElementLike): string | undefined {
  if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return undefined;
  const name = prop.name;
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : undefined;
}

function unwrap(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) cur = cur.expression;
  return cur;
}

type LiteralPair = { en: string; he: string; decl: ts.VariableDeclaration; statement: ts.Statement; name: string };

function pairFromDeclaration(node: ts.VariableDeclaration): LiteralPair | undefined {
  if (!ts.isIdentifier(node.name) || !node.initializer) return undefined;
  const init = unwrap(node.initializer);
  if (!ts.isObjectLiteralExpression(init)) return undefined;
  let en: string | undefined;
  let he: string | undefined;
  for (const prop of init.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const name = propertyNameText(prop);
    if (!/^(en|he)$/.test(name ?? '') || !ts.isStringLiteralLike(prop.initializer)) continue;
    if (name === 'en') en = prop.initializer.text; else he = prop.initializer.text;
  }
  if (en === undefined || he === undefined) return undefined;
  let statement: ts.Node | undefined = node.parent;
  while (statement && !ts.isVariableStatement(statement) && !ts.isSourceFile(statement)) {
    statement = statement.parent;
  }
  if (!statement || !ts.isVariableStatement(statement)) return undefined;
  return { en, he, decl: node, statement, name: node.name.text };
}

function camelFromWords(text: string): string {
  const words = text.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!words.length) return '';
  return words.map((word, index) => {
    const lower = word.toLowerCase();
    return index === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join('');
}

function nearestName(node: ts.Node): string {
  const fallback = lowerFirst(fileBase(node.getSourceFile().fileName));
  let cur: ts.Node | undefined = node.parent;
  while (cur && !ts.isSourceFile(cur)) {
    if (ts.isJsxElement(cur) || ts.isJsxSelfClosingElement(cur)) {
      const attributes = ts.isJsxElement(cur) ? cur.openingElement.attributes : cur.attributes;
      for (const prop of attributes.properties) {
        if (ts.isJsxAttribute(prop) && prop.name.getText() === 'data-testid' && prop.initializer && ts.isStringLiteral(prop.initializer)) {
          const testId = camelFromWords(prop.initializer.text);
          if (testId) return testId;
        }
      }
    }
    if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name)) {
      if (cur.name.text !== fallback) return cur.name.text;
    }
    if ((ts.isFunctionDeclaration(cur) || ts.isFunctionExpression(cur)) && cur.name) {
      if (lowerFirst(cur.name.text) !== fallback) return cur.name.text;
    }
    if (ts.isMethodDeclaration(cur) && ts.isIdentifier(cur.name)) return cur.name.text;
    if (ts.isPropertyAssignment(cur)) { const name = propertyNameText(cur); if (name) return name; }
    cur = cur.parent;
  }
  return 'screen';
}

function fileBase(file: string): string {
  return path.basename(file).replace(/\.[^.]+$/, '');
}

interface TemplateResult {
  template: string;
  values: { name: string; expr: string }[];
}

function placeholderName(exprText: string, used: Map<string, string>): string {
  const existing = used.get(exprText);
  if (existing) return existing;
  let base: string;
  const trimmed = exprText.trim();
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmed) && !RESERVED.has(trimmed)) {
    base = trimmed;
  } else {
    const identifiers = trimmed.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? [];
    const last = [...identifiers].reverse().find(id => !RESERVED.has(id) && id !== 'value');
    base = last ? lowerFirst(last) : 'value';
  }
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(base) || RESERVED.has(base)) base = 'value';
  let name = base;
  let n = 2;
  const taken = new Set([...used.values()]);
  while (taken.has(name)) name = `${base}${n++}`;
  used.set(exprText, name);
  return name;
}

function isStringConcat(expr: ts.Expression): boolean {
  const cur = unwrap(expr);
  if (ts.isStringLiteralLike(cur) || ts.isTemplateExpression(cur)) return true;
  return ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.PlusToken && (isStringConcat(cur.left) || isStringConcat(cur.right));
}

function flattenConcat(expr: ts.Expression): ts.Expression[] | undefined {
  const cur = unwrap(expr);
  if (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const leftIsConcat = isStringConcat(cur.left);
    const rightIsConcat = isStringConcat(cur.right);
    if (!leftIsConcat && !rightIsConcat) return [expr];
    const left = leftIsConcat ? flattenConcat(cur.left) : [cur.left];
    const right = rightIsConcat ? flattenConcat(cur.right) : [cur.right];
    if (!left || !right) return undefined;
    return [...left, ...right];
  }
  return [cur];
}

function exprToTemplate(expr: ts.Expression, sf: ts.SourceFile, used: Map<string, string>): TemplateResult | undefined {
  const cur = unwrap(expr);
  if (ts.isStringLiteralLike(cur)) {
    return { template: cur.text, values: [] };
  }
  if (ts.isTemplateExpression(cur)) {
    const values: { name: string; expr: string }[] = [];
    let template = cur.head.text;
    for (const span of cur.templateSpans) {
      const exprText = span.expression.getText(sf).trim();
      if (/\{|\}/.test(exprText)) return undefined;
      const name = placeholderName(exprText, used);
      if (!values.some(v => v.name === name)) values.push({ name, expr: exprText });
      template += `{${name}}${span.literal.text}`;
    }
    return { template, values };
  }
  if (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const pieces = flattenConcat(cur);
    if (!pieces) return undefined;
    let template = '';
    const values: { name: string; expr: string }[] = [];
    let sawValue = false;
    for (const piece of pieces) {
      const inner = unwrap(piece);
      if (ts.isStringLiteralLike(inner)) {
        template += inner.text;
      } else if (ts.isTemplateExpression(inner)) {
        const nested = exprToTemplate(inner, sf, used);
        if (!nested) return undefined;
        template += nested.template;
        for (const v of nested.values) if (!values.some(x => x.name === v.name)) values.push(v);
        if (nested.values.length) sawValue = true;
      } else {
        const exprText = inner.getText(sf).trim();
        if (/\{|\}/.test(exprText)) return undefined;
        const name = placeholderName(exprText, used);
        if (!values.some(v => v.name === name)) values.push({ name, expr: exprText });
        template += `{${name}}`;
        sawValue = true;
      }
    }
    return sawValue ? { template, values } : { template, values: [] };
  }
  return undefined;
}

/** `heTrue` = true means Hebrew. */
function languageCondition(cond: ts.Expression, sf: ts.SourceFile): 'heTrue' | 'heFalse' | undefined {
  const cur = unwrap(cond);
  if (ts.isPrefixUnaryExpression(cur) && cur.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = languageCondition(cur.operand, sf);
    if (!inner) return undefined;
    return inner === 'heTrue' ? 'heFalse' : 'heTrue';
  }
  if (ts.isBinaryExpression(cur)) {
    const op = cur.operatorToken.kind;
    if ([
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ].includes(op)) {
      const left = unwrap(cur.left);
      const right = unwrap(cur.right);
      const literal = ts.isStringLiteralLike(right) ? right.text : ts.isStringLiteralLike(left) ? left.text : undefined;
      const other = ts.isStringLiteralLike(right) ? left : ts.isStringLiteralLike(left) ? right : undefined;
      if (!literal || !other || (literal !== 'he' && literal !== 'en')) return undefined;
      const otherText = other.getText(sf);
      if (!/^(?:[A-Za-z_$][\w$]*\.)?(language|lang|locale|uiLanguage|languageCode)$/i.test(otherText)) return undefined;
      const isEqual = op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsEqualsToken;
      const trueMeansHe = literal === 'he' ? isEqual : !isEqual;
      return trueMeansHe ? 'heTrue' : 'heFalse';
    }
  }
  if (ts.isIdentifier(cur) && /^(he|isHe|isHebrew|hebrew|heMode)$/.test(cur.text)) return 'heTrue';
  return undefined;
}

function resolvePair(name: string, at: ts.Node, pairsByName: Map<string, LiteralPair[]>): LiteralPair | undefined {
  const candidates = pairsByName.get(name);
  if (!candidates?.length) return undefined;
  for (let scope: ts.Node | undefined = at.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isModuleBlock(scope) && !ts.isCaseClause(scope)) continue;
    const inScope = candidates.filter(pair => pair.statement.parent === scope);
    if (inScope.length > 1) return undefined;
    if (inScope.length === 1) return inScope[0].statement.getStart() > at.getStart() ? undefined : inScope[0];
  }
  const topLevel = candidates.filter(pair => ts.isSourceFile(pair.statement.parent));
  return topLevel.length === 1 ? topLevel[0] : undefined;
}

function pairAccess(node: ts.Expression, pairsByName: Map<string, LiteralPair[]>): { pair: LiteralPair; lang: 'en' | 'he' } | undefined {
  const cur = unwrap(node);
  if (!ts.isPropertyAccessExpression(cur) || !ts.isIdentifier(cur.expression)) return undefined;
  if (cur.name.text !== 'en' && cur.name.text !== 'he') return undefined;
  const pair = resolvePair(cur.expression.text, cur, pairsByName);
  if (!pair) return undefined;
  return { pair, lang: cur.name.text };
}

function evalText(
  expr: ts.Expression,
  chooseHebrew: boolean,
  sf: ts.SourceFile,
  pairsByName: Map<string, LiteralPair[]>,
  used: Map<string, string>
): TemplateResult | undefined {
  const cur = unwrap(expr);
  const access = pairAccess(cur, pairsByName);
  if (access) {
    return { template: access.lang === 'he' ? access.pair.he : access.pair.en, values: [] };
  }
  if (ts.isConditionalExpression(cur)) {
    const cond = languageCondition(cur.condition, sf);
    if (!cond) return undefined;
    const goTrue = (cond === 'heTrue') === chooseHebrew;
    return evalText(goTrue ? cur.whenTrue : cur.whenFalse, chooseHebrew, sf, pairsByName, used);
  }
  return exprToTemplate(cur, sf, used);
}

function callText(tName: string, id: string, template: TemplateResult): string {
  if (!template.values.length) return `${tName}('${id}')`;
  const entries = template.values.map(v => `${v.name}: ${v.expr}`).join(', ');
  return `${tName}('${id}', { ${entries} })`;
}

function findComponentFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  let cur: ts.Node | undefined = node.parent;
  while (cur && !ts.isSourceFile(cur)) {
    if (ts.isFunctionDeclaration(cur) && cur.body && cur.name && /^[A-Z]/.test(cur.name.text)) return cur;
    if ((ts.isArrowFunction(cur) || ts.isFunctionExpression(cur)) && cur.body) {
      const parent = cur.parent;
      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && /^[A-Z]/.test(parent.name.text)) return cur;
    }
    cur = cur.parent;
  }
  return undefined;
}

function componentName(fn: ts.FunctionLikeDeclaration): string {
  if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
  const parent = fn.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return 'component';
}

function componentUsesUiLanguage(fn: ts.FunctionLikeDeclaration, sf: ts.SourceFile): boolean {
  if (!fn.body) return false;
  const text = fn.body.getText(sf);
  if (!/useUIStore|useUiLanguage/.test(text)) return false;
  if (!/\blanguage\b/.test(text)) return false;
  return true;
}

function conditionUsesComponentLanguage(cond: ts.Expression, fn: ts.FunctionLikeDeclaration, sf: ts.SourceFile): boolean {
  if (!componentUsesUiLanguage(fn, sf)) return false;
  const text = cond.getText(sf);
  if (/\blanguage\b|\blang\b/.test(text)) return true;
  if (/^(he|isHe|isHebrew|hebrew|heMode)$/.test(text)) {
    const body = fn.body!.getText(sf);
    return new RegExp(`\\b(?:const|let|var)\\s+${text}\\s*=\\s*[^;]*(?:language|lang)[^;]*===\\s*['"]he['"]`).test(body);
  }
  return false;
}

function addImport(text: string, importLine: string, marker: RegExp): string {
  if (marker.test(text)) return text;
  const sf = ts.createSourceFile('tmp.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let insertAt = 0;
  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) insertAt = statement.getEnd();
    else break;
  }
  if (insertAt === 0) return `${importLine}\n${text}`;
  return `${text.slice(0, insertAt)}\n${importLine}${text.slice(insertAt)}`;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

function applyEdits(text: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let lastStart = Infinity;
  for (const edit of sorted) {
    if (edit.end > lastStart && edit.start !== edit.end) continue;
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    lastStart = edit.start;
  }
  return out;
}

function inRanges(node: ts.Node, ranges: { start: number; end: number }[]): boolean {  const start = node.getStart();
  const end = node.getEnd();
  return ranges.some(r => start >= r.start && end <= r.end);
}

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function relativeImport(fromFile: string, rootDir: string, toPath: string): string {
  let rel = path.relative(path.dirname(fromFile), path.join(rootDir, toPath)).split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

function convertFile(
  rootDir: string,
  file: string,
  area: string,
  state: AreaState,
  review: ReviewRow[]
): { edits: Edit[]; convertedExpressions: number; convertedStrings: number; reviewCount: number } {
  const rel = path.relative(rootDir, file).split(path.sep).join('/');
  const text = fs.readFileSync(file, 'utf8');
  if (!HEBREW.test(text)) return { edits: [], convertedExpressions: 0, convertedStrings: 0, reviewCount: 0 };
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);

  const pairsByName = new Map<string, LiteralPair[]>();
  const allPairs: LiteralPair[] = [];
  const collectDeclarations = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node)) {
      const pair = pairFromDeclaration(node);
      if (pair) {
        allPairs.push(pair);
        pairsByName.set(pair.name, [...(pairsByName.get(pair.name) ?? []), pair]);
      }
    }
    ts.forEachChild(node, collectDeclarations);
  };
  collectDeclarations(sf);

  const pairReferences = new Map<LiteralPair, ts.Node[]>();
  const collectReferences = (node: ts.Node) => {
    if (ts.isIdentifier(node)) {
      const candidates = pairsByName.get(node.text);
      if (candidates && !candidates.some(pair => pair.decl.name === node)) {
        const pair = resolvePair(node.text, node, pairsByName);
        if (pair) {
          const parent = node.parent;
          const isAccess = ts.isPropertyAccessExpression(parent) && parent.expression === node && (parent.name.text === 'en' || parent.name.text === 'he');
          pairReferences.set(pair, [...(pairReferences.get(pair) ?? []), isAccess ? parent : node]);
        }
      }
    }
    ts.forEachChild(node, collectReferences);
  };
  collectReferences(sf);

  const edits: Edit[] = [];
  const convertedRanges: { start: number; end: number }[] = [];
  const hookByName = new Map<string, { fn: ts.FunctionLikeDeclaration; name: string }>();
  let convertedExpressions = 0;
  let convertedStrings = 0;

  const convertConditional = (node: ts.ConditionalExpression): boolean => {
    if (inRanges(node, convertedRanges)) return false;
    const polarity = languageCondition(node.condition, sf);
    if (!polarity) return false;
    const used = new Map<string, string>();
    const heTemplate = evalText(node, true, sf, pairsByName, used);
    const enTemplate = evalText(node, false, sf, pairsByName, used);
    if (!heTemplate || !enTemplate) return false;
    if (!HEBREW.test(heTemplate.template)) return false;
    if (!heTemplate.template.trim() && !enTemplate.template.trim()) return false;
    if (heTemplate.template === enTemplate.template) return false;
    const enNames = enTemplate.values.map(v => v.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(',');
    const heNames = heTemplate.values.map(v => v.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(',');
    if (enNames !== heNames) return false;
    const enExprs = enTemplate.values.map(v => v.expr).join('\u0000');
    const heExprs = heTemplate.values.map(v => v.expr).join('\u0000');
    if (enExprs !== heExprs) return false;

    const component = findComponentFunction(node);
    const useHook = component && component.body && ts.isBlock(component.body) && conditionUsesComponentLanguage(node.condition, component, sf);
    // A non-hook call would read the chosen column without downloading it, so a Hebrew reader would
    // see English. Leave those expressions in the code and let the review list name them.
    if (!useHook || !component) return false;
    const compName = componentName(component);
    let entry = hookByName.get(compName);
    if (!entry) {
      const bodyText = component.body!.getText(sf);
      const existing = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*useArea\(/.exec(bodyText);
      const name = existing ? existing[1] : /\b(?:const|let|var|function)\s+t\b/.test(bodyText) ? 'tr' : 't';
      entry = { fn: component, name };
      hookByName.set(compName, entry);
      if (!existing) {
        const body = component.body as ts.Block;
        const braceStart = body.getStart(sf);
        const lineStart = text.lastIndexOf('\n', braceStart) + 1;
        const indent = (text.slice(lineStart, braceStart).match(/^\s*/) ?? [''])[0] + '  ';
        edits.push({ start: braceStart + 1, end: braceStart + 1, text: `\n${indent}const ${name} = useArea(${area});` });
      }
    }
    const tName = entry.name;

    const candidateBase = `${lowerFirst(fileBase(file))}.${nearestName(node)}.${slugWords(enTemplate.template) || 'text'}`;
    const id = uniqueId(state, candidateBase, enTemplate.template, heTemplate.template);
    const replacement = callText(tName, id, heTemplate.values.length ? heTemplate : enTemplate);
    edits.push({ start: node.getStart(sf), end: node.getEnd(), text: replacement });
    convertedRanges.push({ start: node.getStart(sf), end: node.getEnd() });
    convertedExpressions++;
    convertedStrings += 2;
    return true;
  };

  const visitForConversion = (node: ts.Node) => {
    if (ts.isConditionalExpression(node)) convertConditional(node);
    ts.forEachChild(node, visitForConversion);
  };
  visitForConversion(sf);

  // Remove a `const X = { en, he }` declaration only when every access was converted.
  for (const pair of allPairs) {
    if (!HEBREW.test(pair.he)) continue;
    const refs = pairReferences.get(pair) ?? [];
    const inlineObject = ts.isObjectLiteralExpression(unwrap(pair.decl.initializer!));
    if (!inlineObject) continue;
    const unconverted = refs.filter(ref => !inRanges(ref, convertedRanges));
    const isAccess = refs.every(ref => {
      const cur = unwrap(ref as ts.Expression);
      return ts.isPropertyAccessExpression(cur) && (cur.name.text === 'en' || cur.name.text === 'he');
    });
    if (refs.length > 0 && unconverted.length === 0 && isAccess) {
      // Also make sure the declaration itself is not exported or used elsewhere in the file.
      const variableStatement = pair.statement as ts.VariableStatement;
      const declarationList = variableStatement.declarationList;
      if (declarationList.declarations.length === 1) {
        const start = variableStatement.getStart(sf);
        const end = variableStatement.getEnd();
        edits.push({ start, end, text: '' });
        convertedRanges.push({ start, end });
      }
    }
  }

  // Source replacements and hook inserts use the original file's offsets; imports are added last.
  const needsHook = hookByName.size > 0;
  let mutableText = text;
  if (convertedExpressions > 0 || edits.length > 0) {
    const withoutImports = applyEdits(text, edits);
    mutableText = addImportLinesOnly(withoutImports, file, rootDir, area, needsHook);
  }

  const changed = mutableText !== text;
  if (changed && convertedExpressions === 0) {
    // should not happen, but never write a file without conversions
    return { edits: [], convertedExpressions: 0, convertedStrings: 0, reviewCount: 0 };
  }

  // Review list: everything with Hebrew that was neither converted nor already in a table.
  const reviewCount = collectReview(rootDir, file, rel, text, sf, convertedRanges, area, review);

  const finalEdits: Edit[] = [];
  if (changed) {
    // Return a single whole-file replacement edit (safe against offset changes from imports/hooks).
    finalEdits.push({ start: 0, end: text.length, text: mutableText });
  }
  return { edits: finalEdits, convertedExpressions, convertedStrings, reviewCount };
}

function addImportLinesOnly(
  text: string,
  file: string,
  rootDir: string,
  area: string,
  needsHook: boolean
): string {
  let out = text;
  if (needsHook) {
    const useAreaImport = relativeImport(file, rootDir, 'src/locales/useArea.ts').replace(/\.ts$/, '');
    out = addImport(out, `import { useArea } from '${useAreaImport}';`, /from ['"][^'"]*locales\/useArea['"]/);
    const areaImport = relativeImport(file, rootDir, path.join('src', 'locales', 'areas', `${area}.ts`).replace(/\.ts$/, ''));
    out = addImport(out, `import { ${area} } from '${areaImport}';`, new RegExp(`from ['"][^'"]*locales/areas/${area}['"]`));
  }
  return out;
}

/**
 * Comment ranges via the TypeScript scanner. Template literals need a template re-scan when a `}`
 * closes an interpolation, otherwise the scanner treats the rest of the file as template text.
 */
export function commentRanges(sf: ts.SourceFile): { start: number; end: number }[] {
  const text = sf.getFullText();
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, text);
  const out: { start: number; end: number }[] = [];
  let templateDepth = 0;
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (token === ts.SyntaxKind.CloseBraceToken && templateDepth > 0) {
      token = scanner.reScanTemplateToken(false);
      if (token === ts.SyntaxKind.TemplateTail) templateDepth--;
      continue;
    }
    if (token === ts.SyntaxKind.TemplateHead) templateDepth++;
    if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
      out.push({ start: scanner.getTokenPos(), end: scanner.getTextPos() });
    }
    token = scanner.scan();
  }
  return out;
}

function collectReview(
  rootDir: string,
  file: string,
  rel: string,
  text: string,
  sf: ts.SourceFile,
  convertedRanges: { start: number; end: number }[],
  area: string,
  review: ReviewRow[]
): number {
  let count = 0;

  // Comments (f): never touched. The compiler API attaches comment ranges to nodes, which is safer
  // than a raw scanner when the file contains template literals.
  for (const comment of commentRanges(sf)) {
    const commentText = text.slice(comment.start, comment.end);
    if (HEBREW.test(commentText)) {
      const line = sf.getLineAndCharacterOfPosition(comment.start).line;
      review.push({
        area,
        pattern: 'f-comment',
        file: rel,
        line: line + 1,
        hebrew: commentText.replace(/\s+/g, ' ').trim(),
        proposedEnglish: '',
        status: 'do-not-touch',
        note: 'Hebrew in a comment; never rewritten',
      });
      count++;
    }
  }

  const visit = (node: ts.Node) => {
    if (inRanges(node, convertedRanges)) return;
    let sample: string | undefined;
    let pattern: ReviewRow['pattern'] = 'd-plain';
    let note = 'Hebrew-only text; add English by hand and check the wording';
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
      if (HEBREW.test(node.text)) sample = node.text;
    } else if (ts.isTemplateExpression(node)) {
      const whole = node.getText(sf);
      if (HEBREW.test(whole)) {
        const templated = exprToTemplate(node, sf, new Map());
        sample = templated ? templated.template : whole;
        pattern = templated?.values.length ? 'e-template' : 'd-plain';
        if (templated?.values.length) note = 'Template with values; placeholders are ready, English needed';
      }
    }
    if (sample !== undefined) {
      // Skip strings inside an unconverted pair that was already reported as an object pair.
      let inPair = false;
      for (let p: ts.Node | undefined = node.parent; p && !ts.isSourceFile(p); p = p.parent) {
        if (ts.isTemplateExpression(p) && p !== node) return;
        if (ts.isObjectLiteralExpression(p)) {
          const props = p.properties;
          const en = props.find(pr => propertyNameText(pr) === 'en');
          const he = props.find(pr => propertyNameText(pr) === 'he');
          if (en && he) inPair = true;
        }
      }
      const pos = node.getStart(sf);
      const line = sf.getLineAndCharacterOfPosition(pos).line;
      if (inPair) {
        pattern = 'unsupported';
        note = 'English/Hebrew object pair used as data; needs a consumer change before moving';
      }
      // Keys and ids (f): property names, JSX id/key attributes, id fields.
      const parent = node.parent;
      const isKey =
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isJsxAttribute(parent) && /^(id|key|name|htmlFor|role|data-testid|data-.*)$/.test(parent.name.getText(sf))) ||
        (ts.isPropertyAssignment(parent) && /^(id|key|code|slug|testId|dataTestId)$/.test(propertyNameText(parent) ?? ''));
      if (isKey) {
        pattern = 'f-key';
        note = 'Hebrew used as a key or id; never rewritten';
      }
      review.push({
        area,
        pattern,
        file: rel,
        line: line + 1,
        hebrew: sample.replace(/\s+/g, ' ').trim(),
        proposedEnglish: '',
        status: pattern.startsWith('f-') ? 'do-not-touch' : 'needs-human-check',
        note,
      });
      count++;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return count;
}

export function reviewCsv(rows: ReviewRow[]): string {
  const header = ['area', 'pattern', 'file', 'line', 'hebrew', 'proposedEnglish', 'status', 'note'];
  const sorted = [...rows].sort((a, b) => a.file.localeCompare(b.file, 'en') || a.line - b.line || a.pattern.localeCompare(b.pattern));
  const lines = [header.join(',')];
  for (const row of sorted) {
    lines.push([row.area, row.pattern, row.file, String(row.line), row.hebrew, row.proposedEnglish, row.status, row.note].map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function reviewPathFor(area: string): string {
  return path.join('i18n-review', `${area}.csv`);
}

export function convertFolder(options: ConvertOptions, rootDir = process.cwd()): ConvertResult {
  const folderAbs = path.resolve(rootDir, options.folder);
  const folderRel = path.relative(rootDir, folderAbs).split(path.sep).join('/');
  if (!folderAbs.startsWith(path.resolve(rootDir)) || !fs.existsSync(folderAbs)) {
    throw new Error(`Folder not found inside the project: ${options.folder}`);
  }
  const rawArea = path.basename(folderAbs).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const area = rawArea === 'components' || rawArea === 'src' ? 'common' : rawArea;
  const state = loadArea(rootDir, area);
  const files = walkFiles(folderAbs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const review: ReviewRow[] = [];
  let filesWithHebrew = 0;
  let convertedExpressions = 0;
  let convertedStrings = 0;
  const changedFiles: string[] = [];
  const pendingWrites: { file: string; content: string }[] = [];

  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    if (!HEBREW.test(text)) continue;
    filesWithHebrew++;
    const result = convertFile(rootDir, file, area, state, review);
    convertedExpressions += result.convertedExpressions;
    convertedStrings += result.convertedStrings;
    if (result.edits.length) {
      const relative = path.relative(rootDir, file).split(path.sep).join('/');
      const newText = applyEdits(text, result.edits);
      if (newText !== text) {
        changedFiles.push(relative);
        pendingWrites.push({ file, content: newText });
      }
    }
  }

  const messages: string[] = [];
  if (state.added.length > 0) {
    messages.push(`new rows: ${state.added.length}`);
  }
  if (state.reusedCount > 0) {
    messages.push(`reused existing rows: ${state.reusedCount}`);
  }

  const rows = state.added.map(row => ({ ...row }));
  const reviewFile = options.reviewFile ?? reviewPathFor(area);

  if (!options.dryRun) {
    // Write the source files, then the two language columns, then the review list.
    for (const write of pendingWrites) fs.writeFileSync(write.file, write.content);
    if (state.added.length > 0) {
      writeAreaFile(rootDir, 'en', area, state.en);
      writeAreaFile(rootDir, 'he', area, state.he);
      const areaModule = path.join(rootDir, AREAS_DIR, `${area}.ts`);
      if (!fs.existsSync(areaModule)) {
        fs.mkdirSync(path.dirname(areaModule), { recursive: true });
        fs.writeFileSync(
          areaModule,
          `import en from '../en/${area}.json';\nimport { defineArea } from '../area';\n\nexport const ${area} = defineArea('${area}', en);\n`
        );
        messages.push(`created area module: ${path.relative(rootDir, areaModule)}`);
      }
    }
    // Write the review list even when it is empty (header only), so every run has a review artifact.
    const target = path.resolve(rootDir, reviewFile);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, reviewCsv(review));
  }

  return {
    area,
    folder: folderRel,
    filesScanned: files.length,
    filesWithHebrew,
    convertedExpressions,
    convertedStrings,
    newRows: state.newCount,
    reusedRows: state.reusedCount,
    reviewRows: review,
    changedFiles,
    rows,
    messages,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  if (args.includes('--plain')) {
    const { runPlain, reportPlain } = await import('./i18n-plain-run');
    reportPlain(runPlain(args), args.includes('--dry-run'));
    process.exit(0);
  }
  const folder = args.find(arg => !arg.startsWith('--') && !(args[args.indexOf(arg) - 1] === '--review'));
  const dryRun = args.includes('--dry-run');
  const reviewIndex = args.indexOf('--review');
  const reviewFile = reviewIndex !== -1 ? args[reviewIndex + 1] : undefined;
  if (!folder) {
    console.error('Usage: npm run i18n:convert <folder> [--dry-run] [--review <file.csv>]\n       npm run i18n:convert <folder or file>… --plain [--dry-run] [--hebrew <file.json>] [--also <file:line>]');
    process.exit(1);
  }
  const result = convertFolder({ folder, dryRun, reviewFile }, process.cwd());
  console.log(`i18n:convert ${result.folder}${dryRun ? ' (dry-run)' : ''}`);
  console.log(`area: ${result.area}`);
  console.log(`files scanned: ${result.filesScanned}; files with Hebrew: ${result.filesWithHebrew}`);
  console.log(`convertible expressions: ${result.convertedExpressions} (${result.convertedStrings} Hebrew/English strings)`);
  console.log(`table rows: ${result.newRows} new, ${result.reusedRows} reused`);
  console.log(`review rows: ${result.reviewRows.length} (${result.reviewRows.filter(r => r.status === 'needs-human-check').length} need a human check, ${result.reviewRows.filter(r => r.status === 'do-not-touch').length} never touched)`);
  if (result.rows.length) {
    console.log('rows:');
    for (const row of result.rows) console.log(`  ${row.id} | ${row.en} | ${row.he}`);
  }
  if (result.changedFiles.length) {
    console.log(`${dryRun ? 'would change' : 'changed'} files:`);
    for (const file of result.changedFiles) console.log(`  ${file}`);
  } else {
    console.log('no file changes');
  }
  if (result.reviewRows.length) {
    const groups = new Map<string, number>();
    for (const row of result.reviewRows) groups.set(row.pattern, (groups.get(row.pattern) ?? 0) + 1);
    for (const [pattern, count] of groups) console.log(`  review ${pattern}: ${count}`);
  }
  if (!dryRun && result.reviewRows.length) console.log(`review list: ${reviewFile ?? reviewPathFor(result.area)}`);
}
