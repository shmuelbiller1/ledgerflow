/**
 * D-25 (BP-04) "Storybook-lite": /dev/components shows the shared UI pieces in light and dark, and only a
 * development build has it.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import ComponentGallery from '../components/dev/ComponentGallery';
import { GALLERY_PIECES } from '../components/dev/galleryPieces';

describe('D-25 component gallery', () => {
  afterEach(() => { cleanup(); document.documentElement.classList.remove('light'); });

  test('every shared piece, once in the light half and once in the dark half', () => {
    render(<ComponentGallery />);
    assert.ok(screen.getByRole('heading', { level: 1, name: 'Shared UI pieces' }));
    const light = screen.getByTestId('gallery-light');
    const dark = screen.getByTestId('gallery-dark');
    assert.ok(light.classList.contains('light'), 'the light half overrides the colours');
    assert.ok(dark.classList.contains('dark'), 'the dark half carries the dark: variant');
    for (const half of [light, dark]) {
      for (const piece of GALLERY_PIECES) assert.ok(within(half).getByRole('region', { name: piece }), piece);
      // money in three decimal sizes, drawn by the shared Money piece
      const money = within(half).getByRole('region', { name: 'Money' }).textContent || '';
      for (const figure of ['$1,234.56', '¥98,765', '12.345']) assert.ok(money.includes(figure), figure);
      assert.equal(within(half).getByRole('region', { name: 'Chart palette' }).querySelectorAll('span').length, 10);
    }
    assert.equal(GALLERY_PIECES.length, 12);
  });

  test('the page keeps the root dark while open and gives the reader’s theme back on leaving', () => {
    document.documentElement.classList.add('light');
    const view = render(<ComponentGallery />);
    assert.equal(document.documentElement.classList.contains('light'), false);
    view.unmount();
    assert.equal(document.documentElement.classList.contains('light'), true);
  });

  test('only a development build mounts it, at /dev/components', () => {
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    assert.match(app, /const ComponentGallery = import\.meta\.env\.DEV \? lazy\(\(\) => import\('\.\/components\/dev\/ComponentGallery'\)\) : null;/);
    assert.match(app, /if \(ComponentGallery && window\.location\.pathname === '\/dev\/components'\)/);
    // nothing else imports the gallery, so the production build cannot pull it in another way
    const importers = fs.readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter(file => /\.(ts|tsx)$/.test(file) && !file.startsWith('tests'))
      .filter(file => !file.startsWith('components/dev/') && fs.readFileSync(`src/${file}`, 'utf8').includes('dev/ComponentGallery'));
    assert.deepEqual(importers, ['App.tsx']);
  });
});
