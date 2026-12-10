/**
 * G-22: the English text each screen still prints that no translation table holds.
 *
 * The Accessibility & language panel's catalogue check (`auditScreenTranslations`) sees only the strings that are
 * in a table. This reads the source instead: for every screen in `src/config/registry.tsx` it follows the screen's
 * component and the components it imports (inside `src/components`), and lists the words a reader sees that are
 * written straight into the code:
 *  - text between JSX tags (`<h1>Journal Entries</h1>`),
 *  - a plain string given to a visible attribute (`placeholder`, `title`, `aria-label`, `alt`, `label`, …),
 *  - a plain string placed as a child (`{'Save'}`, `{busy ? 'Saving…' : 'Save'}`).
 * A string with Hebrew letters, or the English side of a choice whose other side has Hebrew
 * (`language === 'he' ? 'שמירה' : 'Save'`), is translated where it is written and is counted apart as "inline".
 * What a table returns (`text('key', 'Fallback')`) is a call, not a literal, so it is not listed.
 *
 * Limits, stated in the panel too: text built in `src/lib`, numbers and record values are not seen, and a string
 * that is never shown (a branch that cannot run) is still listed. It finds what is untranslated; it does not judge
 * a translation.
 *
 * The build writes the result to `dist/screen-text-coverage.json` (vite.config.ts), a file the panel fetches
 * when opened — it is not JavaScript, so it costs the bundle budgets nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { byCodeUnit, type CompactScreenTextReport } from '../src/lib/i18n/screenTextCoverage';
import { SCREEN_TEXT_PARTS } from '../src/lib/i18n/screens';
import type { ScreenTextPart } from '../src/lib/i18n/screenTextPart';
import type { ScreenTextPartsFile } from '../src/lib/i18n/baseScreenTranslations';

export interface ScreenTextFinding {
  /** repository path, forward slashes */
  file: string;
  line: number;
  text: string;
}

export interface ScreenTextCoverage {
  screenId: string;
  /** the screen's entry component, repository path */
  entry: string;
  /** components scanned for this screen (the entry and what it imports inside src/components) */
  files: number;
  /** English written straight into the code with no Hebrew beside it */
  untranslated: ScreenTextFinding[];
  /** strings translated where they are written (a Hebrew literal, or the English side of an he/en choice) */
  inline: number;
}

export interface ScreenTextReport {
  version: 1;
  screens: ScreenTextCoverage[];
}

export type { CompactScreenTextReport };

/** Attributes whose plain string value a reader sees or hears. */
const VISIBLE_ATTRIBUTES = new Set([
  'placeholder', 'title', 'aria-label', 'aria-description', 'alt', 'label', 'header', 'heading', 'description',
  'emptyMessage', 'emptyTitle', 'emptyDescription', 'caption', 'subtitle', 'helperText', 'tooltip', 'confirmLabel',
  'cancelLabel', 'submitLabel', 'actionLabel', 'what', 'hint', 'srLabel', 'buttonLabel', 'loadingLabel',
]);

const HEBREW = /\p{Script=Hebrew}/u;
const LATIN_WORD = /[A-Za-z]{2,}/;

/** Words a reader reads: two Latin letters in a row, and not a class list, a path, a key or a CSS value. */
export function isReaderText(value: string): boolean {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!LATIN_WORD.test(text)) return false;
  if (/^[a-z0-9]+([._:/-][a-z0-9]+)+$/i.test(text)) return false; // keys, paths, ids: `sales.title`, `a/b`
  if (/^(https?:|mailto:|#|\/)/.test(text)) return false;
  return true;
}

type Kind = 'untranslated' | 'inline';

/** A plain string, or a template with its filled-in parts shown as `{…}` (`${n} selected` reads `{…} selected`). */
function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map(span => `{…}${span.literal.text}`)].join('');
  return undefined;
}

/** The English and Hebrew sides of `cond ? a : b` when both are plain strings. */
function sidesOf(node: ts.Expression): Array<{ node: ts.Node; text: string; sibling?: string }> {
  const expr = ts.isParenthesizedExpression(node) ? node.expression : node;
  if (ts.isConditionalExpression(expr)) {
    const whenTrue = literalText(expr.whenTrue);
    const whenFalse = literalText(expr.whenFalse);
    const out: Array<{ node: ts.Node; text: string; sibling?: string }> = [];
    if (whenTrue !== undefined) out.push({ node: expr.whenTrue, text: whenTrue, sibling: whenFalse });
    else out.push(...sidesOf(expr.whenTrue));
    if (whenFalse !== undefined) out.push({ node: expr.whenFalse, text: whenFalse, sibling: whenTrue });
    else out.push(...sidesOf(expr.whenFalse));
    return out;
  }
  if (ts.isBinaryExpression(expr) && (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || expr.operatorToken.kind === ts.SyntaxKind.BarBarToken || expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
    return [...(expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? [] : sidesOf(expr.left)), ...sidesOf(expr.right)];
  }
  const text = literalText(expr);
  return text === undefined ? [] : [{ node: expr, text }];
}

/** The reader text one source file writes straight into its JSX. */
export function scanSource(fileName: string, source: string): { untranslated: ScreenTextFinding[]; inline: number } {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const untranslated: ScreenTextFinding[] = [];
  let inline = 0;
  const record = (node: ts.Node, raw: string, kind: Kind) => {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!isReaderText(text)) return;
    if (kind === 'inline' || HEBREW.test(text)) { inline += 1; return; }
    untranslated.push({ file: fileName, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text });
  };
  const recordSides = (expr: ts.Expression) => {
    for (const side of sidesOf(expr)) record(side.node, side.text, side.sibling !== undefined && HEBREW.test(side.sibling) ? 'inline' : 'untranslated');
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      record(node, node.text, 'untranslated');
    } else if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      recordSides(node.expression);
    } else if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sf);
      if (VISIBLE_ATTRIBUTES.has(name)) {
        if (ts.isStringLiteral(node.initializer)) record(node.initializer, node.initializer.text, 'untranslated');
        else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) recordSides(node.initializer.expression);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { untranslated, inline };
}

/** Every module a file imports, re-exports or loads lazily (`import('./X')`), read by TypeScript's own pre-pass. */
function importSpecifiers(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map(ref => ref.fileName);
}

function resolveModule(fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`, path.join(base, 'index.tsx'), path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

/** The screen's component and the components it reaches, inside `src/components` (shared `ui` parts excluded). */
export function screenFiles(root: string, entry: string): string[] {
  const components = path.join(root, 'src', 'components') + path.sep;
  const shared = path.join(components, 'ui') + path.sep;
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const specifier of importSpecifiers(source)) {
      const resolved = resolveModule(file, specifier);
      if (resolved && resolved.startsWith(components) && !resolved.startsWith(shared) && /\.tsx$/.test(resolved)) queue.push(resolved);
    }
  }
  return [...seen].sort(byCodeUnit);
}

/** `'id': lazy(() => import('../components/…'))` in the registry: every screen and its component. */
export function registryScreens(root: string): Array<{ screenId: string; entry: string }> {
  const registryPath = path.join(root, 'src', 'config', 'registry.tsx');
  const source = fs.readFileSync(registryPath, 'utf8');
  const out: Array<{ screenId: string; entry: string }> = [];
  const seen = new Set<string>();
  for (const match of source.matchAll(/'([\w-]+)'\s*:\s*lazy\(\s*\(\)\s*=>\s*import\(\s*'([^']+)'\s*\)/g)) {
    const entry = resolveModule(registryPath, match[2]);
    if (!entry || seen.has(match[1])) continue;
    seen.add(match[1]);
    out.push({ screenId: match[1], entry });
  }
  return out;
}

const rel = (root: string, file: string) => path.relative(root, file).split(path.sep).join('/');

export function screenTextReport(root: string): ScreenTextReport {
  const cache = new Map<string, { untranslated: ScreenTextFinding[]; inline: number }>();
  const scan = (file: string) => {
    let found = cache.get(file);
    if (!found) {
      found = scanSource(rel(root, file), fs.readFileSync(file, 'utf8'));
      cache.set(file, found);
    }
    return found;
  };
  const screens = registryScreens(root).map(({ screenId, entry }) => {
    const files = screenFiles(root, entry);
    const results = files.map(scan);
    return {
      screenId,
      entry: rel(root, entry),
      files: files.length,
      untranslated: results.flatMap(r => r.untranslated),
      inline: results.reduce((sum, r) => sum + r.inline, 0),
    };
  });
  return { version: 1, screens };
}

export function compactScreenTextReport(root: string): CompactScreenTextReport {
  const index = new Map<string, number>();
  const files: string[] = [];
  const findings: Array<Array<[number, string]>> = [];
  const screens = registryScreens(root).map(({ screenId, entry }) => {
    let inline = 0;
    const fileIds = screenFiles(root, entry).map(file => {
      const name = rel(root, file);
      let id = index.get(name);
      const found = scanSource(name, fs.readFileSync(file, 'utf8'));
      inline += found.inline;
      if (id === undefined) {
        id = files.length;
        index.set(name, id);
        files.push(name);
        findings.push(found.untranslated.map(f => [f.line, f.text]));
      }
      return id;
    });
    return { screenId, entry: rel(root, entry), files: fileIds, inline };
  });
  return { version: 1, files, findings, screens };
}

/**
 * G-6 round 2: the contents of `screen-text-parts.json` — every per-screen EN/HE module's rows, which the
 * Accessibility & language panel fetches instead of importing the modules (vite.config.ts writes it).
 */
export function screenTextPartsFile(list: readonly ScreenTextPart[] = SCREEN_TEXT_PARTS): ScreenTextPartsFile {
  return { version: 1, parts: list.map(part => ({ screenId: part.screenId, strings: part.strings })) };
}
