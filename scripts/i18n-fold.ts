/**
 * I18N-2: move a table written in TypeScript into the text table's JSON files.
 *
 * A legacy table is an English/Hebrew pair per key, written inline in a `.ts` file: an array of
 * `{ key, en, he }` rows, or an object of `{ key: { en, he } }`. This tool lifts the words out, one
 * column per language (`src/locales/en/<area>.json`, `src/locales/he/<area>.json` — the table's own
 * format), and rewrites the module to read the columns back through `areaRows` / `areaMap`, so the
 * callers do not change at all and not one word changes.
 *
 * It prints what it did and refuses anything it cannot do exactly: a duplicate key (two rows would
 * become one), a row whose text is not a plain string, a value it does not recognise.
 *
 *   npx tsx scripts/i18n-fold.ts            # what it would do
 *   npx tsx scripts/i18n-fold.ts --apply    # write the files and the modules
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

interface FoldSpec {
  file: string;
  area: string;
  /** The declaration to fold: a top-level name, then property names (`REPORTS_TRANSLATION_BUNDLE.strings`). */
  at: string[];
  /**
   * The rows are an argument of the declaration's call (`screenTextPart('transactions', [ … ])`):
   * the index of that argument.
   */
  argument?: number;
}

const SPECS: FoldSpec[] = [
  { file: 'src/lib/i18n/reportTranslationsShared.ts', area: 'reports-shared', at: ['SHARED_REPORT_STRINGS'] },
  { file: 'src/lib/i18n/reportTranslationsMore9.ts', area: 'reports-more9', at: ['REPORT_STRINGS_9'] },
  { file: 'src/lib/i18n/reportTranslationsMore8.ts', area: 'reports-more8', at: ['REPORT_STRINGS_8'] },
  { file: 'src/lib/i18n/reportTranslationsMore7.ts', area: 'reports-more7', at: ['REPORT_STRINGS_7'] },
  { file: 'src/lib/i18n/reportTranslationsMore6.ts', area: 'reports-more6', at: ['REPORT_STRINGS_6'] },
  { file: 'src/lib/i18n/reportTranslationsMore5.ts', area: 'reports-more5', at: ['REPORT_STRINGS_5'] },
  { file: 'src/lib/i18n/reportTranslationsMore4.ts', area: 'reports-more4', at: ['FIFTH_REPORT_STRINGS'] },
  { file: 'src/lib/i18n/reportTranslationsMore3.ts', area: 'reports-more3', at: ['LAST_REPORT_STRINGS'] },
  { file: 'src/lib/i18n/reportTranslationsMore2.ts', area: 'reports-more2', at: ['EVEN_MORE_REPORT_STRINGS'] },
  { file: 'src/lib/i18n/reportTranslationsMore.ts', area: 'reports-r11', at: ['R11_REPORT_STRINGS'] },
  { file: 'src/lib/i18n/reportTranslationsMore.ts', area: 'reports-more', at: ['MORE_REPORT_STRINGS'] },
  { file: 'src/lib/i18n/reportTranslations.ts', area: 'reports-main', at: ['REPORTS_TRANSLATION_BUNDLE', 'strings'] },
  { file: 'src/lib/i18n/overviewTranslations.ts', area: 'overview', at: ['SCREEN_STRINGS'] },
  { file: 'src/lib/i18n/onboardingTranslations.ts', area: 'onboarding', at: ['STRINGS'] },
  { file: 'src/lib/i18n/setupTranslations.ts', area: 'setup', at: ['SETUP_STRINGS'] },
  // Not in the list: `src/lib/i18n/screenTranslations.ts`'s eleven per-screen arrays. They were folded
  // into eleven areas, then merged into one (`screen-strings`, ids `<screen>.<key>` and `name.<screen>`):
  // each extra JSON file is a chunk in the preload list of every screen that imports the table, which
  // cost 58 KB of the bundle for 343 rows. The merge is in that module's `stringsOf`.
  // the screens' smaller text parts (G-6 round 2): a `screenTextPart('<screen>', [ … ])` per surface
  { file: 'src/lib/i18n/screens/attachmentsText.ts', area: 'screen-transactions-attachments', at: ['ATTACHMENTS_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/auditTrailText.ts', area: 'screen-forensics-audit-trail', at: ['AUDIT_TRAIL_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/budgetsText.ts', area: 'screen-planning-budgets', at: ['BUDGETS_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/dashboardText.ts', area: 'screen-overview-dashboard', at: ['DASHBOARD_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/dataHealthText.ts', area: 'screen-forensics-data-health', at: ['DATA_HEALTH_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/drillDownText.ts', area: 'screen-transactions-drill-down', at: ['DRILL_DOWN_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/forecastText.ts', area: 'screen-planning-forecast', at: ['FORECAST_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/forensicAuditText.ts', area: 'screen-forensics-audit', at: ['FORENSIC_AUDIT_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/helpViewText.ts', area: 'screen-help-view', at: ['HELP_VIEW_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/journalToolbarText.ts', area: 'screen-transactions-journal-toolbar', at: ['JOURNAL_TOOLBAR_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/linkedRecordText.ts', area: 'screen-transactions-linked-record', at: ['LINKED_RECORD_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/recordNotesText.ts', area: 'screen-transactions-record-notes', at: ['RECORD_NOTES_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/settingsText.ts', area: 'screen-settings', at: ['SETTINGS_TEXT'], argument: 1 },
  { file: 'src/lib/i18n/screens/supportViewText.ts', area: 'screen-support', at: ['SUPPORT_VIEW_TEXT'], argument: 1 },
];

interface Row {
  key: string;
  en: string;
  he: string;
}

function literal(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

function propertyOf(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const key = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined;
    if (key === name) return property.initializer;
  }
  return undefined;
}

/** The node a spec points at: a top-level declaration, then the properties named after it. */
function locate(parsed: ts.SourceFile, spec: FoldSpec): ts.Expression | undefined {
  let node: ts.Node | undefined;
  for (const statement of parsed.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === spec.at[0]) node = declaration.initializer;
    }
  }
  if (spec.argument !== undefined) {
    const call = unwrap(node);
    if (!call || !ts.isCallExpression(call)) return undefined;
    return unwrap(call.arguments[spec.argument]);
  }
  for (const step of spec.at.slice(1)) {
    node = unwrap(node);
    if (!node || !ts.isObjectLiteralExpression(node)) return undefined;
    node = propertyOf(node, step);
  }
  return unwrap(node) as ts.Expression | undefined;
}

/** `{ … } as const`, `(…)`, `{…} satisfies X` — the value is inside. */
function unwrap(node: ts.Node | undefined): ts.Node | undefined {
  let current = node;
  while (current && (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current) || ts.isTypeAssertionExpression(current))) {
    current = current.expression;
  }
  return current;
}

function camel(area: string): string {
  return area.replace(/-([a-z0-9])/g, (_all, char: string) => char.toUpperCase());
}

interface Folded {
  spec: FoldSpec;
  rows: Row[];
  /** The array's own order: `'rows'` where the folded rows sat, or a spread as it was written. */
  sequence: ('rows' | string)[];
  kind: 'array' | 'map';
  indent: string;
  start: number;
  end: number;
}

function readRows(spec: FoldSpec, root: string): Folded | undefined {
  const full = path.join(root, spec.file);
  const source = fs.readFileSync(full, 'utf8');
  const parsed = ts.createSourceFile(full, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const node = locate(parsed, spec);
  if (!node) throw new Error(`${spec.file}: no declaration at ${spec.at.join('.')}`);
  // already moved (the module reads `areaRows(…)` now): a second run adds nothing twice
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^area(Rows|Map)$/.test(node.expression.text)) {
    console.log(`  ${spec.area}: already in the table`);
    return undefined;
  }
  const rows: Row[] = [];
  const sequence: ('rows' | string)[] = [];
  const add = (row: Row) => {
    if (rows.some(existing => existing.key === row.key)) {
      throw new Error(`${spec.file}: the key \`${row.key}\` appears twice — folding it would lose a row`);
    }
    rows.push(row);
  };
  // `[… ] as const` is the same table: the assertion goes with the literal, and `as const` on the call
  // this tool writes instead is a TypeScript error (TS1355), so the range covers it.
  const assertion = /^\s+as const\b/.exec(source.slice(node.getEnd()));
  const end = node.getEnd() + (assertion ? assertion[0].length : 0);
  const lineStart = source.lastIndexOf('\n', node.getStart(parsed)) + 1;
  const indent = /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? '  ';

  if (ts.isArrayLiteralExpression(node)) {
    for (const element of node.elements) {
      if (ts.isSpreadElement(element)) {
        sequence.push(element.getText(parsed));
        continue;
      }
      if (!ts.isObjectLiteralExpression(element)) throw new Error(`${spec.file}: a row that is not an object literal`);
      const key = literal(propertyOf(element, 'key'));
      const en = literal(propertyOf(element, 'en'));
      const he = literal(propertyOf(element, 'he'));
      if (key === undefined || en === undefined || he === undefined) {
        throw new Error(`${spec.file}: a row without plain \`key\`/\`en\`/\`he\` strings`);
      }
      add({ key, en, he });
      if (sequence[sequence.length - 1] !== 'rows') sequence.push('rows');
    }
    // An array that holds only spreads is what this tool leaves behind on a second run: nothing left to
    // fold, and writing an empty file would delete the rows it moved the first time.
    if (rows.length === 0) {
      console.log(`  ${spec.area}: nothing left to fold`);
      return undefined;
    }
    return { spec, rows, sequence, kind: 'array', indent, start: node.getStart(parsed), end };
  }

  if (ts.isObjectLiteralExpression(node)) {
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) throw new Error(`${spec.file}: an entry that is not a pair`);
      const key = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) ? property.name.text : undefined;
      if (key === undefined || !ts.isObjectLiteralExpression(property.initializer)) {
        throw new Error(`${spec.file}: an entry without a name or without \`{ en, he }\``);
      }
      const en = literal(propertyOf(property.initializer, 'en'));
      const he = literal(propertyOf(property.initializer, 'he'));
      if (en === undefined || he === undefined) throw new Error(`${spec.file}: \`${key}\` without plain en/he strings`);
      add({ key, en, he });
    }
    // An array that holds only spreads is what this tool leaves behind on a second run: nothing left to
    // fold, and writing an empty file would delete the rows it moved the first time.
    if (rows.length === 0) {
      console.log(`  ${spec.area}: nothing left to fold`);
      return undefined;
    }
    return { spec, rows, sequence, kind: 'map', indent, start: node.getStart(parsed), end };
  }

  throw new Error(`${spec.file}: ${spec.at.join('.')} is neither an array of rows nor a map of pairs`);
}

function writeJson(root: string, language: 'en' | 'he', area: string, rows: Row[]): string {
  // The columns go to one of two fixed directories, and an area name is a slug from SPECS — never a
  // path: `area` reaches the file name below, so anything but a plain slug stops the run here.
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(area)) throw new Error(`not an area name: ${area}`);
  const file = path.join(root, 'src/locales', language === 'en' ? 'en' : 'he', `${area}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const table: Record<string, string> = {};
  for (const row of rows) table[row.key] = row[language];
  fs.writeFileSync(file, `${JSON.stringify(table, null, 2)}\n`);
  return path.relative(root, file).split(path.sep).join('/');
}

function importsFor(root: string, spec: FoldSpec, helper: 'areaRows' | 'areaMap', withHelper: boolean): string[] {
  const dir = path.posix.dirname(spec.file);
  const relative = (target: string) => {
    const value = path.posix.relative(dir, target);
    return value.startsWith('.') ? value : `./${value}`;
  };
  const lines = [
    `import en${camel(spec.area).replace(/^./, char => char.toUpperCase())} from '${relative(`src/locales/en/${spec.area}.json`)}';`,
    `import he${camel(spec.area).replace(/^./, char => char.toUpperCase())} from '${relative(`src/locales/he/${spec.area}.json`)}';`,
    `import { ${camel(spec.area)} } from '${relative(`src/locales/areas/${spec.area}`)}';`,
  ];
  if (withHelper) lines.push(`import { ${helper} } from '${relative('src/lib/i18n/fromJson')}';`);
  return lines;
}

function main(): void {
  const root = process.cwd();
  const apply = process.argv.includes('--apply');
  const folds = SPECS.map(spec => readRows(spec, root)).filter((fold): fold is Folded => fold !== undefined);
  const byFile = new Map<string, Folded[]>();
  for (const fold of folds) byFile.set(fold.spec.file, [...(byFile.get(fold.spec.file) ?? []), fold]);

  let totalRows = 0;
  for (const [file, list] of byFile) {
    const full = path.join(root, file);
    let source = fs.readFileSync(full, 'utf8');
    const replacements: { start: number; end: number; text: string }[] = [];
    const helpers = new Set<'areaRows' | 'areaMap'>();
    for (const fold of list) {
      totalRows += fold.rows.length;
      const enVar = `en${camel(fold.spec.area).replace(/^./, char => char.toUpperCase())}`;
      const heVar = `he${camel(fold.spec.area).replace(/^./, char => char.toUpperCase())}`;
      helpers.add(fold.kind === 'map' ? 'areaMap' : 'areaRows');
      let text: string;
      const areaVar = camel(fold.spec.area);
      if (fold.kind === 'map') text = `areaMap(${areaVar}, ${enVar}, ${heVar})`;
      else if (fold.sequence.length > 1) {
        const lines = fold.sequence.map(step =>
          step === 'rows' ? `...areaRows(${areaVar}, ${enVar}, ${heVar})` : step
        );
        text = `[\n${lines.map(line => `${fold.indent}  ${line},`).join('\n')}\n${fold.indent}]`;
      } else text = `areaRows(${areaVar}, ${enVar}, ${heVar})`;
      replacements.push({ start: fold.start, end: fold.end, text });
      if (apply) {
        const en = writeJson(root, 'en', fold.spec.area, fold.rows);
        const he = writeJson(root, 'he', fold.spec.area, fold.rows);
        console.log(`  ${fold.spec.area}: ${fold.rows.length} rows → ${en}, ${he}`);
      } else {
        console.log(`  ${fold.spec.area}: ${fold.rows.length} rows (would write two files)`);
      }
    }
    replacements.sort((a, b) => b.start - a.start);
    for (const replacement of replacements) {
      source = source.slice(0, replacement.start) + replacement.text + source.slice(replacement.end);
    }
    const importLines: string[] = [];
    for (const helper of helpers) importLines.push(...importsFor(root, list[0].spec, helper, true).slice(-1));
    for (const fold of list) importLines.unshift(...importsFor(root, fold.spec, 'areaRows', false));
    // after the last existing import
    const parsedAfter = ts.createSourceFile(full, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let insertAt = 0;
    for (const statement of parsedAfter.statements) if (ts.isImportDeclaration(statement)) insertAt = statement.getEnd();
    const block = `\n${importLines.join('\n')}`;
    source = source.slice(0, insertAt) + block + source.slice(insertAt);
    if (apply) fs.writeFileSync(full, source);
    console.log(`${apply ? 'wrote' : 'would write'} ${file} (${list.length} table${list.length === 1 ? '' : 's'})`);
  }
  console.log(`${apply ? 'folded' : 'would fold'} ${totalRows} rows in ${byFile.size} files`);
}

main();
