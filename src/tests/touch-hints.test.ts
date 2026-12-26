/** EASE P-12: on a phone a hint shows by tapping it, or by holding a button, which then does nothing else. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { hintFor, installTouchHints } from '../areas/platform/ui/touchHints';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const touch = (type: string, on: Element, x = 5) => on.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { pointerType: 'touch', isPrimary: true, clientX: x, clientY: 5 }));
const tap = (on: HTMLElement) => { touch('pointerdown', on); touch('pointerup', on); on.click(); };
const bubble = () => document.querySelector('.touch-hint')?.textContent ?? null;
let stop = () => {};
afterEach(() => { stop(); document.body.replaceChildren(); });
const page = (html: string) => { document.body.innerHTML = html; stop = installTouchHints(); return (id: string) => document.getElementById(id) as HTMLElement; };

test('a tap on a sign that is no button shows its hint; the next touch takes it away', () => {
  const at = page('<span id="a" title="Counted in the closed month">!</span><p id="b">Rent</p>');
  tap(at('a'));
  assert.equal(bubble(), 'Counted in the closed month');
  touch('pointerdown', at('b'));
  assert.equal(bubble(), null);
});
test('a tapped button does its work and says nothing; a held one says what it does and does nothing', async () => {
  let done = 0;
  const at = page('<button id="a" title="Undo with a mirror entry"><i id="icon"></i></button>');
  at('a').addEventListener('click', () => { done += 1; });
  tap(at('icon'));
  assert.deepEqual([done, bubble()], [1, null]);
  touch('pointerdown', at('icon'));
  await wait(560);
  touch('pointerup', at('icon')); at('icon').click();
  assert.deepEqual([done, bubble()], [1, 'Undo with a mirror entry']);
  tap(at('icon'));
  assert.equal(done, 2, 'the next tap works again');
});
test('a finger that moves is scrolling or dragging, not asking', async () => {
  const at = page('<button id="a" title="Hint">x</button>');
  touch('pointerdown', at('a')); touch('pointermove', at('a'), 40);
  await wait(560);
  assert.equal(bubble(), null);
});
test('what is written there already, and the title of a panel around a button, are not hints for it', () => {
  const at = page('<div title="Panel"><button id="a">Save</button></div><span id="b" title="Rent">Rent</span><span id="c" title="A long name" data-full-text>A long name</span><span id="d" style="cursor:pointer" title="Open it">INV</span>');
  assert.equal(hintFor(at('a')), null);
  assert.equal(hintFor(at('b')), null);
  assert.equal(hintFor(at('c'))?.text, 'A long name');
  assert.deepEqual([hintFor(at('c'))?.control, hintFor(at('d'))?.control], [false, true], 'a row that opens on a tap has to be held');
});
