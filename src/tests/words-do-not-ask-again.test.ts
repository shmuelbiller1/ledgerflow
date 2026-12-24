import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import ts from 'typescript';

/**
 * `useArea` gives a new `t` each time a file of words arrives, about a dozen times on a first screen in Hebrew. An
 * effect that depends on it, also through a `useCallback`, runs again each time: a screen that loads its data there
 * would ask the server a dozen times. Such code reads its words with `area.t(…)` instead, at the time it needs them.
 */
const READS_NOTHING_FROM_THE_SERVER = new Set([
  'src/components/support/FeedbackWidget.tsx', // matches what is typed with the features of the program, in the page
]);

function effectsThatFollowTheWords(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const follows = new Set<string>();
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText();
      const into = ts.isVariableDeclaration(node.parent) ? node.parent.name.getText() : '';
      if (name === 'useArea' && into) follows.add(into);
      const deps = node.arguments[1];
      if (/^(React\.)?use(Callback|Memo|Effect|LayoutEffect)$/.test(name) && deps && ts.isArrayLiteralExpression(deps)
        && deps.elements.some(dep => follows.has(dep.getText()))) {
        if (into) follows.add(into);
        if (name.endsWith('Effect')) found.add(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  // more than once: a callback may be named above the one it is made from
  for (let round = 0; round < 3; round++) visit(tree);
  return [...found];
}

test('no effect runs again because words arrived', () => {
  const files = execSync('git ls-files src/components src/hooks', { encoding: 'utf8' }).trim().split('\n').filter(file => /\.tsx?$/.test(file));
  const found = files.flatMap(file => {
    const source = fs.readFileSync(file, 'utf8');
    return source.includes('useArea(') && !READS_NOTHING_FROM_THE_SERVER.has(file) ? effectsThatFollowTheWords(file, source) : [];
  });
  assert.deepEqual(found, [], 'read the words with `area.t(…)` in what the effect calls, and leave `t` out of the list');
});

test('the check sees an effect through the callback it calls', () => {
  const source = `const t = useArea(words);
    const load = useCallback(async () => { t('failed'); }, [id, t]);
    useEffect(() => { void load(); }, [load]);`;
  assert.deepEqual(effectsThatFollowTheWords('screen.tsx', source), ['screen.tsx:3']);
  assert.deepEqual(effectsThatFollowTheWords('screen.tsx', source.replace('[id, t]', '[id]')), []);
});
