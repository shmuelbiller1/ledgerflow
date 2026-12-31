/** SF-48: no button keeps a loading hint in title or loadingText; working buttons name their own work. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { sourceFiles } from './helpers/sourceGuard';

const ROOT = process.cwd();
const LOADING_HINT = /\bt\(\s*['"](?:[\w-]+\.)?loading['"]\s*\)|Loading…|Loading\.\.\./;

test('no button keeps a loading hint in title or loadingText', () => {
  const offenders: string[] = [];
  for (const full of sourceFiles(ROOT, ['src/components', 'src/areas', 'src/core'], { skipDirs: [], skipTests: false })) {
    const file = path.relative(ROOT, full).split(path.sep).join('/');
    const text = fs.readFileSync(full, 'utf8');
    if (!text.includes('title=') && !text.includes('loadingText=')) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const open = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = open.tagName.getText(source);
        if (tag === 'button' || /Button$/.test(tag)) {
          for (const property of open.attributes.properties) {
            if (!ts.isJsxAttribute(property)) continue;
            const name = property.name.getText(source);
            if (name !== 'title' && name !== 'loadingText') continue;
            const value = property.initializer?.getText(source) ?? '';
            if (LOADING_HINT.test(value)) offenders.push(`${file}:${lineOf(property)} ${name}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(offenders, [], 'remove the loading hint from these buttons; make a working button say its own busy word or mark a waiting-only button aria-busy={false}');
});
