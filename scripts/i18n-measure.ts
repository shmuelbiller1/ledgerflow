/**
 * Measures every Hebrew string in `src/` (outside `src/tests`) by AST pattern (I18N converter work).
 *
 * Counts strings, not lines, using the TypeScript compiler API — never regex — so a Hebrew word in a
 * comment, a key, a template or a ternary is classified by what the syntax tree says it is.
 *
 * Usage: npm run i18n:measure [-- --json out.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const HEBREW = /[\u0590-\u05FF\uFB1D-\uFB4F]/;
const LATIN = /[A-Za-z]/;

export type PatternKey = 'a-objectPair' | 'b-ternary' | 'c-existingTable' | 'd-plain' | 'e-templateOrConcat' | 'f-commentOrKey';

export interface PatternSample {
  file: string;
  line: number;
  text: string;
}

export interface PatternBucket {
  strings: number;
  lines: number;
  files: number;
  pairs?: number;
  samples: PatternSample[];
}

export interface MeasureResult {
  totalHebrewLines: number;
  totalHebrewStrings: number;
  sourceFiles: number;
  filesWithHebrew: number;
  buckets: Record<PatternKey, PatternBucket>;
  hebrewOnlyPlain: number;
  mixedPlain: number;
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['tests', 'node_modules', 'dist', '.git', 'coverage'].includes(entry.name)) walkFiles(full, out);
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.includes('.test.') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

function isExistingTable(rel: string): boolean {
  return rel.startsWith('src/lib/i18n/') || rel === 'src/config/screenHelpHe.ts';
}

function propertyNameText(prop: ts.ObjectLiteralElementLike): string | undefined {
  if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
    const name = prop.name;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  }
  if (ts.isMethodDeclaration(prop) && ts.isIdentifier(prop.name)) return prop.name.text;
  return undefined;
}

/** Finds an enclosing `{ en: '…', he: '…' }` object literal (literal string values only). */
function enclosingStringPair(node: ts.Node): ts.ObjectLiteralExpression | undefined {
  let cur: ts.Node | undefined = node.parent;
  let depth = 0;
  while (cur && depth < 6) {
    if (ts.isObjectLiteralExpression(cur)) {
      const props = cur.properties;
      const en = props.find(p => propertyNameText(p) === 'en' && ts.isPropertyAssignment(p) && ts.isStringLiteralLike(p.initializer));
      const he = props.find(p => propertyNameText(p) === 'he' && ts.isPropertyAssignment(p) && ts.isStringLiteralLike(p.initializer));
      if (en && he) return cur;
    }
    if (ts.isFunctionLike(cur) || ts.isSourceFile(cur)) break;
    cur = cur.parent;
    depth++;
  }
  return undefined;
}

function enclosingConditional(node: ts.Node): ts.ConditionalExpression | undefined {
  let cur: ts.Node | undefined = node.parent;
  let depth = 0;
  while (cur && depth < 6) {
    if (ts.isConditionalExpression(cur)) return cur;
    if (ts.isFunctionLike(cur) || ts.isObjectLiteralExpression(cur) || ts.isSourceFile(cur)) break;
    cur = cur.parent;
    depth++;
  }
  return undefined;
}

function isKeyOrIdPosition(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return true;
  if (ts.isJsxAttribute(parent)) {
    const attr = parent.name.getText();
    if (/^(id|key|name|htmlFor|role|data-testid|data-.*)$/.test(attr)) return true;
  }
  if (ts.isPropertyAssignment(parent) && /^(id|key|code|slug|testId|dataTestId)$/.test(propertyNameText(parent) ?? '')) return true;
  return false;
}

const KEYWORDS = /\b(he|hebrew|lang|language|locale|uiLanguage|isHe|isRtl|direction)\b/i;

function classify(node: ts.Node, rel: string, sf: ts.SourceFile): PatternKey | undefined {
  if (isExistingTable(rel)) return 'c-existingTable';

  // Template with expressions, or concatenation with a value.
  if (ts.isTemplateExpression(node)) return 'e-templateOrConcat';
  let anc: ts.Node | undefined = node.parent;
  let depth = 0;
  while (anc && depth < 6) {
    if (ts.isTemplateExpression(anc)) return 'e-templateOrConcat';
    if (ts.isBinaryExpression(anc) && anc.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      // Only if the chain has at least one non-literal value.
      const stack: ts.Node[] = [anc];
      let hasValue = false;
      while (stack.length) {
        const n = stack.pop()!;
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
          stack.push(n.left, n.right);
        } else if (!ts.isStringLiteralLike(n) && !ts.isNoSubstitutionTemplateLiteral(n) && !ts.isParenthesizedExpression(n)) {
          hasValue = true;
        }
      }
      if (hasValue) return 'e-templateOrConcat';
      break;
    }
    if (ts.isConditionalExpression(anc)) break;
    if (ts.isFunctionLike(anc) || ts.isSourceFile(anc)) break;
    anc = anc.parent;
    depth++;
  }

  // Ternary with a language condition or two literal branches.
  const cond = enclosingConditional(node);
  if (cond) {
    const whenTrue = cond.whenTrue;
    const whenFalse = cond.whenFalse;
    const branchIsLiteral = (n: ts.Node) => ts.isStringLiteralLike(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n);
    const condText = cond.condition.getText(sf);
    if (KEYWORDS.test(condText) || (branchIsLiteral(whenTrue) && branchIsLiteral(whenFalse))) return 'b-ternary';
  }

  if (enclosingStringPair(node)) return 'a-objectPair';
  if (isKeyOrIdPosition(node)) return 'f-commentOrKey';

  if (ts.isJsxText(node)) return 'd-plain';
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return 'd-plain';
  return 'd-plain';
}

export function measure(rootDir = process.cwd()): MeasureResult {
  const srcDir = path.join(rootDir, 'src');
  const files = walkFiles(srcDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const buckets: Record<PatternKey, PatternBucket> = {
    'a-objectPair': { strings: 0, lines: 0, files: 0, samples: [] },
    'b-ternary': { strings: 0, lines: 0, files: 0, samples: [] },
    'c-existingTable': { strings: 0, lines: 0, files: 0, samples: [] },
    'd-plain': { strings: 0, lines: 0, files: 0, samples: [] },
    'e-templateOrConcat': { strings: 0, lines: 0, files: 0, samples: [] },
    'f-commentOrKey': { strings: 0, lines: 0, files: 0, samples: [] },
  };
  const bucketFiles: Record<PatternKey, Set<string>> = {
    'a-objectPair': new Set(),
    'b-ternary': new Set(),
    'c-existingTable': new Set(),
    'd-plain': new Set(),
    'e-templateOrConcat': new Set(),
    'f-commentOrKey': new Set(),
  };
  const bucketLines: Record<PatternKey, Set<string>> = {
    'a-objectPair': new Set(),
    'b-ternary': new Set(),
    'c-existingTable': new Set(),
    'd-plain': new Set(),
    'e-templateOrConcat': new Set(),
    'f-commentOrKey': new Set(),
  };
  const pairStats: { count: number; files: Set<string> } = { count: 0, files: new Set() };
  const allHebrewLines = new Set<string>();
  const allHebrewStrings = new Set<string>();
  let filesWithHebrew = 0;
  let hebrewOnlyPlain = 0;
  let mixedPlain = 0;

  const addSample = (bucket: PatternBucket, file: string, line: number, text: string) => {
    if (bucket.samples.length < 5) bucket.samples.push({ file, line, text: text.slice(0, 120) });
  };

  for (const file of files) {
    const rel = path.relative(rootDir, file).split(path.sep).join('/');
    const text = fs.readFileSync(file, 'utf8');
    if (!HEBREW.test(text)) continue;
    filesWithHebrew++;
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);

    // Comment lines with Hebrew, using the TS scanner and re-scanning template interpolations.
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, text);
    const commentLines: number[] = [];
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
        const start = scanner.getTokenPos();
        const end = scanner.getTextPos();
        const comment = text.slice(start, end);
        if (HEBREW.test(comment)) {
          const firstLine = sf.getLineAndCharacterOfPosition(start).line;
          const lastLine = sf.getLineAndCharacterOfPosition(Math.max(start, end - 1)).line;
          for (let l = firstLine; l <= lastLine; l++) commentLines.push(l);
        }
      }
      token = scanner.scan();
    }
    for (const line of commentLines) {
      const key = `${rel}:${line}`;
      allHebrewLines.add(key);
      bucketLines['f-commentOrKey'].add(key);
    }
    if (commentLines.length) {
      buckets['f-commentOrKey'].strings += 1;
      buckets['f-commentOrKey'].lines += commentLines.length;
      bucketFiles['f-commentOrKey'].add(rel);
      const line = commentLines[0];
      addSample(buckets['f-commentOrKey'], rel, line + 1, text.split(/\r?\n/)[line]?.trim() ?? '');
    }

    const visit = (node: ts.Node) => {
      let hebrewText: string | undefined;
      let countOnce = true;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
        if (HEBREW.test(node.text)) hebrewText = node.text;
      } else if (ts.isTemplateExpression(node)) {
        if (HEBREW.test(node.getText(sf))) hebrewText = node.getText(sf);
      }
      if (hebrewText !== undefined) {
        // A string literal inside an already-counted template expression is not counted twice.
        let insideCountedTemplate = false;
        for (let p = node.parent; p; p = p.parent) {
          if (ts.isTemplateExpression(p) && p !== node) { insideCountedTemplate = true; break; }
          if (ts.isFunctionLike(p) || ts.isSourceFile(p)) break;
        }
        if (insideCountedTemplate) countOnce = false;
      }
      if (hebrewText !== undefined && countOnce) {
        const pos = node.getStart(sf);
        const loc = sf.getLineAndCharacterOfPosition(pos);
        const pattern = classify(node, rel, sf)!;
        const example = hebrewText.replace(/\s+/g, ' ').trim();
        if (pattern === 'd-plain') {
          if (HEBREW.test(example) && !LATIN.test(example.replace(/[\u0590-\u05FF\uFB1D-\uFB4F]/g, ''))) hebrewOnlyPlain++;
          else mixedPlain++;
        }
        const lineText = text.split(/\r?\n/)[loc.line] ?? '';
        const lineHasHebrew = HEBREW.test(lineText);
        buckets[pattern].strings += 1;
        bucketFiles[pattern].add(rel);
        allHebrewStrings.add(`${rel}:${loc.line}:${example}`);
        if (lineHasHebrew) {
          allHebrewLines.add(`${rel}:${loc.line}`);
          bucketLines[pattern].add(`${rel}:${loc.line}`);
        }
        addSample(buckets[pattern], rel, loc.line + 1, example);
        if (pattern === 'a-objectPair') {
          const pair = enclosingStringPair(node);
          if (pair) {
            const id = `${rel}:${pair.getStart(sf)}`;
            if (!pairStats.files.has(id)) {
              pairStats.files.add(id);
              pairStats.count++;
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    // Lines with Hebrew that were neither a counted string nor a comment (e.g. JSX expression text inside
    // a template span, or a heading inside a multi-line string) still count for the ratchet comparison.
    const lines = text.split(/\r?\n/);
    lines.forEach((lineText, i) => {
      if (HEBREW.test(lineText)) allHebrewLines.add(`${rel}:${i}`);
    });
  }

  for (const key of Object.keys(buckets) as PatternKey[]) {
    buckets[key].files = bucketFiles[key].size;
    buckets[key].lines = bucketLines[key].size;
  }
  buckets['a-objectPair'].pairs = pairStats.count;
  return {
    totalHebrewLines: allHebrewLines.size,
    totalHebrewStrings: allHebrewStrings.size,
    sourceFiles: files.length,
    filesWithHebrew,
    buckets,
    hebrewOnlyPlain,
    mixedPlain,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = measure(process.cwd());
  const jsonIndex = process.argv.indexOf('--json');
  if (jsonIndex !== -1 && process.argv[jsonIndex + 1]) {
    fs.writeFileSync(process.argv[jsonIndex + 1], JSON.stringify(result, null, 2));
  }
  console.log(`Source files scanned: ${result.sourceFiles}`);
  console.log(`Source files with Hebrew: ${result.filesWithHebrew}`);
  console.log(`Hebrew lines in src/ (excluding src/tests): ${result.totalHebrewLines}`);
  console.log(`Hebrew strings (AST nodes): ${result.totalHebrewStrings}`);
  console.log(`Plain bucket split: Hebrew-only ${result.hebrewOnlyPlain}, mixed with Latin ${result.mixedPlain}`);
  for (const [key, bucket] of Object.entries(result.buckets)) {
    const extra = key === 'a-objectPair' ? ` (pairs: ${bucket.pairs})` : '';
    console.log(`  ${key}: ${bucket.strings} strings, ${bucket.lines} lines, ${bucket.files} files${extra}`);
  }
}
