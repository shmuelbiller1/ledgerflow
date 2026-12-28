import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/** Read a project file relative to its root. */
export function readSource(root: string, relative: string): string {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

/** Source files under one or more folders, with the common exclusions used by source guards. */
export function sourceFiles(root: string, dirs: string | string[], options: {
  extensions?: RegExp;
  skipDirs?: string[];
  skipTests?: boolean;
} = {}): string[] {
  const extensions = options.extensions ?? /\.(tsx|jsx)$/;
  const skipDirs = new Set(options.skipDirs ?? ['tests', 'node_modules']);
  const skipTests = options.skipTests ?? false;
  const out: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) walk(full);
      } else if (extensions.test(entry.name) && !(skipTests && entry.name.includes('.test.'))) {
        out.push(full);
      }
    }
  };
  for (const dir of Array.isArray(dirs) ? dirs : [dirs]) walk(path.join(root, dir));
  return out;
}

/** Visit every string literal and template text piece in a TypeScript source file. */
export function forEachStringText(source: ts.SourceFile, callback: (text: string) => void): void {
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
      || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      callback(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Parse an exact `file:count` leftover block used by ratchet guards. */
export function parseLeftoverCounts(block: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of block.trim().split('\n')) {
    const at = line.lastIndexOf(':');
    if (at <= 0) throw new Error(`bad leftover line: ${line}`);
    out[line.slice(0, at)] = Number(line.slice(at + 1));
  }
  return out;
}
