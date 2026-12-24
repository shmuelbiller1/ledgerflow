/**
 * Every kind of entry the program posts says how it is undone (`src/lib/recordEntries.ts`). Pay runs, write-offs, stock
 * counts and others could be reversed as plain entries for months while their record went on saying they stood: nobody had
 * asked the question when they were added. This asks it for the next one.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { DOCUMENT_POSTING_TYPES, RECORD_ENTRIES, REVERSED_AS_IT_IS } from '../lib/recordEntries';

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) return /^(tests|node_modules)$|generated/.test(entry.name) ? [] : sourceFiles(file);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|generated/.test(entry.name) ? [file] : [];
  });
}
const visit = (node: ts.Node, see: (node: ts.Node) => void) => { see(node); node.forEachChild(child => visit(child, see)); };
const bare = (node: ts.Expression): ts.Expression => (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node) ? bare(node.expression) : node);

/** The kinds written as `metadata: { type: … }`, with where; and the ones that cannot be read from the code. */
export function postedKinds(files: Array<{ name: string; text: string }>) {
  const sources = files.map(file => ts.createSourceFile(file.name, file.text, ts.ScriptTarget.Latest, true));
  const constants = new Map<string, string[]>(), properties = new Map<string, Set<string>>();
  for (const source of sources) visit(source, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const value = bare(node.initializer);
      if (ts.isStringLiteralLike(value)) constants.set(node.name.text, [value.text]);
      else if (ts.isObjectLiteralExpression(value) && value.properties.length && value.properties.every(p => ts.isPropertyAssignment(p) && ts.isStringLiteralLike(p.initializer))) {
        constants.set(node.name.text, value.properties.map(p => ((p as ts.PropertyAssignment).initializer as ts.StringLiteralLike).text));
      }
    }
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && ts.isStringLiteralLike(node.initializer)) {
      properties.set(node.name.text, (properties.get(node.name.text) ?? new Set()).add(node.initializer.text));
    }
  });
  const kinds = new Map<string, string>(), unreadable: string[] = [];
  for (const source of sources) visit(source, node => {
    if (!ts.isPropertyAssignment(node) || node.name.getText() !== 'metadata' || !ts.isObjectLiteralExpression(node.initializer)) return;
    for (const property of node.initializer.properties) {
      if (!ts.isPropertyAssignment(property) || property.name.getText() !== 'type') continue;
      const read = (from: ts.Expression) => {
        const value = bare(from);
        if (ts.isStringLiteralLike(value)) kinds.set(value.text, source.fileName);
        else if (ts.isConditionalExpression(value)) { read(value.whenTrue); read(value.whenFalse); }
        else if (ts.isIdentifier(value) && constants.has(value.text)) constants.get(value.text)!.forEach(kind => kinds.set(kind, source.fileName));
        else if (ts.isElementAccessExpression(value) && constants.has(value.expression.getText())) constants.get(value.expression.getText())!.forEach(kind => kinds.set(kind, source.fileName));
        else if (ts.isPropertyAccessExpression(value) && value.name.text !== 'type' && properties.has(value.name.text)) properties.get(value.name.text)!.forEach(kind => kinds.set(kind, source.fileName));
        else unreadable.push(`${source.fileName}: ${value.getText().slice(0, 80)}`);
      };
      read(property.initializer);
    }
  });
  return { kinds, unreadable };
}

const lists: Array<[string, Set<string>]> = [
  ['DOCUMENT_POSTING_TYPES', new Set(DOCUMENT_POSTING_TYPES)], ['RECORD_ENTRIES', new Set(Object.keys(RECORD_ENTRIES))], ['REVERSED_AS_IT_IS', new Set(Object.keys(REVERSED_AS_IT_IS))],
];

test('every kind of entry the program posts says how it is undone', () => {
  const { kinds, unreadable } = postedKinds(sourceFiles('src').map(name => ({ name, text: fs.readFileSync(name, 'utf8') })));
  assert.ok(kinds.size > 40, `it finds them: ${kinds.size}`);
  assert.deepEqual(unreadable, [], 'write metadata.type as a name in quotes, or a constant that is one');
  const missing = [...kinds].filter(([kind]) => !lists.some(([, list]) => list.has(kind))).map(([kind, file]) => `${kind} (${file})`);
  assert.deepEqual(missing, [], 'a new kind of entry: put it in one of the three lists in src/lib/recordEntries.ts; how to choose is written there');
});

test('no kind is in two lists', () => {
  const seen = lists.flatMap(([, list]) => [...list]);
  assert.deepEqual(seen.filter((kind, i) => seen.indexOf(kind) !== i), []);
});

test('it reads names, constants, choices and tables, and says what it cannot read', () => {
  const { kinds, unreadable } = postedKinds([{ name: 'a.ts', text: `
    const RUN = 'a-run'; const BY = { x: 'by-x', y: 'by-y' } as const; const side = { share: 'a-share' };
    post({ metadata: { type: 'plain' } }); post({ metadata: { type: RUN } }); post({ metadata: { type: sale ? 'yes' : 'no' } });
    post({ metadata: { type: BY[kind] } }); post({ metadata: { type: side.share } }); post({ metadata: { type: \`made-\${up}\` } });` }]);
  assert.deepEqual([...kinds.keys()].sort(), ['a-run', 'a-share', 'by-x', 'by-y', 'no', 'plain', 'yes']);
  assert.equal(unreadable.length, 1);
});
