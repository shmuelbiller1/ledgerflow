/**
 * A failing `assert.equal` on a DOM node must print a line, not kill the test process.
 *
 * When `assert.equal(screen.queryByRole('alert'), null)` fails, node:assert builds its message with
 * util.inspect at depth 1000, ignoring custom inspectors. It follows jsdom's internal links from the
 * node to the document and the window: gigabytes of memory, and the process is killed before it reports
 * anything. A CI shard then just gets cancelled, with no test name (the yen/KWD run, Nov 2026: about
 * 3.4 GB for one test file).
 *
 * So the identity comparisons (equal / strictEqual / notEqual / notStrictEqual) compare as before, but
 * when a DOM node is involved and the check fails, the error shows the node as short HTML. Loaded once
 * by ./dom.ts. Every test imports assert as a default import, which is this same object.
 * Not covered: nodes nested inside deepEqual values (map them to text first, as the tests already do).
 */
import assert from 'node:assert';

const MAX = 300;

function isNode(value: unknown): value is Node {
  return typeof window !== 'undefined' && typeof window.Node === 'function' && value instanceof window.Node;
}

/** A DOM node as short text: an element as its HTML, a text node as its text. */
export function describeNode(node: Node): string {
  const text = node instanceof window.Element ? node.outerHTML
    : node.nodeType === window.Node.TEXT_NODE ? `#text ${JSON.stringify(node.textContent)}`
    : node.nodeName;
  return text.length > MAX ? `${text.slice(0, MAX)}… (${text.length} characters)` : text;
}

const shown = (value: unknown): unknown => (isNode(value) ? describeNode(value) : value);

type Compare = (actual: unknown, expected: unknown, message?: string | Error) => void;

function guard(original: Compare, same: (a: unknown, b: unknown) => boolean, wantSame: boolean, operator: string): Compare {
  const guarded: Compare = function (actual, expected, message) {
    if (!isNode(actual) && !isNode(expected)) return original(actual, expected, message);
    if (same(actual, expected) === wantSame) return;
    if (message instanceof Error) throw message;
    const a = shown(actual);
    const b = shown(expected);
    throw new assert.AssertionError({
      actual: a, expected: b, operator, stackStartFn: guarded,
      message: message ?? `${wantSame ? 'Expected values to be strictly equal' : 'Expected values to be strictly unequal'}:\n\n${String(a)} ${wantSame ? '!==' : '==='} ${String(b)}\n`,
    });
  };
  return guarded;
}

type Methods = Record<'equal' | 'strictEqual' | 'notEqual' | 'notStrictEqual', Compare>;
const strict = assert.strict as unknown as Methods;
const loose = assert as unknown as Methods;
const MARK = Symbol.for('ledgerflow.domAssert');

if (!(strict as unknown as Record<symbol, boolean>)[MARK]) {
  (strict as unknown as Record<symbol, boolean>)[MARK] = true;
  // strict: equal is strictEqual and notEqual is notStrictEqual
  strict.strictEqual = strict.equal = guard(strict.strictEqual, Object.is, true, 'strictEqual');
  strict.notStrictEqual = strict.notEqual = guard(strict.notStrictEqual, Object.is, false, 'notStrictEqual');
  // the legacy module (a few tests): its strict methods are the same functions as above
  loose.strictEqual = strict.strictEqual;
  loose.notStrictEqual = strict.notStrictEqual;
  // the legacy equal / notEqual are loose (==) on purpose
  loose.equal = guard(loose.equal, (a, b) => a == b, true, '==');
  loose.notEqual = guard(loose.notEqual, (a, b) => a == b, false, '!=');
}
