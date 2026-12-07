/**
 * Q-2: exports in `src/components` and `src/lib` (not `src/server`) that no file imports.
 *
 * Usage: `npm run deadcode:list` (add `--json` for machine output).
 *
 * Every tracked source file outside docs/, audit/ and archive/ counts as a reader: the app, the
 * server, scripts, e2e and unit tests. A name counts as used when a file imports it, re-exports it,
 * or imports the module whole (`import * as`, `export *`, `import()`, `require`, `typeof import`).
 * Whole files nothing imports are `reachability-guard`'s job; this lists names inside used files.
 *
 * Each unused name is reported as:
 * - `dead`: not used in its own file either, so the code can go;
 * - `local`: used only inside its own file, so only the `export` keyword is extra;
 * types (`interface`, `type`) are listed apart, since an exported type documents a shape.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { resolveImportPath } from './module-graph.mjs';

const ROOT = process.cwd();
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const TARGET = /^src\/(components|lib)\/.*\.(ts|tsx)$/;
const NOT_TARGET = /\.(test|spec)\.(ts|tsx)$|\.d\.ts$/;

export interface UnusedExport {
  file: string;
  name: string;
  kind: 'dead' | 'local' | 'type';
  line: number;
}

// Run git from a fixed, absolute location (as scripts/release-notes.ts does): a writable directory
// earlier on PATH cannot then stand in for it.
const GIT_BINARIES = ['/usr/bin/git', '/bin/git', '/usr/local/bin/git', 'C:\\Program Files\\Git\\cmd\\git.exe'];

function trackedSources(): string[] {
  const gitBinary = GIT_BINARIES.find((candidate) => fs.existsSync(candidate));
  if (!gitBinary) throw new Error(`git not found in a fixed location (looked for ${GIT_BINARIES.join(', ')})`);
  return execFileSync(gitBinary, ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\n')
    .filter((file) => SOURCE.test(file) && !/^(docs|audit|archive)\//.test(file) && fs.existsSync(path.join(ROOT, file)));
}

function parse(file: string): ts.SourceFile {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const kind = /\.(tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : /\.(js|mjs|cjs)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

/** file → names other files take from it ('*' = the whole module). */
export function collectUses(files: string[]): Map<string, Set<string>> {
  const uses = new Map<string, Set<string>>();
  const addUse = (importer: string, specifier: string, name: string) => {
    const resolved = resolveImportPath(path.join(ROOT, importer), specifier);
    if (!resolved) return;
    const rel = path.relative(ROOT, resolved).split(path.sep).join('/');
    if (rel === importer) return;
    if (!uses.has(rel)) uses.set(rel, new Set());
    uses.get(rel)!.add(name);
  };
  for (const file of files) {
    const source = parse(file);
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        const clause = node.importClause;
        if (!clause) addUse(file, spec, '*'); // side-effect import keeps the module, not its names
        else {
          if (clause.name) addUse(file, spec, 'default');
          const bindings = clause.namedBindings;
          if (bindings && ts.isNamespaceImport(bindings)) addUse(file, spec, '*');
          if (bindings && ts.isNamedImports(bindings)) {
            for (const element of bindings.elements) addUse(file, spec, (element.propertyName ?? element.name).text);
          }
          if (!clause.name && !bindings) addUse(file, spec, '*');
        }
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) addUse(file, spec, '*');
        else for (const element of node.exportClause.elements) addUse(file, spec, (element.propertyName ?? element.name).text);
      } else if (ts.isCallExpression(node) && node.arguments.length && ts.isStringLiteralLike(node.arguments[0])) {
        const callee = node.expression;
        const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
        // node:test `mock.module('../lib/x')` and similar replace the whole module
        const isModuleMock = ts.isPropertyAccessExpression(callee) && callee.name.text === 'module';
        if (isDynamicImport || isRequire || isModuleMock) addUse(file, node.arguments[0].text, '*');
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        const qualifier = node.qualifier;
        const first = qualifier ? (ts.isIdentifier(qualifier) ? qualifier : leftmost(qualifier)) : undefined;
        addUse(file, node.argument.literal.text, first ? first.text : '*');
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return uses;
}

function leftmost(name: ts.QualifiedName): ts.Identifier {
  let current: ts.EntityName = name;
  while (ts.isQualifiedName(current)) current = current.left;
  return current;
}

function hasExport(node: ts.Node): boolean {
  return !!(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}
function hasDefault(node: ts.Node): boolean {
  return !!(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword));
}

/** Exported names declared in a file, with whether each is a type and its line. */
export function collectExports(source: ts.SourceFile): { name: string; type: boolean; line: number; local: string }[] {
  const found: { name: string; type: boolean; line: number; local: string }[] = [];
  const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement)) {
      found.push({ name: 'default', type: false, line: line(statement), local: '' });
      continue;
    }
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        found.push({ name: element.name.text, type: statement.isTypeOnly || element.isTypeOnly, line: line(element), local: (element.propertyName ?? element.name).text });
      }
      continue;
    }
    if (!hasExport(statement)) continue;
    const isType = ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);
    if (hasDefault(statement)) {
      found.push({ name: 'default', type: false, line: line(statement), local: '' });
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) found.push({ name: declaration.name.text, type: false, line: line(declaration), local: declaration.name.text });
      }
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement)) &&
      statement.name
    ) {
      found.push({ name: statement.name.text, type: isType, line: line(statement), local: statement.name.text });
    }
  }
  return found;
}

/** How many times an identifier appears in a file, excluding the declaration itself. */
function localUses(source: ts.SourceFile, name: string): number {
  let count = 0;
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === name) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count - 1;
}

export function findUnusedExports(files = trackedSources()): UnusedExport[] {
  const uses = collectUses(files);
  const unused: UnusedExport[] = [];
  for (const file of files) {
    if (!TARGET.test(file) || NOT_TARGET.test(file)) continue;
    const used = uses.get(file);
    if (used?.has('*')) continue;
    const source = parse(file);
    for (const entry of collectExports(source)) {
      if (used?.has(entry.name)) continue;
      // a default export with no importer is a whole-file question for reachability-guard
      if (entry.name === 'default') continue;
      const kind = entry.type ? 'type' : localUses(source, entry.local) > 0 ? 'local' : 'dead';
      unused.push({ file, name: entry.name, kind, line: entry.line });
    }
  }
  return unused.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(ROOT, 'scripts/unused-exports.ts');
if (isMain) {
  const unused = findUnusedExports();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(unused, null, 2));
  } else {
    for (const kind of ['dead', 'local', 'type'] as const) {
      const rows = unused.filter((entry) => entry.kind === kind);
      console.log(`\n## ${kind} (${rows.length})`);
      for (const row of rows) console.log(`${row.file}:${row.line}  ${row.name}`);
    }
  }
}
