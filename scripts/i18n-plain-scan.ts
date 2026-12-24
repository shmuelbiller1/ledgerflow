/**
 * Finds the plain English a screen still writes in its code (I18N, 23 Dec): text between tags, labels,
 * placeholders, titles, aria-labels, toasts, table headers, options, and the sentences a screen's helper
 * functions return. It reads the syntax tree, never a regular expression over the source, so a class
 * name, a key, an API path or a comparison is not text.
 *
 * Two callers read it: the `plainEnglishText` counter in `quality-baseline.json` (it may only go down,
 * like `hebrewTextLines`) and `npm run i18n:convert <folder> --plain`, which moves what is found here.
 *
 * What is counted: everything under `src/components`, `src/core`, `src/hooks`, `src/extensions`, `src/App.tsx`
 * and `src/main.tsx`, except `src/components/dev` (the component gallery, never shipped to a customer).
 * What is not: a call that already reads a table (`reportText('key', 'English')`, `t('id')`), a value that is
 * compared or stored, a CSV or bank-file column, a console line.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const HEBREW = /\p{Script=Hebrew}/u;

/** Attributes a reader sees or hears. */
export const VISIBLE_ATTRIBUTES = new Set([
  'placeholder', 'title', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'alt', 'label', 'header', 'heading',
  'description', 'emptyMessage', 'emptyTitle', 'emptyDescription', 'emptyText', 'caption', 'subtitle', 'helperText', 'tooltip', 'confirmLabel',
  'cancelLabel', 'submitLabel', 'actionLabel', 'what', 'hint', 'srLabel', 'buttonLabel', 'loadingLabel', 'loadingText', 'columnLabel',
  'columnNames', 'searchLabel', 'searchPlaceholder', 'display', 'backLabel', 'listName', 'empty', 'confirmMessage', 'confirmText', 'offsetLabel', 'reads',
  'ariaLabel', 'loadingWhat', 'itemName', 'noteLabel', 'recordNoun', 'compareLabel', 'locationLabel', 'message', 'question', 'text', 'detail', 'note',
  'summary', 'name-label', 'groupLabel', 'addLabel', 'saveLabel', 'emptyLabel', 'unit', 'suffixLabel', 'headers', 'steps', 'noun', 'legend',
]);

/** Object properties that hold a label in a list of columns, tabs, options or cards. */
export const VISIBLE_PROPS = new Set([
  'header', 'label', 'title', 'subtitle', 'heading', 'placeholder', 'tooltip', 'hint', 'helpText', 'helperText', 'caption',
  'emptyMessage', 'emptyTitle', 'emptyDescription', 'ariaLabel', 'confirmLabel', 'cancelLabel', 'actionLabel', 'submitLabel', 'loadingText', 'desc',
  'body', 'question', 'answer', 'tips', 'steps', 'limits', 'example', 'columnLabel', 'shortLabel', 'longLabel', 'buttonLabel', 'explanation',
  'loading', 'undone', 'permissions', 'cta', 'badge',
]);

/** Properties that are sometimes a label and sometimes a stored value: a person decides (`--also`). */
export const UNSURE_PROPS = new Set([
  'description', 'name', 'summary', 'text', 'message', 'note', 'reason', 'error', 'next', 'when', 'problem', 'detail', 'content', 'subject', 'what',
  'group', 'section', 'saved', 'failed', 'open', 'empty', 'unit', 'fields', 'plural', 'singular',
]);

/** Properties that hold data whatever they look like: a posted account, a request, a class list. */
const DATA_PROPS = /^(headers|method|type|status|category|value|actor|prefix|accountName|Authorization|Content-Type|\w*[cC]lassName|sheetName|exportName|algorithm|currency|id|key|code|memo|c\d+|\d+)$/;

/** Calls whose text goes to the screen, and which argument holds it. */
const TEXT_CALLS: { callee: RegExp; args: number[] }[] = [
  { callee: /^toast(\.(error|success|info|warning|loading|message))?$/, args: [0] },
  { callee: /^(window\.)?(confirm|alert|prompt)$/, args: [0] },
  { callee: /^safeConfirm$/, args: [0] },
  { callee: /^(set\w*(Error|Notice|Message|Problem|Note|Warning|StatusText)|showError|showNotice|announce|setAnnouncement)$/, args: [0] },
  { callee: /^showFieldError$/, args: [1] },
  { callee: /^(updateEntity|updateRecord)$/, args: [3] },
  { callee: /^addEntity$/, args: [2] },
  { callee: /^deleteEntity$/, args: [2] },
  { callee: /^(useGuardedClose|useUnsavedChangesGuard)$/, args: [1] },
  { callee: /^(save|run|act|move|onSave|saveBlanket)$/, args: [1, 2] },
  { callee: /^(failed|refuse|reportError|failRead|finish|savedInOtherWorkspace|copyWithFeedback)$/, args: [0, 1] },
];

/** Calls that already read the table: the English beside the key is only the fallback. */
const TABLE_READERS = /^(t|tr|tx|tt|reportText|\w+Text|\w+\.t|text|pick|say|copy|translate\w*|\w+TextIn\(.*\)|useScreenText\(.*\)|fillOnboarding|partText)$/;

const CLASS_STARTS = ['flex', 'grid', 'text-', 'bg-', 'px-', 'py-', 'w-', 'h-', 'min-h', 'rounded', 'border-', 'font-', 'btn-', 'space-y', 'divide-', 'ring-', 'md:', 'sm:', 'lg:'];

/** Two Latin letters in a row, and not a key, a path, a class list, an environment name or a CSS value. */
export function isEnglishText(value: string): boolean {
  const text = value.replace(/\s+/g, ' ').trim();
  if (HEBREW.test(text)) return false;
  const words = text.replace(/\{\w+\}/g, ' ');
  if (!/[A-Za-z]{2,}/.test(words)) return false;
  if (/^[a-z0-9]+([._:/-][a-z0-9]+)+$/i.test(text) && !/^[A-Z][a-z]+(-[a-z]+)+$/.test(text)) return false; // keys, paths, ids
  if (/^(https?:|mailto:|#|\/|data:|blob:)/.test(text)) return false;
  if (/^[A-Z][A-Z0-9_]+$/.test(text) && text.slice(1, -1).includes('_')) return false; // CONSTANT_NAMES
  if (/^[a-z]+([A-Z][a-z0-9]*)+$/.test(text)) return false; // camelCase
  if (/^(curl |npm |npx |import |const |fetch\()/.test(text) || /=> \{|\bBearer <|<\/?[a-z]+[ >].*>/.test(text)) return false; // code samples
  if (text.split(' ').some(word => CLASS_STARTS.some(start => word.startsWith(start)) || /^(?:p|gap|m[tbxy]?)-\d/.test(word))) return false;
  return true;
}

/** A full sentence or a multi-word label: what a helper's `return '…'` must look like to be counted. */
export function isSentence(value: string): boolean {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!isEnglishText(text)) return false;
  return /[a-z}] [A-Za-z{]/.test(text) && !/[=<>]|;(?! )/.test(text) || /^[A-Z][a-z]+…$/.test(text);
}

export type PlainKind = 'jsx' | 'attribute' | 'call' | 'property' | 'sentence';

export interface PlainFinding {
  file: string;
  line: number;
  text: string;
  kind: PlainKind;
  /** the attribute, property or function that holds it */
  where: string;
}

function unwrap(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) cur = cur.expression;
  return cur;
}

export function isStringish(expr: ts.Expression): boolean {
  const cur = unwrap(expr);
  if (ts.isStringLiteralLike(cur) || ts.isTemplateExpression(cur)) return true;
  return ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.PlusToken && (isStringish(cur.left) || isStringish(cur.right));
}

/** The text of a string-ish expression with its filled-in parts shown as `{…}`. */
export function shownText(expr: ts.Expression): string {
  const cur = unwrap(expr);
  if (ts.isStringLiteralLike(cur)) return cur.text;
  if (ts.isTemplateExpression(cur)) return cur.head.text + cur.templateSpans.map(span => `{…}${span.literal.text}`).join('');
  if (ts.isBinaryExpression(cur)) return `${isStringish(cur.left) ? shownText(cur.left) : '{…}'}${isStringish(cur.right) ? shownText(cur.right) : '{…}'}`;
  return '{…}';
}

const LOGIC = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);

/** Every string-ish expression a value can come out as: the sides of a choice, the fallbacks, the list's items. */
export function textLeaves(expr: ts.Expression, arrays: boolean): ts.Expression[] {
  const cur = unwrap(expr);
  if (isStringish(cur)) return [cur];
  if (ts.isConditionalExpression(cur)) return [...textLeaves(cur.whenTrue, arrays), ...textLeaves(cur.whenFalse, arrays)];
  if (ts.isBinaryExpression(cur) && LOGIC.has(cur.operatorToken.kind)) {
    return [...(cur.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? [] : textLeaves(cur.left, arrays)), ...textLeaves(cur.right, arrays)];
  }
  if (arrays && ts.isArrayLiteralExpression(cur)) return cur.elements.flatMap(item => (ts.isSpreadElement(item) ? [] : textLeaves(item, arrays)));
  return [];
}

export interface PlainSpot {
  node: ts.Node;
  kind: PlainKind;
  where: string;
  /** `false` when it could be a stored value: `npm run i18n:convert --plain` lists it instead of moving it */
  sure: boolean;
}

function calleeText(call: ts.CallExpression, sf: ts.SourceFile): string {
  return call.expression.getText(sf).replace(/\s+/g, '').replace(/\?\./g, '.');
}

function propName(prop: ts.PropertyAssignment): string {
  return ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) || ts.isNumericLiteral(prop.name) ? prop.name.text : '';
}

/** Keys that say an object is a record being saved, not a label on a screen. */
const RECORD_KEYS = /^(workspaceId|createdAt|updatedAt|amountCents|totalAmountCents|totalCents|currency|lines|accountId|debitCents|creditCents|exchangeRate|sku|accounts|transactions|dueDate|customerId|vendorId)$/;

export function isRecordObject(node: ts.Node): boolean {
  if (!ts.isObjectLiteralExpression(node)) return false;
  return node.properties.some(prop => (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) && ts.isIdentifier(prop.name) && RECORD_KEYS.test(prop.name.text));
}

/** The English half of an `{ en: …, he: … }` pair (or `nameEn`/`nameHe`): the Hebrew counter and `i18n:convert` own it. */
function inLanguagePair(node: ts.Node): boolean {
  for (let up: ts.Node = node; up.parent && !ts.isSourceFile(up); up = up.parent) {
    if (!ts.isPropertyAssignment(up)) continue;
    const name = propName(up);
    const other = name === 'en' ? 'he' : /En$/.test(name) ? name.replace(/En$/, 'He') : '';
    if (other && ts.isObjectLiteralExpression(up.parent) && up.parent.properties.some(prop => ts.isPropertyAssignment(prop) && propName(prop) === other)) return true;
  }
  return false;
}

/** Names that say a variable or a function holds words for the screen. */
const LABEL_NAME = /(label|title|heading|caption|wording|words|hint|tooltip|noun|placeholder|summary|sentence|message|description|tip|headline|statusText|statusLabel|describe)s?$/i;
const MACHINE_NAME = /csv|export|file|url|path|class|sql|key|regex|template/i;

/** `{ draft: 'Draft', sent: 'Sent to the client' }`: every value is a string, and some of them are plainly words. */
export function isLabelMap(node: ts.Node): boolean {
  if (!ts.isObjectLiteralExpression(node) || node.properties.length < 2) return false;
  const values: string[] = [];
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteralLike(prop.initializer)) return false;
    values.push(prop.initializer.text);
  }
  if (isRecordObject(node) || values.some(value => /[_/\\#<>[\]]|\bvar\(/.test(value))) return false;
  const holder = node.parent && ts.isVariableDeclaration(node.parent) ? node.parent : undefined;
  if (!holder || MACHINE_NAME.test(holder.name.getText())) return false;
  return values.some(isSentence) || (values.every(value => /^[A-Z]/.test(value)) && values.some(value => /^[A-Z][a-z]+/.test(value)));
}

/** True when a node sits inside a call that already reads the table, a comparison, or an import. */
function isAlreadyRead(node: ts.Node, sf: ts.SourceFile): boolean {
  const parent = node.parent;
  return ts.isCallExpression(parent) && parent.arguments.includes(node as ts.Expression) && TABLE_READERS.test(calleeText(parent, sf));
}

/**
 * Every place a file holds text a reader sees. The order is the order in the file. A template with values is one
 * place; text broken by `{values}` between two tags is counted once per piece between tags or values.
 */
export function plainSpots(sf: ts.SourceFile): PlainSpot[] {
  const spots: PlainSpot[] = [];
  const seen = new Set<ts.Node>();
  const add = (node: ts.Node, kind: PlainKind, where: string, sure: boolean, sentencesOnly = false) => {
    if (seen.has(node)) return;
    const text = ts.isJsxText(node) ? node.text : shownText(node as ts.Expression);
    if (!(sentencesOnly ? isSentence(text) : isEnglishText(text))) return;
    if (!ts.isJsxText(node)) {
      // the English side of an inline he/en choice belongs to the Hebrew counter
      for (let up: ts.Node = node.parent; ts.isConditionalExpression(up) || ts.isParenthesizedExpression(up); up = up.parent) {
        if (ts.isConditionalExpression(up) && HEBREW.test(up.getText(sf))) return;
      }
      if (isAlreadyRead(node, sf) || inLanguagePair(node)) return;
    }
    seen.add(node);
    spots.push({ node, kind, where, sure });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxText(node)) {
      add(node, 'jsx', 'text', true);
    } else if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      for (const leaf of textLeaves(node.expression, false)) add(leaf, 'jsx', 'child', true);
    } else if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sf);
      if (VISIBLE_ATTRIBUTES.has(name)) {
        if (ts.isStringLiteral(node.initializer)) add(node.initializer, 'attribute', name, true);
        else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          for (const leaf of textLeaves(node.initializer.expression, true)) add(leaf, 'attribute', name, true);
        }
      }
    } else if (ts.isCallExpression(node)) {
      const callee = calleeText(node, sf);
      for (const { callee: match, args } of TEXT_CALLS) {
        if (!match.test(callee)) continue;
        for (const index of args) {
          const arg = node.arguments[index];
          if (arg) for (const leaf of textLeaves(arg, false)) add(leaf, 'call', callee, true, /^(save|run|act|move|onSave|failed|refuse|finish)$/.test(callee));
        }
      }
    } else if (ts.isPropertyAssignment(node)) {
      const name = propName(node);
      const record = isRecordObject(node.parent);
      const toastOptions = ts.isCallExpression(node.parent.parent) && /^(toast\b|safeConfirm)/.test(calleeText(node.parent.parent, sf));
      if (toastOptions || isLabelMap(node.parent)) for (const leaf of textLeaves(node.initializer, false)) add(leaf, 'property', toastOptions ? 'toast' : 'label map', name !== 'id' && name !== 'className');
      else if (VISIBLE_PROPS.has(name)) for (const leaf of textLeaves(node.initializer, true)) add(leaf, 'property', name, !record);
      else if (UNSURE_PROPS.has(name)) for (const leaf of textLeaves(node.initializer, true)) add(leaf, 'property', name, !record);
      else if (!DATA_PROPS.test(name)) for (const leaf of textLeaves(node.initializer, false)) add(leaf, 'property', name, !record, true);
    } else if (ts.isReturnStatement(node) && node.expression) {
      for (const leaf of textLeaves(node.expression, false)) add(leaf, 'sentence', 'return', true, !namesLabel(node));
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      for (const leaf of textLeaves(node.body, false)) add(leaf, 'sentence', 'arrow', true, !namesLabel(node));
    } else if ((ts.isVariableDeclaration(node) || ts.isBindingElement(node) || ts.isParameter(node)) && node.initializer) {
      const name = ts.isIdentifier(node.name) ? node.name.text : '';
      const label = ts.isVariableDeclaration(node) ? LABEL_NAME.test(name) : VISIBLE_ATTRIBUTES.has(name);
      if (!MACHINE_NAME.test(name)) for (const leaf of textLeaves(node.initializer, true)) add(leaf, 'sentence', label ? 'default' : 'const', true, !label);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      for (const leaf of textLeaves(node.right, false)) add(leaf, 'sentence', 'assign', true, true);
    } else if (ts.isNewExpression(node) && /Error$/.test(node.expression.getText(sf)) && node.arguments?.[0]) {
      for (const leaf of textLeaves(node.arguments[0], false)) add(leaf, 'sentence', 'Error', true, true);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return spots;
}

/** True when a returned text belongs to a function whose name says it makes words (`statusLabel`, `describeRule`). */
function namesLabel(node: ts.Node): boolean {
  for (let up: ts.Node | undefined = node; up && !ts.isSourceFile(up); up = up.parent) {
    if (ts.isFunctionDeclaration(up)) return !!up.name && (LABEL_NAME.test(up.name.text) || /^describe/.test(up.name.text));
    if ((ts.isArrowFunction(up) || ts.isFunctionExpression(up)) && ts.isVariableDeclaration(up.parent) && ts.isIdentifier(up.parent.name)) return LABEL_NAME.test(up.parent.name.text);
    if (ts.isArrowFunction(up) || ts.isFunctionExpression(up)) return false;
  }
  return false;
}

export function parseSource(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** A place's text as the lists show it: one line, values as `{…}`. */
export function spotText(node: ts.Node): string {
  return (ts.isJsxText(node) ? node.text : shownText(node as ts.Expression)).replace(/\s+/g, ' ').trim();
}

/**
 * `src/locales/not-text.json`: English that is data, not words for the screen — a stored account name, a rule's
 * saved name, an import file's column — by file, each with the reason. `*` stands for the whole file.
 */
export type NotText = Record<string, Record<string, string>>;

export function readNotText(rootDir = process.cwd()): NotText {
  const file = path.join(rootDir, 'src', 'locales', 'not-text.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as NotText : {};
}

export function isNotText(list: NotText, file: string, text: string): boolean {
  const entries = list[file];
  return !!entries && (Object.hasOwn(entries, '*') || Object.hasOwn(entries, text));
}

export function scanPlainSource(file: string, source: string): PlainFinding[] {
  const sf = parseSource(file, source);
  return plainSpots(sf).map(({ node, kind, where }) => ({
    file,
    line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
    text: spotText(node),
    kind,
    where,
  }));
}

/** Where a screen's words are written. `src/components/dev` is the component gallery; `src/lib` has its own rows. */
const SCREEN_ROOTS = ['src/components', 'src/core', 'src/hooks', 'src/extensions', 'src/App.tsx', 'src/main.tsx'];

export function screenSourceFiles(rootDir = process.cwd()): string[] {
  const out: string[] = [];
  const walk = (full: string) => {
    if (!fs.existsSync(full)) return;
    if (fs.statSync(full).isDirectory()) {
      const rel = path.relative(rootDir, full).split(path.sep).join('/');
      if (rel === 'src/components/dev' || rel.endsWith('/tests')) return;
      for (const entry of fs.readdirSync(full).sort((a, b) => (a < b ? -1 : 1))) walk(path.join(full, entry));
    } else if (/\.tsx?$/.test(full) && !/\.(test|d)\.tsx?$/.test(full)) out.push(path.relative(rootDir, full).split(path.sep).join('/'));
  };
  for (const root of SCREEN_ROOTS) walk(path.join(rootDir, root));
  return out;
}

export function plainEnglishText(rootDir = process.cwd()): { count: number; files: { file: string; count: number }[] } {
  const data = readNotText(rootDir);
  const files = screenSourceFiles(rootDir)
    .map(file => ({
      file,
      count: scanPlainSource(file, fs.readFileSync(path.join(rootDir, file), 'utf8')).filter(found => !isNotText(data, file, found.text)).length,
    }))
    .filter(entry => entry.count > 0)
    .sort((a, b) => b.count - a.count || (a.file < b.file ? -1 : 1));
  return { count: files.reduce((sum, entry) => sum + entry.count, 0), files };
}
