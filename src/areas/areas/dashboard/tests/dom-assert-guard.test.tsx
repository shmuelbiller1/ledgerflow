import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import legacy from 'node:assert';
import { render, screen, cleanup } from '@testing-library/react';
import { describeNode } from './helpers/domAssert';

// A failing assert.equal on a DOM node used to inspect the whole jsdom graph (gigabytes, the process
// killed with no test name). See helpers/domAssert.ts.
const fails = (check: () => void): assert.AssertionError => {
  try { check(); } catch (e) { assert.ok(e instanceof assert.AssertionError, String(e)); return e; }
  assert.fail('the check should fail');
};

test('a failing equal on a DOM node shows the node as short HTML and keeps the message', () => {
  render(<div><p role="alert">Import refused</p><span>other</span></div>);
  const alert = screen.getByRole('alert');
  const e = fails(() => assert.equal(screen.queryByRole('alert'), null));
  assert.match(e.message, /<p role="alert">Import refused<\/p> !== null/);
  assert.equal(e.actual, '<p role="alert">Import refused</p>');
  assert.equal(e.expected, null);
  assert.ok(e.message.length < 400);
  assert.match(e.stack ?? '', /dom-assert-guard\.test\.tsx/, 'the stack starts at the test, not the guard');
  const own = fails(() => assert.equal(alert, null, 'no alert')).message; // newer Node adds a short diff after it
  assert.ok(own.startsWith('no alert') && own.length < 400, own);
  assert.match(fails(() => assert.notEqual(alert, alert)).message, /strictly unequal/);
  assert.match(fails(() => assert.equal(alert, screen.getByText('other'))).message, /!== <span>other<\/span>/);
  assert.match(fails(() => legacy.equal(alert, undefined)).message, /Import refused/);
  assert.match(fails(() => legacy.strictEqual(alert, null)).message, /Import refused/);
  cleanup();
});

test('passing checks and checks without DOM nodes behave as before', () => {
  render(<p>hello</p>);
  const p = screen.getByText('hello');
  assert.equal(p, p);
  assert.strictEqual(p, p);
  assert.notEqual(p, null);
  assert.equal(screen.queryByText('absent'), null);
  legacy.equal(screen.queryByText('absent'), undefined); // loose: null == undefined
  legacy.notEqual(p, null);
  assert.equal(fails(() => assert.equal(1, 2)).operator, 'strictEqual');
  assert.match(fails(() => assert.equal('a', 'b')).message, /Expected values to be strictly equal/);
  assert.throws(() => assert.equal(p, null, new TypeError('own error')), TypeError);
  cleanup();
});

test('a long element is cut short', () => {
  render(<ul>{Array.from({ length: 200 }, (_, i) => <li key={i}>row {i}</li>)}</ul>);
  const text = describeNode(screen.getByRole('list'));
  assert.match(text, /^<ul><li>row 0<\/li>.*… \(\d+ characters\)$/);
  assert.ok(text.length < 340);
  assert.equal(describeNode(document.createTextNode('hi')), '#text "hi"');
  cleanup();
});
