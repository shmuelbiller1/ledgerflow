import './helpers/dom';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fireEvent } from '@testing-library/react';
import { installFullTextOnHover } from '../lib/fullTextOnHover';

function cell(html: string, width: number, full: number): HTMLElement {
  document.body.innerHTML = html;
  const element = document.body.querySelector<HTMLElement>('.cut')!;
  element.style.textOverflow = 'ellipsis';
  Object.defineProperties(element, { clientWidth: { value: width }, scrollWidth: { value: full, configurable: true } });
  return element;
}

test('P2-54: a cut name shows all of itself, one that fits or has its own title is left alone', () => {
  installFullTextOnHover(document);
  const cut = cell('<div class="cut"><span>Orchid Print Shop, second floor</span></div>', 100, 240);
  fireEvent.pointerOver(cut.firstElementChild!);
  assert.equal(cut.title, 'Orchid Print Shop, second floor');
  cut.firstElementChild!.textContent = 'Blue Harbor Bakery and Catering';
  fireEvent.pointerOver(cut);
  assert.equal(cut.title, 'Blue Harbor Bakery and Catering', 'a list that reuses the row shows the new name');
  const fits = cell('<div class="cut">Acme</div>', 100, 90);
  fireEvent.pointerOver(fits);
  assert.equal(fits.title, '');
  const own = cell('<div title="Its own words"><div class="cut">A long name that is cut</div></div>', 100, 240);
  fireEvent.pointerOver(own);
  assert.equal(own.title, '');
});
