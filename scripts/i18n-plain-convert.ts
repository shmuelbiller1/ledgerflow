/**
 * Moves the plain English of a folder's screens into the text table (`npm run i18n:convert <folder> --plain`).
 *
 * What it does with each place `scripts/i18n-plain-scan.ts` finds:
 *  - a whole sentence becomes one row, with `{places}` for its values. A choice inside a sentence
 *    (`{n} bill{n === 1 ? '' : 's'}`) becomes one row per form, picked by the same condition, so a language
 *    never has to build a sentence from pieces;
 *  - text broken by a bold word, a link or an amount stays one row, filled by `fillNodes`;
 *  - inside a component the row is read with `useArea(<area>)`; in an event handler, an effect or a helper
 *    function with `<area>.t(…)`, which reads the language when it runs; a label in a list written outside every
 *    function becomes a getter, so it is read when the screen draws, not when the file loads;
 *  - `<option>Paid</option>` keeps its English as its `value`, because the browser submits the text otherwise.
 *
 * What it refuses, and lists instead: a text with no Hebrew in the translations file, a property that could be a
 * stored value, a list it cannot make lazy. Nothing listed is changed.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { AREAS_DIR, readAreaFile, writeAreaFile } from './i18n-files';
import { isEnglishText, isNotText, isStringish, plainSpots, readNotText, spotText, type NotText, type PlainSpot } from './i18n-plain-scan';

export interface PlainOptions {
  rootDir: string;
  files: string[];
  /** which area a file's rows live in */
  areaFor: (file: string) => string;
  /** English → Hebrew; a key `<area>::<English>` wins over the bare English */
  hebrew: ReadonlyMap<string, string>;
  /** places a person has said are shown, not stored: `file:line`, or `file:line=text` for one text the scanner does not list */
  also?: ReadonlySet<string>;
  /** English a person has said is data: every place that writes it stays as it is */
  leave?: ReadonlySet<string>;
  dryRun?: boolean;
  program?: ts.Program;
}

export interface PlainListed { file: string; line: number; text: string; why: string }
export interface PlainResult {
  changed: string[];
  rows: { area: string; id: string; en: string; he: string }[];
  missingHebrew: { area: string; en: string; file: string }[];
  listed: PlainListed[];
}

type Part =
  | { kind: 'text'; text: string }
  | { kind: 'value'; code: string; name: string; node: boolean; source: string }
  | { kind: 'choice'; cond: string; yes: Part[]; no: Part[] };

interface Edit { start: number; end: number; text: string }

const INLINE_TAGS = new Set(['strong', 'b', 'em', 'i', 'code', 'kbd', 'bdi', 'a', 'span', 'sub', 'sup', 'abbr', 'time', 'Money', 'mark', 'small', 'u', 'button', 'Link', 'HelpTerm']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', times: '×', middot: '·', bull: '•', rarr: '→', larr: '←', copy: '©', reg: '®', trade: '™', le: '≤', ge: '≥', ne: '≠', minus: '−', plusmn: '±', check: '✓', euro: '€', pound: '£', deg: '°' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (/^#x/i.test(name)) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    if (!(name in ENTITIES)) throw new Error(`unknown entity ${whole}`);
    return ENTITIES[name];
  });
}

/** What React draws for the text between two tags: lines are trimmed and joined with one space. */
export function cookJsxText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  const kept = lines
    .map((line, index) => {
      let out = line.replace(/\t/g, ' ');
      if (index > 0) out = out.replace(/^ +/, '');
      if (index < lines.length - 1) out = out.trimEnd();
      return out;
    })
    .filter(line => line !== '');
  return decodeEntities(kept.join(' '));
}

const STOP = new Set(['a', 'an', 'the', 'of', 'to', 'for', 'on', 'in', 'at', 'with', 'and', 'or', 'by', 'is', 'are', 'this', 'that', 'it']);

function slug(text: string): string {
  const all = text.replace(/\{\w+\}/g, ' ').replace(/['’]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const kept = all.filter(word => !STOP.has(word.toLowerCase()));
  const words = (kept.length ? kept : all).slice(0, 5).map(word => word.toLowerCase());
  return words.map((word, index) => (index ? word[0].toUpperCase() + word.slice(1) : word)).join('') || 'text';
}

const camel = (text: string) => text.split(/[^A-Za-z0-9]+/).filter(Boolean).map((word, index) => (index ? word[0].toUpperCase() + word.slice(1) : word[0].toLowerCase() + word.slice(1))).join('');

const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

const MONEY_CALL = /^(formatCurrency|money|fmt|formatMoney|formatCents|usd|amount|cents|show|currencyText|formatAmount|formatInCurrency|fmtMoney)$/;
const DATE_CALL = /^(formatDate|formatDateTime|format|fmtDate|dateText|formatLocalDate|formatTimestamp|toLocaleDateString)$/;

/** A name a translator understands: `amount`, `date`, `count`, or the last word of the value. */
function valueName(expr: ts.Expression, sf: ts.SourceFile): string {
  let cur: ts.Expression = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur) || ts.isAsExpression(cur)) { cur = cur.expression; continue; }
    if (ts.isBinaryExpression(cur) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(cur.operatorToken.kind)) { cur = cur.left; continue; }
    if (ts.isConditionalExpression(cur)) { cur = ts.isStringLiteralLike(cur.whenTrue) ? cur.whenFalse : cur.whenTrue; continue; }
    if (ts.isElementAccessExpression(cur)) { cur = cur.expression; continue; }
    break;
  }
  const clean = (name: string) => {
    if (/^BRAND/.test(name)) return 'product';
    if (/^[A-Z0-9_]+$/.test(name)) return camel(name.toLowerCase());
    const base = name.replace(/(Cents|Minor)$/, '').replace(/[^A-Za-z0-9]/g, '');
    return /^[A-Za-z]/.test(base) ? base[0].toLowerCase() + base.slice(1) : 'value';
  };
  if (ts.isCallExpression(cur)) {
    const callee = ts.isPropertyAccessExpression(cur.expression) ? cur.expression.name.text : cur.expression.getText(sf);
    if (MONEY_CALL.test(callee) || (ts.isCallExpression(cur.expression) && /money|currency/i.test(callee))) return 'amount';
    if (DATE_CALL.test(callee)) return 'date';
    if (['toLocaleString', 'toFixed', 'trim', 'toLowerCase', 'toUpperCase', 'slice', 'join', 'replace', 'toString', 'map', 'substring', 'charAt'].includes(callee) && ts.isPropertyAccessExpression(cur.expression)) return valueName(cur.expression.expression, sf);
    const first = cur.arguments[0];
    if (['String', 'Math', 'Number', 'round', 'abs', 'formatNumber', 'formatDecimal', 'formatPercent', 'formatQuantity'].includes(callee) && first) return valueName(first, sf);
    return clean(callee.replace(/^(get|format|render|to)(?=[A-Z])/, ''));
  }
  if (ts.isPropertyAccessExpression(cur)) {
    if (cur.name.text === 'length' || cur.name.text === 'size') return 'count';
    if (cur.name.text === 'message' && /^(e|err|error)$/i.test(cur.expression.getText(sf))) return 'reason';
    return clean(cur.name.text);
  }
  if (ts.isIdentifier(cur)) return clean(cur.text);
  if (ts.isJsxElement(cur) || ts.isJsxSelfClosingElement(cur)) {
    const tag = ts.isJsxElement(cur) ? cur.openingElement.tagName.getText(sf) : cur.tagName.getText(sf);
    if (tag === 'Money') return 'amount';
    if (tag === 'a' || tag === 'Link' || tag === 'button') return 'link';
    if (ts.isJsxElement(cur)) {
      const only = cur.children.filter(child => !(ts.isJsxText(child) && !child.text.trim()));
      if (only.length === 1 && ts.isJsxExpression(only[0]) && only[0].expression) return valueName(only[0].expression, sf);
      if (only.length === 1 && ts.isJsxText(only[0])) return slug(only[0].text).slice(0, 24);
    }
    return 'part';
  }
  if (ts.isBinaryExpression(cur)) return ts.isIdentifier(cur.left) || ts.isPropertyAccessExpression(cur.left) ? valueName(cur.left, sf) : 'value';
  return 'value';
}

const RESERVED = /^(new|class|default|delete|for|if|in|return|switch|this|var|void|with|function|import|export|case|do|else|enum|null|true|false|try|catch|while|let|const|static|yield|await|typeof|instanceof|break|continue|super|throw|finally|debugger|extends)$/;

class AreaRows {
  readonly en: Record<string, string>;
  readonly he: Record<string, string>;
  readonly byEnglish = new Map<string, string>();
  readonly exportName: string;
  added = 0;
  constructor(readonly rootDir: string, readonly name: string) {
    this.en = readAreaFile(rootDir, 'en', name);
    this.he = readAreaFile(rootDir, 'he', name);
    for (const [id, text] of Object.entries(this.en)) if (!this.byEnglish.has(text)) this.byEnglish.set(text, id);
    const modulePath = path.join(rootDir, AREAS_DIR, `${name}.ts`);
    const source = fs.existsSync(modulePath) ? fs.readFileSync(modulePath, 'utf8') : '';
    this.exportName = /export const (\w+) = defineArea/.exec(source)?.[1] ?? `${camel(name.replace(/-words$/, ''))}Words`;
  }
  id(prefix: string, en: string, he: string): string {
    const existing = this.byEnglish.get(en);
    if (existing && (this.he[existing] === he || !he)) return existing;
    const base = `${prefix}.${slug(en)}`;
    let id = base;
    for (let n = 2; id in this.en; n++) id = `${base}${n}`;
    this.en[id] = en;
    this.he[id] = he;
    if (!existing) this.byEnglish.set(en, id);
    this.added++;
    return id;
  }
  write(): void {
    writeAreaFile(this.rootDir, 'en', this.name, this.en);
    writeAreaFile(this.rootDir, 'he', this.name, this.he);
    const modulePath = path.join(this.rootDir, AREAS_DIR, `${this.name}.ts`);
    if (!fs.existsSync(modulePath)) {
      fs.writeFileSync(modulePath, `import en from '../en/${this.name}.json' with { type: 'json' };\nimport { defineArea } from '../area';\n\nexport const ${this.exportName} = defineArea('${this.name}', en);\n`);
    }
  }
}

type FunctionNode = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;

/** The name a function is known by: its own, its variable's, or the variable of the `memo(…)`/`forwardRef(…)` round it. */
function functionName(fn: ts.Node): string {
  if ((ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) && fn.name) return fn.name.text;
  let up = fn.parent;
  while (ts.isCallExpression(up) && /^(React\.)?(memo|forwardRef)$/.test(up.expression.getText())) up = up.parent;
  return ts.isVariableDeclaration(up) && ts.isIdentifier(up.name) ? up.name.text : '';
}

function applyEdits(text: string, from: number, to: number, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let at = from;
  for (const edit of sorted) {
    if (edit.start < at) continue;
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at, to);
}

class FileConverter {
  readonly text: string;
  readonly spots = new Map<ts.Node, PlainSpot>();
  readonly outer: Edit[] = [];
  readonly hooks = new Map<FunctionNode, string>();
  readonly deps = new Map<ts.ArrayLiteralExpression, string>();
  readonly lazyConsts = new Set<string>();
  readonly listed: PlainListed[] = [];
  needsFillNodes = false;
  needsArea = false;
  readonly prefix: string;
  readonly areaVar: string;
  readonly hookVar: string;
  private readonly names: Set<string>;
  private readonly notText: NotText;

  constructor(readonly sf: ts.SourceFile, readonly file: string, readonly area: AreaRows, readonly options: PlainOptions, readonly checker: ts.TypeChecker, readonly result: PlainResult, readonly refused: Set<ts.Node>) {
    this.text = sf.text;
    this.notText = readNotText(options.rootDir);
    const base = path.basename(file).replace(/\.tsx?$/, '');
    this.prefix = camel(base);
    this.names = new Set();
    const collect = (node: ts.Node) => {
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) this.names.add(node.text);
      ts.forEachChild(node, collect);
    };
    collect(sf);
    const importName = new RegExp(`import \\{ ${area.exportName}(?: as (\\w+))? \\} from`).exec(this.text);
    this.areaVar = importName ? importName[1] ?? area.exportName : this.names.has(area.exportName) ? `${camel(area.name)}AreaWords` : area.exportName;
    const hook = new RegExp(`const (\\w+) = useArea\\(${this.areaVar}\\)`).exec(this.text);
    this.hookVar = hook?.[1] ?? ['t', 'words', 'w', 'tx'].find(name => !this.names.has(name)) ?? 'areaText';
    for (const spot of plainSpots(sf)) if (!refused.has(spot.node) && this.wanted(spot)) this.spots.set(spot.node, spot);
    const named = (node: ts.Node) => {
      if (ts.isExpression(node) && isStringish(node) && options.also?.has(`${file}:${this.line(node)}=${spotText(node)}`)) this.spots.set(node, { node, kind: 'sentence', where: 'named', sure: true });
      else ts.forEachChild(node, named);
    };
    named(sf);
  }

  private line(node: ts.Node): number {
    return this.sf.getLineAndCharacterOfPosition(node.getStart(this.sf)).line + 1;
  }

  private list(node: ts.Node, why: string): void {
    this.listed.push({ file: this.file, line: this.line(node), text: node.getText(this.sf).replace(/\s+/g, ' ').slice(0, 160), why });
  }

  private wanted(spot: PlainSpot): boolean {
    if (isNotText(this.notText, this.file, spotText(spot.node))) return false;
    if (this.isKey(spot.node)) { this.list(spot.node, 'a key: the code allows only certain words here'); return false; }
    if (spot.sure || this.options.also?.has(`${this.file}:${this.line(spot.node)}`)) return true;
    this.list(spot.node, `${spot.kind} ${spot.where}: could be a stored value`);
    return false;
  }

  /** `const kind: 'Sales' | 'Tax' = 'Sales'`: a word the types name one by one is compared or looked up, never only shown. */
  private isKey(node: ts.Node): boolean {
    if (!ts.isStringLiteralLike(node)) return false;
    const type = this.checker.getContextualType(node);
    if (!type) return false;
    const parts = (type.isUnion() ? type.types : [type]).filter(part => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) === 0);
    return parts.length > 1 && parts.some(part => part.isStringLiteral() && part.value === node.text) && parts.every(part => (part.flags & ts.TypeFlags.StringLike) === 0 || part.isStringLiteral());
  }

  // ---- what a value is -------------------------------------------------------------------------------------

  /** `plain`: a string or a number. `maybe`: that, or nothing. `node`: something only the screen can draw. */
  private valueKind(expr: ts.Expression): 'plain' | 'maybe' | 'node' {
    const type = this.checker.getTypeAtLocation(expr);
    const parts = type.isUnion() ? type.types : [type];
    const nothing = parts.filter(part => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Any)) !== 0);
    const rest = parts.filter(part => !nothing.includes(part));
    if (!rest.every(part => (part.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike)) !== 0)) return 'node';
    return nothing.length ? 'maybe' : 'plain';
  }

  /** `const noun = side === 'customer' ? 'invoice' : 'bill'` read inside a sentence: one row per word, never `{noun}s`. */
  private wordChoice(expr: ts.Expression): Part[] | undefined {
    const lower = ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === 'toLowerCase';
    const name = lower ? ((expr as ts.CallExpression).expression as ts.PropertyAccessExpression).expression : expr;
    if (!ts.isIdentifier(name)) return undefined;
    const made = this.checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (!made || !ts.isVariableDeclaration(made) || !made.initializer || made.getSourceFile() !== this.sf || !(made.parent.flags & ts.NodeFlags.Const)) return undefined;
    const choice = made.initializer;
    if (!ts.isConditionalExpression(choice) || !ts.isStringLiteralLike(choice.whenTrue) || !ts.isStringLiteralLike(choice.whenFalse)) return undefined;
    if (!/^[\w.]+( [!=]== ('\w+'|\w+))?$/.test(choice.condition.getText(this.sf)) || !isEnglishText(choice.whenTrue.text) || !isEnglishText(choice.whenFalse.text)) return undefined;
    const side = (node: ts.StringLiteralLike): Part[] => [{ kind: 'text', text: lower ? node.text.toLowerCase() : node.text }];
    return [{ kind: 'choice', cond: choice.condition.getText(this.sf), yes: side(choice.whenTrue), no: side(choice.whenFalse) }];
  }

  /** The code of a node with every text inside it already moved. */
  private rewrite(node: ts.Node): string {
    const edits: Edit[] = [];
    this.collect(node, edits, true);
    return applyEdits(this.text, node.getStart(this.sf), node.getEnd(), edits);
  }

  // ---- parts of a sentence ---------------------------------------------------------------------------------

  private hasText(parts: Part[]): boolean {
    return parts.some(part => (part.kind === 'text' ? /[A-Za-z]{2,}/.test(part.text) : part.kind === 'choice' ? this.hasText(part.yes) || this.hasText(part.no) : false));
  }

  /** A side of a choice that finishes a word (`s` in `bill{n === 1 ? '' : 's'}`) is text too. */
  private endsWord(parts: Part[]): boolean {
    return parts.some(part => part.kind === 'text' && /[A-Za-z]/.test(part.text));
  }

  private isEmptyish(expr: ts.Expression): boolean {
    return expr.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(expr) && expr.text === 'undefined') || (ts.isStringLiteralLike(expr) && expr.text === '');
  }

  /** The parts of one value inside a sentence: a choice between words, or a value with its own words moved. */
  private valueParts(expr: ts.Expression, jsx: boolean): Part[] {
    let cur = expr;
    while (ts.isParenthesizedExpression(cur)) cur = cur.expression;
    if (isStringish(cur)) return this.parts(cur, jsx);
    if (ts.isConditionalExpression(cur)) {
      const yes = this.isEmptyish(cur.whenTrue) ? [] : this.valueParts(cur.whenTrue, jsx);
      const no = this.isEmptyish(cur.whenFalse) ? [] : this.valueParts(cur.whenFalse, jsx);
      if (this.hasText(yes) || this.hasText(no) || this.endsWord(yes) || this.endsWord(no)) return [{ kind: 'choice', cond: this.rewrite(cur.condition), yes, no }];
    }
    if (jsx && ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      const yes = this.valueParts(cur.right, jsx);
      if (this.hasText(yes)) return [{ kind: 'choice', cond: this.rewrite(cur.left), yes, no: [] }];
    }
    const word = this.wordChoice(cur);
    if (word) return word;
    const kind = this.valueKind(cur);
    const code = this.rewrite(cur);
    const filled = kind === 'plain' || (jsx && kind === 'node') ? code : jsx ? (/ [?|&]|=>/.test(code) ? `(${code}) ?? ''` : `${code} ?? ''`) : `String(${code})`;
    return [{ kind: 'value', code: filled, name: valueName(cur, this.sf), node: jsx && kind === 'node', source: cur.getText(this.sf) }];
  }

  private parts(expr: ts.Expression, jsx: boolean): Part[] {
    let cur = expr;
    while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur)) cur = cur.expression;
    // a quoted attribute may hold entities (`&ge;`), which React shows as the character
    if (ts.isStringLiteralLike(cur)) return cur.text === '' ? [] : [{ kind: 'text', text: ts.isJsxAttribute(cur.parent) ? decodeEntities(cur.text) : cur.text }];
    if (ts.isTemplateExpression(cur)) {
      const out: Part[] = cur.head.text ? [{ kind: 'text', text: cur.head.text }] : [];
      for (const span of cur.templateSpans) {
        out.push(...this.valueParts(span.expression, jsx));
        if (span.literal.text) out.push({ kind: 'text', text: span.literal.text });
      }
      return out;
    }
    if (ts.isBinaryExpression(cur) && isStringish(cur)) {
      const side = (node: ts.Expression) => (isStringish(node) ? this.parts(node, jsx) : this.valueParts(node, jsx));
      return [...side(cur.left), ...side(cur.right)];
    }
    return this.valueParts(cur, jsx);
  }

  /**
   * A line of separate statements (`3 of 5 done · 2 blocking`, or two full sentences) with several choices in it is
   * one row per statement, not one row per mix of them. A sentence itself is never cut.
   */
  private statements(parts: Part[]): Part[][] {
    if (this.forms(parts) <= 2) return [parts];
    const out: Part[][] = [[]];
    const last = () => out[out.length - 1];
    const ended = () => { const tail = last()[last().length - 1]; return tail?.kind === 'text' && /([.!?…]|·)\s*$/.test(tail.text); };
    for (const part of parts) {
      if (part.kind === 'choice') {
        const opens = (side: Part[]) => !side.length || (side[0].kind === 'text' && /^\s*·/.test(side[0].text));
        const closes = (side: Part[]) => { const tail = side[side.length - 1]; return !side.length || (tail.kind === 'text' && /[.!?…]\s*$/.test(tail.text)); };
        if (last().length && ((opens(part.yes) && opens(part.no)) || (ended() && closes(part.yes) && closes(part.no)))) out.push([]);
        last().push(part);
        if (closes(part.yes) && closes(part.no)) out.push([]);
        continue;
      }
      if (part.kind === 'value') { last().push(part); continue; }
      const pieces = part.text.split(/(?<=[.!?…]\s)(?=[A-Z])|(?=\s·)/);
      pieces.forEach((text, index) => {
        if (index || (last().length && /^\s*·/.test(text))) out.push([]);
        last().push({ kind: 'text', text });
      });
    }
    return out.filter(list => list.length);
  }

  private forms(parts: Part[]): number {
    const choices = new Map<string, number>();
    for (const part of parts) if (part.kind === 'choice') choices.set(part.cond, Math.max(choices.get(part.cond) ?? 0, this.forms(part.yes) + this.forms(part.no)));
    return [...choices.values()].reduce((all, count) => all * count, 1);
  }

  private render(parts: Part[], at: ts.Node): string {
    const choice = parts.find((part): part is Extract<Part, { kind: 'choice' }> => part.kind === 'choice');
    if (choice) {
      if (this.forms(parts) > 8) throw new Error('too many forms of one sentence');
      const side = (yes: boolean): Part[] => {
        const one = /^(.+?) (===|!==) 1$/.exec(choice.cond);
        const isOne = one ? (one[2] === '===') === yes : false;
        return parts.flatMap(part => {
          if (part.kind === 'choice' && part.cond === choice.cond) return yes ? part.yes : part.no;
          if (isOne && part.kind === 'value' && part.source.replace(/^<\w+[^>]*>\{([^{}]+)\}<\/\w+>$/, '$1') === one![1]) return [{ kind: 'text' as const, text: '1' }];
          return [part];
        });
      };
      return `${choice.cond} ? ${this.render(side(true), at)} : ${this.render(side(false), at)}`;
    }
    const used = new Map<string, string>();
    const values: { name: string; code: string }[] = [];
    let english = '';
    let nodes = false;
    for (const part of parts) {
      if (part.kind === 'text') { english += part.text; continue; }
      if (part.kind !== 'value') continue;
      let name = used.get(part.code);
      if (!name) {
        const wanted = RESERVED.test(part.name) || /^\d/.test(part.name) ? 'value' : part.name;
        name = wanted;
        for (let n = 2; [...used.values()].includes(name); n++) name = `${wanted}${n}`;
        used.set(part.code, name);
        values.push({ name, code: part.code });
      }
      if (part.node) nodes = true;
      english += `{${name}}`;
    }
    if (!isEnglishText(english)) {
      // nothing to translate: keep it exactly as it was written
      if (!values.length) return quote(english);
      if (nodes) throw new Error('a form with screen parts and no words');
      if (values.length === 1 && english === `{${values[0].name}}`) return values[0].code;
      return `\`${parts.map(part => (part.kind === 'text' ? part.text.replace(/[`\\$]/g, '\\$&') : part.kind === 'value' ? `\${${part.code}}` : '')).join('')}\``;
    }
    const lead = /^\s*/.exec(english)![0];
    const tail = english.slice(english.trimEnd().length);
    const call = this.row(english.trim(), values, nodes, at);
    if (!lead && !tail) return call;
    if (nodes) return `[${[lead && quote(lead), call, tail && quote(tail)].filter(Boolean).join(', ')}]`;
    return `\`${lead}\${${call}}${tail}\``;
  }

  private row(english: string, values: { name: string; code: string }[], nodes: boolean, at: ts.Node): string {
    if (this.options.leave?.has(english)) throw new Error('data, not words for the screen');
    const he = this.options.hebrew.get(`${this.area.name}::${english}`) ?? this.options.hebrew.get(english) ?? '';
    if (!he) this.result.missingHebrew.push({ area: this.area.name, en: english, file: `${this.file}:${this.line(at)}` });
    const id = this.area.id(this.prefix, english, he);
    const read = this.reader(at);
    this.result.rows.push({ area: this.area.name, id, en: english, he });
    const object = values.length ? `{ ${values.map(value => (value.name === value.code ? value.name : `${value.name}: ${value.code}`)).join(', ')} }` : '';
    if (nodes) {
      this.needsFillNodes = true;
      return `fillNodes(${read}('${id}'), ${object})`;
    }
    return `${read}('${id}'${object ? `, ${object}` : ''})`;
  }

  // ---- how the row is read where it stands -----------------------------------------------------------------

  private reader(at: ts.Node): string {
    let hookScope: FunctionNode | undefined;
    let memo: ts.CallExpression | undefined;
    let inParameters = false;
    for (let up = at.parent, child: ts.Node = at; up && !ts.isSourceFile(up); child = up, up = up.parent) {
      if (ts.isParameter(up)) inParameters = true;
      if (ts.isCallExpression(up) && up.arguments[0] === child && /^(React\.)?use(Memo|Callback|Effect|LayoutEffect)$/.test(up.expression.getText(this.sf))) memo ??= up;
      if ((ts.isFunctionDeclaration(up) || ts.isFunctionExpression(up) || ts.isArrowFunction(up)) && up.body && /^([A-Z]|use[A-Z])/.test(functionName(up)) && !/^[A-Z0-9_]+$/.test(functionName(up))) { hookScope = up; break; }
      if (ts.isClassDeclaration(up)) break;
    }
    this.needsArea = true;
    if (!hookScope || inParameters) return `${this.areaVar}.t`;
    if (memo) {
      const callee = memo.expression.getText(this.sf).replace('React.', '');
      const list = memo.arguments[1];
      const drawn = callee === 'useMemo' || (callee === 'useCallback' && /<[A-Za-z]/.test(memo.arguments[0].getText(this.sf)) && this.file.endsWith('.tsx'));
      if (!drawn || !list || !ts.isArrayLiteralExpression(list)) return `${this.areaVar}.t`;
      this.deps.set(list, this.hookVar);
    }
    this.hooks.set(hookScope, this.hookVar);
    return this.hookVar;
  }

  // ---- walking the file ------------------------------------------------------------------------------------

  private collect(node: ts.Node, edits: Edit[], self = false): void {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (this.spots.has(node) && !ts.isJsxText(node)) {
      this.convertLeaf(node as ts.Expression, edits);
      return;
    }
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      if (ts.isJsxElement(node)) {
        this.collect(node.openingElement, edits);
        this.keepOptionValue(node, edits);
      }
      this.convertChildren(node.children, edits, ts.isJsxElement(node) ? node.openingElement.tagName.getText(this.sf) : '');
      return;
    }
    void self;
    ts.forEachChild(node, child => this.collect(child, edits));
  }

  /** `<option>Paid</option>` submits its text: give it the English as its value before the text is translated. */
  private keepOptionValue(node: ts.JsxElement, edits: Edit[]): void {
    const opening = node.openingElement;
    if (opening.tagName.getText(this.sf) !== 'option') return;
    if (opening.attributes.properties.some(prop => ts.isJsxSpreadAttribute(prop) || prop.name.getText(this.sf) === 'value')) return;
    const children = node.children.filter(child => !(ts.isJsxText(child) && !child.text.trim()));
    if (children.length === 1 && ts.isJsxText(children[0]) && this.spots.has(children[0])) {
      const at = opening.tagName.getEnd();
      edits.push({ start: at, end: at, text: ` value="${cookJsxText(children[0].text).trim()}"` });
    } else if (children.some(child => this.spots.has(child) || (ts.isJsxExpression(child) && child.expression && this.spots.has(child.expression)))) {
      this.list(node, 'an <option> with no value and more than plain text');
      for (const child of children) { this.spots.delete(child); if (ts.isJsxExpression(child) && child.expression) this.spots.delete(child.expression); }
    }
  }

  private convertLeaf(node: ts.Expression, edits: Edit[]): void {
    let code: string;
    try {
      const lists = this.statements(this.parts(node, false));
      code = lists.length === 1 ? this.render(lists[0], node) : `\`${lists.map(list => `\${${this.render(list, node)}}`).join('')}\``;
    } catch (error) {
      this.refused.add(node);
      this.list(node, (error as Error).message);
      return;
    }
    const parent = node.parent;
    if (ts.isJsxAttribute(parent)) { edits.push({ start: node.getStart(this.sf), end: node.getEnd(), text: `{${code}}` }); return; }
    const needsParens = / \? /.test(code) && !(ts.isJsxExpression(parent) || ts.isCallExpression(parent) || ts.isPropertyAssignment(parent) || ts.isReturnStatement(parent) || ts.isVariableDeclaration(parent) || ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isArrowFunction(parent) || ts.isTemplateSpan(parent) || (ts.isConditionalExpression(parent) && parent.whenFalse === node));
    edits.push({ start: node.getStart(this.sf), end: node.getEnd(), text: needsParens ? `(${code})` : code });
  }

  private convertChildren(children: ts.NodeArray<ts.JsxChild>, edits: Edit[], tag: string): void {
    interface Token { node: ts.JsxChild; parts: Part[]; text: boolean; edge: boolean }
    let run: Token[] = [];
    const flush = () => {
      const tokens = run;
      run = [];
      // values and tags at the edges that are not joined to the words stay where they are
      const first = tokens.findIndex(token => token.text);
      if (first < 0) { for (const token of tokens) this.collect(token.node, edits); return; }
      let last = tokens.length - 1;
      while (!tokens[last].text) last--;
      const words = tokens.filter(token => token.text).map(token => (ts.isJsxText(token.node) ? cookJsxText(token.node.text) : '')).join('');
      const joins = (token: Token | undefined, side: 'before' | 'after'): boolean => {
        if (!token || !token.edge) return false;
        const near = side === 'before' ? tokens[first] : tokens[last];
        const text = ts.isJsxText(near.node) ? cookJsxText(near.node.text) : 'x';
        return side === 'before' ? /^\s*[a-z,.;:()'’%—–-]/.test(text) && /[A-Za-z]{2,}/.test(words) : /[a-z,(“"'’—–:−+$=~≈#·]\s*$/i.test(text) && !/[.!?…]\s*$/.test(text);
      };
      let from = first;
      while (from > 0 && (joins(tokens[from - 1], 'before') || (from < first && tokens[from - 1].edge) || (ts.isJsxText(tokens[from - 1].node) && from > 1 && tokens[from - 2].edge))) from--;
      let to = last;
      while (to < tokens.length - 1 && (joins(tokens[to + 1], 'after') || (to > last && tokens[to + 1].edge) || (ts.isJsxText(tokens[to + 1].node) && to < tokens.length - 2 && tokens[to + 2].edge))) to++;
      while (from < first && ts.isJsxText(tokens[from].node) && !tokens[from].node.getText(this.sf).trim()) from++;
      while (to > last && ts.isJsxText(tokens[to].node) && !tokens[to].node.getText(this.sf).trim()) to--;
      const used = tokens.slice(from, to + 1);
      for (const token of [...tokens.slice(0, from), ...tokens.slice(to + 1)]) this.collect(token.node, edits);
      const startNode = used[0].node;
      const endNode = used[used.length - 1].node;
      const start = ts.isJsxText(startNode) ? startNode.getFullStart() + (startNode.text.length - startNode.text.trimStart().length) : startNode.getStart(this.sf);
      const end = ts.isJsxText(endNode) ? endNode.getEnd() - (endNode.text.length - endNode.text.trimEnd().length) : endNode.getEnd();
      const parts = used.flatMap(token => token.parts.map(part => ({ ...part })));
      const trimEdge = (at: number, side: 'start' | 'end') => {
        const part = parts[at];
        if (part?.kind === 'text') part.text = side === 'start' ? part.text.trimStart() : part.text.trimEnd();
      };
      if (ts.isJsxText(startNode)) trimEdge(0, 'start');
      if (ts.isJsxText(endNode)) trimEdge(parts.length - 1, 'end');
      try {
        edits.push({ start, end, text: this.statements(parts).map(list => `{${this.render(list, startNode)}}`).join('') });
      } catch (error) {
        this.list(startNode, (error as Error).message);
      }
    };
    void tag;
    for (const child of children) {
      if (ts.isJsxText(child)) {
        const cooked = cookJsxText(child.text);
        run.push({ node: child, parts: cooked ? [{ kind: 'text', text: cooked }] : [], text: this.spots.has(child), edge: /\S/.test(cooked) });
        continue;
      }
      if (ts.isJsxExpression(child)) {
        if (!child.expression || child.dotDotDotToken) { flush(); continue; }
        const value = child.expression;
        if (this.holdsJsx(value)) { flush(); this.collect(child, edits); continue; }
        const parts = this.valueParts(value, true);
        if (this.hasText(parts) && !this.holdsSpot(value) && !this.wordChoice(value)) { flush(); this.collect(child, edits); continue; }
        const text = this.hasText(parts);
        const literal = ts.isStringLiteralLike(value) && !text;
        const node = parts.some(part => part.kind === 'value' && part.node);
        if (node && /children/i.test(value.getText(this.sf))) { flush(); this.collect(child, edits); continue; }
        run.push({ node: child, parts, text, edge: !literal && !node && !text });
        continue;
      }
      const name = ts.isJsxElement(child) ? child.openingElement.tagName.getText(this.sf) : ts.isJsxSelfClosingElement(child) ? child.tagName.getText(this.sf) : '';
      if (INLINE_TAGS.has(name) && !this.isBlockLike(child)) {
        const holdsText = ts.isJsxElement(child) && child.children.some(inner => ts.isJsxText(inner) && /[:.]\s*$|^\s*\([^]*\)\s*$/.test(inner.text));
        run.push({ node: child, parts: [{ kind: 'value', code: this.rewrite(child), name: valueName(child as unknown as ts.Expression, this.sf), node: true, source: child.getText(this.sf) }], text: false, edge: !holdsText });
        continue;
      }
      flush();
      this.collect(child, edits);
    }
    flush();
  }

  private isBlockLike(node: ts.JsxChild): boolean {
    const attributes = ts.isJsxElement(node) ? node.openingElement.attributes : ts.isJsxSelfClosingElement(node) ? node.attributes : undefined;
    const className = attributes?.properties.find(prop => ts.isJsxAttribute(prop) && prop.name.getText(this.sf) === 'className');
    const tag = ts.isJsxElement(node) ? node.openingElement.tagName.getText(this.sf) : '';
    if (tag === 'button') return !/link|underline/.test(className?.getText(this.sf) ?? '');
    return /\b(block|flex|grid|absolute|ml-auto|ms-auto|rounded|badge|w-\d|h-\d|px-|sr-only|chip|pill|btn-)/.test(className?.getText(this.sf) ?? '') || /aria-hidden/.test(attributes?.getText(this.sf) ?? '');
  }

  private holdsSpot(node: ts.Node): boolean {
    if (this.spots.has(node)) return true;
    let found = false;
    ts.forEachChild(node, child => { found ||= this.holdsSpot(child); });
    return found;
  }

  private holdsJsx(node: ts.Node): boolean {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return true;
    let found = false;
    ts.forEachChild(node, child => { found ||= this.holdsJsx(child); });
    return found;
  }

  // ---- text written outside every function -----------------------------------------------------------------

  private enclosingFunction(node: ts.Node): boolean {
    for (let up = node.parent; up && !ts.isSourceFile(up); up = up.parent) if (ts.isFunctionLike(up)) return true;
    return false;
  }

  /** Labels written when the file loads become getters (a list of columns) or a function (a list of words). */
  private makeLazy(): void {
    for (const node of [...this.spots.keys()]) {
      if (this.enclosingFunction(node)) continue;
      let up: ts.Node = node;
      let property: ts.PropertyAssignment | undefined;
      let statement: ts.VariableDeclaration | undefined;
      let blocked = '';
      while (up.parent && !ts.isSourceFile(up.parent)) {
        up = up.parent;
        if (ts.isPropertyAssignment(up) && !property) property = up;
        if (ts.isCallExpression(up) && !/^(Object\.freeze|new Set)$/.test(up.expression.getText(this.sf)) && !property) blocked = 'inside a call that runs when the file loads';
        if (ts.isVariableDeclaration(up)) { statement = up; break; }
        if (ts.isClassDeclaration(up) || ts.isEnumDeclaration(up)) { blocked = 'in a class or enum'; break; }
      }
      if (property && !blocked) { this.getters.add(property); continue; }
      const exported = statement?.parent.parent && ts.isVariableStatement(statement.parent.parent) && statement.parent.parent.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword);
      if (!blocked && statement && ts.isIdentifier(statement.name) && !exported) { this.lazyConsts.add(statement.name.text); continue; }
      this.spots.delete(node);
      this.list(node, blocked || 'written when the file loads, in an exported constant');
    }
  }

  readonly getters = new Set<ts.PropertyAssignment>();

  private lazyEdits(edits: Edit[]): Edit[] {
    const out = [...edits];
    for (const property of this.getters) {
      const from = property.initializer.getStart(this.sf);
      const to = property.initializer.getEnd();
      const inner = out.filter(edit => edit.start >= from && edit.end <= to);
      if (!inner.length) continue;
      const code = applyEdits(this.text, from, to, inner);
      for (const edit of inner) out.splice(out.indexOf(edit), 1);
      out.push({ start: property.getStart(this.sf), end: property.getEnd(), text: `get ${property.name.getText(this.sf)}() { return ${code}; }` });
    }
    if (this.lazyConsts.size) {
      const visit = (node: ts.Node) => {
        if (ts.isIdentifier(node) && this.lazyConsts.has(node.text)) {
          const parent = node.parent;
          if (ts.isVariableDeclaration(parent) && parent.name === node && parent.initializer) {
            const at = parent.initializer.getStart(this.sf);
            const object = ts.isObjectLiteralExpression(parent.initializer) || ts.isAsExpression(parent.initializer);
            const type = parent.type;
            if (type) {
              out.push({ start: node.getEnd(), end: type.getEnd(), text: '' });
              out.push({ start: at, end: at, text: `(): ${type.getText(this.sf)} => ${object ? '(' : ''}` });
            } else out.push({ start: at, end: at, text: `() => ${object ? '(' : ''}` });
            if (object) out.push({ start: parent.initializer.getEnd(), end: parent.initializer.getEnd(), text: ')' });
          } else if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
            // a property of the same name
          } else if ((ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent) || ts.isBindingElement(parent) || ts.isParameter(parent)) && parent.name === node) {
            // a key of the same name
          } else if (ts.isTypeQueryNode(parent)) {
            out.push({ start: parent.getStart(this.sf), end: parent.getEnd(), text: `ReturnType<typeof ${node.text}>` });
          } else if (ts.isShorthandPropertyAssignment(parent)) {
            out.push({ start: node.getStart(this.sf), end: node.getEnd(), text: `${node.text}: ${node.text}()` });
          } else out.push({ start: node.getEnd(), end: node.getEnd(), text: '()' });
        }
        ts.forEachChild(node, visit);
      };
      visit(this.sf);
    }
    return out;
  }

  // ---- the file --------------------------------------------------------------------------------------------

  run(): string | undefined {
    this.makeLazy();
    if (!this.spots.size) return undefined;
    const edits: Edit[] = [];
    for (const statement of this.sf.statements) this.collect(statement, edits);
    const all = this.lazyEdits(edits);
    if (!all.length) return undefined;
    for (const [list, name] of this.deps) {
      if (list.elements.some(item => item.getText(this.sf) === name)) continue;
      const last = list.elements[list.elements.length - 1];
      const at = last ? last.getEnd() : list.getStart(this.sf) + 1;
      all.push({ start: at, end: at, text: last ? `, ${name}` : name });
    }
    for (const [fn, name] of this.hooks) {
      const body = fn.body!;
      if (body.getText(this.sf).includes(`const ${name} = useArea(`)) continue;
      if (ts.isBlock(body)) {
        const at = body.getStart(this.sf) + 1;
        const oneLine = !/^\s*\n/.test(this.text.slice(at));
        const indent = /\n( *)\S/.exec(this.text.slice(at))?.[1] ?? '  ';
        all.push({ start: at, end: at, text: oneLine ? ` const ${name} = useArea(${this.areaVar}); ` : `\n${indent}const ${name} = useArea(${this.areaVar});` });
      } else {
        const from = body.getStart(this.sf);
        all.push({ start: from, end: from, text: `{\n  const ${name} = useArea(${this.areaVar});\n  return ` });
        all.push({ start: body.getEnd(), end: body.getEnd(), text: `;\n}` });
      }
    }
    let out = applyAll(this.text, all);
    const imports: string[] = [];
    const rel = (target: string) => {
      const link = path.relative(path.dirname(this.file), target).split(path.sep).join('/');
      return link.startsWith('.') ? link : `./${link}`;
    };
    if (this.needsArea && !new RegExp(`import \\{ ${this.area.exportName}\\b`).test(out)) {
      imports.push(`import { ${this.area.exportName}${this.areaVar === this.area.exportName ? '' : ` as ${this.areaVar}`} } from '${rel(`src/locales/areas/${this.area.name}`)}';`);
    }
    if (this.hooks.size && !/import \{[^}]*\buseArea\b[^}]*\} from/.test(out)) imports.push(`import { useArea } from '${rel('src/locales/useArea')}';`);
    if (this.needsFillNodes && !/import \{ fillNodes \}/.test(out)) imports.push(`import { fillNodes } from '${rel('src/locales/fillNodes')}';`);
    if (imports.length) {
      const fresh = ts.createSourceFile(this.file, out, ts.ScriptTarget.Latest, true, this.file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const lastImport = fresh.statements.filter(statement => ts.isImportDeclaration(statement)).at(-1);
      const at = lastImport ? lastImport.getEnd() : 0;
      out = at ? `${out.slice(0, at)}\n${imports.join('\n')}${out.slice(at)}` : `${imports.join('\n')}\n${out}`;
    }
    return out;
  }
}

/** Every edit applied once; insertions at one place keep the order they were asked for. */
function applyAll(text: string, edits: Edit[]): string {
  const order = edits.map((edit, index) => ({ edit, index })).sort((a, b) => a.edit.start - b.edit.start || (a.edit.end - a.edit.start) - (b.edit.end - b.edit.start) || a.index - b.index);
  let out = '';
  let at = 0;
  for (const { edit } of order) {
    if (edit.start < at) throw new Error(`overlapping edits near ${text.slice(edit.start, edit.start + 40)}`);
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

export function createProgram(rootDir: string): ts.Program {
  const config = ts.readConfigFile(path.join(rootDir, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, rootDir);
  return ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true });
}

export function convertPlain(options: PlainOptions): PlainResult {
  const result: PlainResult = { changed: [], rows: [], missingHebrew: [], listed: [] };
  const program = options.program ?? createProgram(options.rootDir);
  const checker = program.getTypeChecker();
  const areas = new Map<string, AreaRows>();
  const writes: { file: string; text: string }[] = [];
  for (const file of options.files) {
    const sf = program.getSourceFile(path.join(options.rootDir, file));
    if (!sf) { result.listed.push({ file, line: 1, text: '', why: 'not part of the TypeScript project' }); continue; }
    const name = options.areaFor(file);
    const area = areas.get(name) ?? new AreaRows(options.rootDir, name);
    areas.set(name, area);
    let text: string | undefined;
    // a place that could not be moved is left out and the file is read again, so nothing round it changes either
    const refused = new Set<ts.Node>();
    for (let seen = -1; seen < refused.size;) {
      seen = refused.size;
      const converter = new FileConverter(sf, file, area, options, checker, result, refused);
      text = converter.run();
      result.listed.push(...converter.listed);
    }
    if (text !== undefined && text !== sf.text) {
      result.changed.push(file);
      writes.push({ file, text });
    }
  }
  if (!options.dryRun) {
    if (result.missingHebrew.length) throw new Error(`${result.missingHebrew.length} texts have no Hebrew yet; nothing was changed. Run with --dry-run to list them.`);
    for (const write of writes) fs.writeFileSync(path.join(options.rootDir, write.file), write.text);
    for (const area of areas.values()) if (area.added) area.write();
  }
  return result;
}
