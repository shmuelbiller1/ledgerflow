import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { BASE_LANGUAGE, LANGUAGES } from '../src/locales/config';
import { areaPath, readAreaFile, writeAreaFile } from './i18n-files.js';

/**
 * `npm run i18n:convert <folder>` — moves a folder's English/Hebrew pairs into the text table (I18N-1).
 *
 * The move is mechanical on purpose: the pair is lifted as it is, so no wording changes, and the
 * English and Hebrew a screen shows are identical before and after (`src/tests/i18n-convert.test.ts`
 * checks that on every pattern). It recognises three shapes, because those are the three the screens
 * actually use:
 *
 *  1. a row of a table: `{ key: 'title', en: 'Reports', he: 'דוחות' }` — the pair is written to
 *     `src/locales/<language>/<area>.json` under the row's own key. The code is left alone and listed,
 *     because a reader reads `entry.en`/`entry.he` and rewiring it is a change a person should see.
 *  2. a choice: `language === 'he' ? 'דוחות' : 'Reports'` (or `he ? … : …`, `isHebrew ? … : …`) where
 *     exactly one side is Hebrew. The pair becomes a row and the choice becomes `t('<id>')`.
 *  3. nothing else. A conditional whose two sides are not one Hebrew and one English, an `en`/`he`
 *     pair with no key, or a file that already uses the name `t` for something else is **listed, not
 *     changed** — the script would rather leave a line to a person than guess at an identifier, a
 *     setting name or an amount format.
 *
 * Rewiring `t` itself is part of the move, and only where it is unambiguous: a file that already has
 * `t` from this area is reused; a component gets `const t = useArea(<area>)` as its first statement
 * (which is what downloads that area's language file); a plain `.ts` module gets
 * `const t = <area>.t` after its imports. Anything else is listed.
 *
 * Usage:
 *   npm run i18n:convert src/components/sales               # do it
 *   npm run i18n:convert src/components/sales --dry-run     # print the plan, change nothing
 *   npm run i18n:convert src/components/sales --area sales  # name the area (default: the folder's name)
 */

export interface ConvertRow {
  id: string;
  en: string;
  he: string;
}

export interface ConvertChange {
  file: string;
  line: number;
  id: string;
  en: string;
  he: string;
  /** `rewrite`: the pair becomes `t('<id>')`. `table`: the row is written and the code is listed. */
  action: 'rewrite' | 'table';
}

export interface ConvertUnsure {
  file: string;
  line: number;
  reason: string;
}

export interface ConvertReport {
  area: string;
  rows: ConvertRow[];
  changes: ConvertChange[];
  unsure: ConvertUnsure[];
  /** Locale files written (empty on a dry run). */
  written: string[];
  /** Source files rewritten (empty on a dry run). */
  rewritten: string[];
}

export interface ConvertOptions {
  rootDir?: string;
  /** Repo-relative folder to read, e.g. `src/components/sales`. */
  folder: string;
  /** Area name (the file under `src/locales/<language>/`); defaults to the folder's name. */
  area?: string;
  dryRun?: boolean;
  /** Only these languages are written for (a row is always written for English and Hebrew). */
  languages?: readonly string[];
}

const HEBREW = /[\u0590-\u05FF\uFB1D-\uFB4F]/;

export function hasHebrew(text: string): boolean {
  return HEBREW.test(text);
}

/**
 * A readable ID from English text: `Bill approval` → `bill.approval`, `Save & close` → `save.close`,
 * `Waiting for approval: a bill over the limit …` → `waiting.for.approval.a.bill` (cut at a word, so a
 * reader never sees half a word).
 */
export function slugId(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .split('.');
  const kept: string[] = [];
  for (const word of words) {
    if (kept.length >= 4) break;
    if ((kept.join('.') + '.' + word).length > 40) break;
    kept.push(word);
  }
  return kept.join('.') || 'text';
}

/** The identifier a folder's area module is imported as: `bill-approval` → `billApproval`. */
export function areaVariable(area: string): string {
  const camel = area.replace(/[-_.\s]+([a-z0-9])/g, (_all, char: string) => char.toUpperCase()).replace(/[^A-Za-z0-9]/g, '');
  const safe = /^[0-9]/.test(camel) ? `area${camel}` : camel;
  return safe || 'area';
}

function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

/** `language === 'he'`, `he ? …`, `isHebrew ? …`, `lang !== 'en'` is deliberately not listed. */
function isHebrewChoice(condition: string): boolean {
  return /(===|==)\s*['"]he['"]|['"]he['"]\s*(===|==)|\bhe\b|\bishe\b|\bhebrew\b/i.test(condition);
}

/**
 * The expressions that read the language the app is *showing* — the one `t(id)` will read.
 *
 * Anything else counts as somebody else's language and is left for a person: a helper handed a
 * language (`reminderDraft(..., 'he')`) or a screen given one as a prop means the caller chose it, so
 * turning the choice into `t(id)` would print the app's language where the caller's was meant. That
 * is a silent behaviour change, which is exactly what this script must not make.
 */
const APP_LANGUAGE_SOURCE =
  /\buseUIStore\b|\buseLanguage\s*\(|\bgetLanguage\s*\(|\bgetActiveLanguage\s*\(|\bcurrentLanguage\b|\bactiveLanguage\b|\bdocumentLanguage\b|\bi18n\.(?:language|resolvedLanguage)\b|\bdocumentElement\.lang\b/;

interface LanguageOrigin {
  ok: boolean;
  reason?: string;
}

const NOT_A_BINDING = new Set([
  'true', 'false', 'null', 'undefined', 'typeof', 'in', 'of', 'new', 'void', 'this', 'as', 'const', 'let', 'var',
]);

function identifiersIn(text: string): string[] {
  // the words inside quotes are the two texts, not a name to follow (`language === 'he'` follows `language`)
  const unquoted = text.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "''");
  return (unquoted.match(/[A-Za-z_$][\w$]*/g) ?? []).filter(word => !NOT_A_BINDING.has(word));
}

function bindingsIn(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap(element => (ts.isBindingElement(element) ? bindingsIn(element.name) : []));
}

/** Every place the file binds `name`, as a parameter (whoever calls chose it) or as a variable. */
function declarationsOf(parsed: ts.SourceFile, name: string): { asParameter: boolean; initializer?: string }[] {
  const found: { asParameter: boolean; initializer?: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isParameter(node) && bindingsIn(node.name).includes(name)) found.push({ asParameter: true });
    if (ts.isVariableDeclaration(node) && bindingsIn(node.name).includes(name)) {
      found.push({ asParameter: false, initializer: node.initializer?.getText(parsed) });
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

/**
 * Whether a choice's condition reads the app's language, following one `const he = language === 'he'`
 * back to where `language` itself comes from.
 */
function languageOrigin(condition: string, parsed: ts.SourceFile, depth = 0): LanguageOrigin {
  if (APP_LANGUAGE_SOURCE.test(condition)) return { ok: true };
  if (depth > 3) return { ok: false, reason: `the language comes from \`${condition}\`` };
  const reasons: string[] = [];
  for (const name of identifiersIn(condition)) {
    const declarations = declarationsOf(parsed, name);
    if (declarations.length === 0) {
      reasons.push(`\`${name}\` is not declared in this file`);
      continue;
    }
    if (declarations.some(declaration => declaration.asParameter)) {
      reasons.push(`\`${name}\` is a parameter — the caller picks the language`);
      continue;
    }
    const withValue = declarations.find(declaration => declaration.initializer);
    if (!withValue?.initializer) {
      reasons.push(`\`${name}\` has no value to read here`);
      continue;
    }
    if (APP_LANGUAGE_SOURCE.test(withValue.initializer)) return { ok: true };
    const inner = languageOrigin(withValue.initializer, parsed, depth + 1);
    if (inner.ok) return { ok: true };
    reasons.push(inner.reason ?? `the language comes from \`${withValue.initializer}\``);
  }
  return { ok: false, reason: reasons[0] ?? `the language comes from \`${condition}\`` };
}

function propertyName(node: ts.ObjectLiteralElementLike): string | undefined {
  if (!ts.isPropertyAssignment(node)) return undefined;
  if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) return node.name.text;
  return undefined;
}

interface FoundPair {
  kind: 'row' | 'choice';
  node: ts.Node;
  en: string;
  he: string;
  /** The row's own key, when the shape has one. */
  key?: string;
}

interface FileScan {
  file: string;
  source: string;
  pairs: FoundPair[];
  unsure: ConvertUnsure[];
  /** Hebrew string literals in the file, whether or not they sit in a pair this script knows. */
  hebrewLiterals: number;
}

function scanFile(rootDir: string, file: string): FileScan {
  const source = fs.readFileSync(file, 'utf8');
  const relative = path.relative(rootDir, file).split(path.sep).join('/');
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const lineOf = (node: ts.Node) => parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1;
  const pairs: FoundPair[] = [];
  const unsure: ConvertUnsure[] = [];
  let hebrewLiterals = 0;
  const countHebrew = (node: ts.Node): void => {
    const text = literalText(node);
    if (text !== undefined && hasHebrew(text)) hebrewLiterals++;
    ts.forEachChild(node, countHebrew);
  };
  countHebrew(parsed);

  const visit = (node: ts.Node): void => {
    if (ts.isConditionalExpression(node)) {
      const whenTrue = literalText(node.whenTrue);
      const whenFalse = literalText(node.whenFalse);
      if (whenTrue !== undefined && whenFalse !== undefined && hasHebrew(whenTrue) !== hasHebrew(whenFalse)) {
        if (isHebrewChoice(node.condition.getText(parsed))) {
          const en = hasHebrew(whenTrue) ? whenFalse : whenTrue;
          const he = hasHebrew(whenTrue) ? whenTrue : whenFalse;
          const origin = languageOrigin(node.condition.getText(parsed), parsed);
          if (origin.ok) pairs.push({ kind: 'choice', node, en, he });
          else {
            unsure.push({
              file: relative,
              line: lineOf(node),
              reason: `one side is Hebrew and one is English and the choice is a language choice, but ${origin.reason}, so \`t()\` would read the app's language instead of the one the caller asked for — left alone`,
            });
          }
        } else {
          unsure.push({
            file: relative,
            line: lineOf(node),
            reason: 'one side is Hebrew and one is English, but the condition does not say how it is a language choice — left alone',
          });
        }
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      const values = new Map<string, string>();
      let key: string | undefined;
      for (const property of node.properties) {
        const name = propertyName(property);
        if (!name) continue;
        const value = ts.isPropertyAssignment(property) ? literalText(property.initializer) : undefined;
        if (value === undefined) continue;
        if (name === 'en' || name === 'he') values.set(name, value);
        if (name === 'key' || name === 'id') key = value;
      }
      const en = values.get('en');
      const he = values.get('he');
      if (en !== undefined && he !== undefined && hasHebrew(he) && !hasHebrew(en)) {
        if (key) pairs.push({ kind: 'row', node, en, he, key });
        else {
          unsure.push({
            file: relative,
            line: lineOf(node),
            reason: 'an English/Hebrew pair with no `key` or `id` — a row needs an ID a person can read',
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);

  if (pairs.length === 0 && hebrewLiterals > 0) {
    unsure.push({
      file: relative,
      line: 1,
      reason: `${hebrewLiterals} Hebrew string${hebrewLiterals === 1 ? '' : 's'} in a shape this script does not recognise — left alone (a pair it knows is a \`{ key, en, he }\` row or a \`language === 'he' ? … : …\` choice)`,
    });
  }

  return { file: relative, source, pairs, unsure, hebrewLiterals };
}

/**
 * What the file already has: this app's area module (`hasAreaImport`), any binding called `t`
 * (`hasT` — the name must not be taken twice), and a `t` that is this table's
 * (`useArea(...)` or `<area>.t`, `hasTableT`).
 */
function existingTranslation(parsed: ts.SourceFile): {
  hasAreaImport: boolean;
  hasT: boolean;
  hasTableT: boolean;
  /** The area whose table the file's `t` reads, when the file says so (`useArea(purchases)`, `demo.t`). */
  tArea?: string;
} {
  let hasAreaImport = false;
  let hasT = false;
  let hasTableT = false;
  const areaOfImport = new Map<string, string>();
  const tAreas = new Set<string>();
  let tUnknown = false;
  const areaOfModule = (specifier: string): string | undefined =>
    /\/locales\/areas\//.test(specifier) ? specifier.slice(specifier.lastIndexOf('/') + 1) : undefined;
  const areaOfVariable = (name: string): string | undefined => areaOfImport.get(name);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const areaName = areaOfModule(node.moduleSpecifier.text);
      if (areaName) {
        hasAreaImport = true;
        const bindings = node.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          for (const specifier of bindings.elements) areaOfImport.set(specifier.name.text, areaName);
        }
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 't') {
      hasT = true;
      const init = node.initializer;
      if (init && (ts.isCallExpression(init) || ts.isPropertyAccessExpression(init))) {
        hasTableT = true;
        const argument = ts.isCallExpression(init) ? init.arguments[0] : undefined;
        const source =
          argument && ts.isIdentifier(argument)
            ? areaOfVariable(argument.text)
            : ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression)
              ? areaOfVariable(init.expression.text)
              : undefined;
        if (source) tAreas.add(source);
        else tUnknown = true;
      }
    }
    // a parameter, a function name or an import called `t` is somebody else's `t`
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text === 't') hasT = true;
    if (ts.isFunctionDeclaration(node) && node.name?.text === 't') hasT = true;
    if (ts.isImportSpecifier(node) && node.name.text === 't') hasT = true;
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  // one area, and nothing it could not follow — otherwise which table `t` reads is a guess
  const tArea = !tUnknown && tAreas.size === 1 ? [...tAreas][0] : undefined;
  return { hasAreaImport, hasT, hasTableT, tArea };
}

/**
 * The component around a node: the nearest enclosing function with a capitalised name.
 *
 * It keeps walking outward rather than stopping at the first function, because most of a screen's
 * choices sit inside inner arrows and callbacks (`const nameOf = (uid) => …`) whose own name says
 * nothing — the hook belongs at the top of the component that contains them, where `t` is then in
 * scope for the inner function too.
 */
function enclosingComponent(node: ts.Node): { node: ts.FunctionLikeDeclaration; name: string } | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current) || ts.isArrowFunction(current) || ts.isMethodDeclaration(current)) {
      const name =
        (ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current)) && current.name
          ? current.name.text
          : current.parent && ts.isVariableDeclaration(current.parent) && ts.isIdentifier(current.parent.name)
            ? current.parent.name.text
            : '';
      if (name && /^[A-Z]/.test(name)) return { node: current, name };
    }
    current = current.parent;
  }
  return undefined;
}

/**
 * A `const he = language === 'he'` (or `isHebrew`) whose every use was a rewritten choice.
 *
 * The rewrite leaves the flag declared and unused, which lint catches; saying so here is the
 * difference between "the tool did the move" and "the tool left a line that will not compile".
 */
function unusedLanguageFlags(
  parsed: ts.SourceFile,
  replacements: { start: number; end: number }[]
): { name: string; line: number }[] {
  const flags: { name: string; declaration: number; nameStart: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      /^(he|isHe|isHebrew|hebrew)$/i.test(node.name.text) &&
      node.initializer &&
      isHebrewChoice(node.initializer.getText(parsed))
    ) {
      flags.push({ name: node.name.text, declaration: node.getStart(parsed), nameStart: node.name.getStart(parsed) });
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  const unused: { name: string; line: number }[] = [];
  for (const flag of flags) {
    let used = false;
    const check = (node: ts.Node): void => {
      if (used) return;
      if (ts.isIdentifier(node) && node.text === flag.name && node.getStart(parsed) !== flag.nameStart) {
        const at = node.getStart(parsed);
        const insideRewritten = replacements.some(range => at >= range.start && at < range.end);
        if (!insideRewritten) used = true;
      }
      ts.forEachChild(node, check);
    };
    check(parsed);
    if (!used) unused.push({ name: flag.name, line: parsed.getLineAndCharacterOfPosition(flag.declaration).line + 1 });
  }
  return unused;
}

function lastImportEnd(parsed: ts.SourceFile): number {
  let end = 0;
  for (const statement of parsed.statements) {
    if (ts.isImportDeclaration(statement)) end = statement.getEnd();
  }
  return end;
}

function indentAt(source: string, position: number): string {
  const lineStart = source.lastIndexOf('\n', position) + 1;
  const match = /^[ \t]*/.exec(source.slice(lineStart, position));
  return match ? match[0] : '';
}

/**
 * Reads a folder, writes the pairs it recognises into the table, and rewires the choices it can rewire.
 * Returns what it did (and what it left for a person); writes nothing when `dryRun`.
 */
export function convertFolder(options: ConvertOptions): ConvertReport {
  const rootDir = options.rootDir ?? process.cwd();
  const folder = options.folder.replace(/^\.\//, '').replace(/\\/g, '/');
  const area = options.area ?? path.basename(folder);
  const languages = options.languages ?? LANGUAGES;
  const report: ConvertReport = { area, rows: [], changes: [], unsure: [], written: [], rewritten: [] };

  const folderPath = path.join(rootDir, folder);
  if (!fs.existsSync(folderPath)) throw new Error(`No such folder: ${folder}`);

  const files = walk(folderPath).filter(file => /\.tsx?$/.test(file) && !file.includes('.test.') && !file.endsWith('.d.ts'));
  const scans = files.map(file => scanFile(rootDir, file));
  for (const scan of scans) report.unsure.push(...scan.unsure);

  // rows already in the table for this area keep their ID, so a second run adds nothing twice
  const existing = new Map<string, ConvertRow>();
  const englishBefore = readAreaFile(rootDir, BASE_LANGUAGE, area);
  for (const language of languages) {
    if (language === (BASE_LANGUAGE as string)) continue;
    for (const [id, he] of Object.entries(readAreaFile(rootDir, language, area))) {
      const en = englishBefore[id];
      if (en !== undefined) existing.set(`${id}\u0000${en}\u0000${he}`, { id, en, he });
    }
  }
  const byPair = new Map<string, ConvertRow>(existing);
  const byId = new Map<string, ConvertRow>();
  for (const row of byPair.values()) byId.set(row.id, row);

  const idFor = (pair: { en: string; he: string }, key?: string): string => {
    const pairKey = `${key ?? ''}\u0000${pair.en}\u0000${pair.he}`;
    const found = byPair.get(pairKey);
    if (found) return found.id;
    // A row of an existing table keeps its own key as its ID (its readers look rows up by it), and a
    // choice gets a readable ID from its English.
    const base = key ? key.trim() : slugId(pair.en);
    let id = base;
    // a row is reused only when both texts match: the same English with a different Hebrew wording is a
    // different row, and reusing the ID would overwrite the first wording instead of keeping both
    for (let n = 2; byId.has(id) && (byId.get(id)?.en !== pair.en || byId.get(id)?.he !== pair.he); n++) id = `${base}-${n}`;
    const row: ConvertRow = { id, en: pair.en, he: pair.he };
    byPair.set(pairKey, row);
    byId.set(id, row);
    report.rows.push(row);
    return id;
  };

  for (const scan of scans) {
    const parsed = ts.createSourceFile(scan.file, scan.source, ts.ScriptTarget.Latest, true, scan.file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const wiring = existingTranslation(parsed);
    if (wiring.hasTableT && wiring.tArea !== area) {
      // The rows would be written to this conversion's area while the screen reads another table's row
      // with the same ID — a duplicate that type-checks and shows unrelated words.
      const reads = wiring.tArea ? `the \`${wiring.tArea}\` table` : 'a table it imports, but not this one';
      report.unsure.push({
        file: scan.file,
        line: 1,
        reason: `the file already reads ${reads}, and these rows would go to \`${area}\` — nothing was changed; ${
          wiring.tArea
            ? `run \`npm run i18n:convert ${folder} --area ${wiring.tArea}\` so they land in the table it reads`
            : 'wire it by hand'
        }`,
      });
      continue;
    }
    if (wiring.hasT && !wiring.hasTableT) {
      const first = scan.pairs[0];
      report.unsure.push({
        file: scan.file,
        line: first ? parsed.getLineAndCharacterOfPosition(first.node.getStart(parsed)).line + 1 : 1,
        reason: 'the file already uses a name `t` that is not this table\'s — its pairs are written as rows; wire them by hand',
      });
      for (const pair of scan.pairs) {
        const id = idFor(pair, pair.key);
        const line = parsed.getLineAndCharacterOfPosition(pair.node.getStart(parsed)).line + 1;
        report.changes.push({ file: scan.file, line, id, en: pair.en, he: pair.he, action: 'table' });
      }
      continue;
    }
    const replacements: { start: number; end: number; text: string }[] = [];
    const insertions: { at: number; text: string }[] = [];
    const hookedFunctions = new Set<ts.FunctionLikeDeclaration>();
    let needsHook = false;
    let needsModuleT = false;

    for (const pair of scan.pairs) {
      const id = idFor(pair, pair.key);
      const line = parsed.getLineAndCharacterOfPosition(pair.node.getStart(parsed)).line + 1;
      if (pair.kind === 'row') {
        report.changes.push({ file: scan.file, line, id, en: pair.en, he: pair.he, action: 'table' });
        continue;
      }
      const alreadyWired = wiring.hasTableT && wiring.tArea === area;
      const component = alreadyWired ? undefined : enclosingComponent(pair.node);
      replacements.push({ start: pair.node.getStart(parsed), end: pair.node.getEnd(), text: `t('${id}')` });
      report.changes.push({ file: scan.file, line, id, en: pair.en, he: pair.he, action: 'rewrite' });
      if (alreadyWired) {
        // the file already reads this area's table; only the words move
      } else if (component) {
        hookedFunctions.add(component.node);
        needsHook = true;
      } else {
        // a plain module (or a plain function): one module-level `t` serves the whole file
        needsModuleT = true;
      }
    }

    if (replacements.length === 0) continue;

    const areaVar = areaVariable(area);
    const areaModule = path.posix.join('src/locales/areas', area);
    const relativeArea = path.posix
      .relative(path.posix.dirname(scan.file), areaModule)
      .replace(/^(?!\.)/, './');
    const relativeHook = path.posix.relative(path.posix.dirname(scan.file), 'src/locales/useArea').replace(/^(?!\.)/, './');

    if (!wiring.hasAreaImport || needsModuleT) {
      const lines: string[] = [];
      if (!wiring.hasAreaImport) {
        if (needsHook) lines.push(`import { useArea } from '${relativeHook}';`);
        lines.push(`import { ${areaVar} } from '${relativeArea}';`);
      }
      if (needsModuleT) lines.push(`const t = ${areaVar}.t;`);
      insertions.push({ at: lastImportEnd(parsed), text: `\n${lines.join('\n')}` });
    }
    for (const fn of hookedFunctions) {
      const body = fn.body;
      if (!body || !ts.isBlock(body)) {
        report.unsure.push({ file: scan.file, line: parsed.getLineAndCharacterOfPosition(fn.getStart(parsed)).line + 1,
          reason: 'the component has no block body to put `const t = useArea(…);` at the top of — left alone' });
        continue;
      }
      const indent = `${indentAt(scan.source, fn.getStart(parsed))}  `;
      insertions.push({ at: body.getStart(parsed) + 1, text: `\n${indent}const t = useArea(${areaVar});` });
    }

    for (const unused of unusedLanguageFlags(parsed, replacements)) {
      report.unsure.push({
        file: scan.file,
        line: unused.line,
        reason: `\`${unused.name}\` only chose between the two texts (the rows do that now) — remove the unused line`,
      });
    }

    let next = scan.source;
    const edits = [...replacements.map(edit => ({ at: edit.start, remove: edit.end - edit.start, text: edit.text })),
      ...insertions.map(insert => ({ at: insert.at, remove: 0, text: insert.text }))]
      .sort((a, b) => b.at - a.at);
    for (const edit of edits) next = next.slice(0, edit.at) + edit.text + next.slice(edit.at + edit.remove);
    if (next !== scan.source) {
      report.rewritten.push(scan.file);
      if (!options.dryRun) fs.writeFileSync(path.join(rootDir, scan.file), next);
    }
  }

  if (report.rows.length > 0) {
    const englishTable = readAreaFile(rootDir, BASE_LANGUAGE, area);
    const hebrewTable = readAreaFile(rootDir, 'he', area);
    for (const row of report.rows) {
      englishTable[row.id] = row.en;
      hebrewTable[row.id] = row.he;
    }
    for (const language of languages) {
      const file = areaPath(rootDir, language, area);
      // a language nobody has translated yet gets no file: English and Hebrew are the two this script
      // moves between, and an empty `es/` folder would make `npm run i18n:export` look translated
      if (language !== BASE_LANGUAGE && language !== 'he' && !fs.existsSync(path.dirname(file))) continue;
      const table = language === BASE_LANGUAGE ? englishTable : language === 'he' ? hebrewTable : readAreaFile(rootDir, language, area);
      if (options.dryRun) {
        report.written.push(file);
        continue;
      }
      if (!fs.existsSync(path.dirname(file))) fs.mkdirSync(path.dirname(file), { recursive: true });
      if (language !== BASE_LANGUAGE) {
        for (const id of Object.keys(englishTable)) if (table[id] === undefined) table[id] = '';
      }
      writeAreaFile(rootDir, language, area, table);
      report.written.push(file);
    }
    if (!options.dryRun) ensureAreaModule(rootDir, area);
  }

  report.rows.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  report.changes.sort((a, b) => a.file.localeCompare(b.file, 'en') || a.line - b.line);
  report.unsure.sort((a, b) => a.file.localeCompare(b.file, 'en') || a.line - b.line);
  return report;
}

/** Creates `src/locales/areas/<area>.ts` when the area is new, so `useArea(<area>)` compiles. Returns the file. */
function ensureAreaModule(rootDir: string, area: string): string | undefined {
  const file = path.join(rootDir, 'src/locales/areas', `${area}.ts`);
  if (fs.existsSync(file)) return undefined;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const areaVar = areaVariable(area);
  fs.writeFileSync(
    file,
    `import en from '../${BASE_LANGUAGE}/${area}.json';\nimport { defineArea } from '../area';\n\n/** ${area}: moved by \`npm run i18n:convert\` (I18N-1). The English column travels with the screens that import this. */\nexport const ${areaVar} = defineArea('${area}', en);\n`
  );
  return file;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', '__snapshots__'].includes(entry.name)) out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out.sort((a, b) => a.localeCompare(b, 'en'));
}
