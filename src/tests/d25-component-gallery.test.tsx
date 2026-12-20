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

/** a whole `light` or `dark` class name in a className (not `dark:bg-…`, `text-dark`, `highlight`) */
const NESTED_THEME = /className=(?:\{\s*)?["'`](?:[^"'`]*\s)?(light|dark)(?=["'`\s])/;

describe('D-25 component gallery', () => {
  afterEach(() => { cleanup(); document.documentElement.classList.remove('light', 'dark'); });

  test('every shared piece, once in the light half and once in the dark half', () => {
    render(<ComponentGallery />);
    assert.ok(screen.getByRole('heading', { level: 1, name: 'Shared UI pieces' }));
    const light = screen.getByTestId('gallery-light');
    const dark = screen.getByTestId('gallery-dark');
    assert.ok(light.classList.contains('light'), 'the light half overrides the colours');
    assert.ok(dark.classList.contains('dark'), 'the dark half carries the dark: variant');
    for (const [theme, half] of [['light', light], ['dark', dark]] as const) {
      for (const piece of GALLERY_PIECES) assert.ok(within(half).getByRole('region', { name: piece }), piece);
      // money in three decimal sizes, drawn by the shared Money piece
      const money = within(half).getByRole('region', { name: 'Money' }).textContent || '';
      for (const figure of ['$1,234.56', '¥98,765', '12.345']) assert.ok(money.includes(figure), figure);
      assert.equal(within(half).getByRole('region', { name: 'Chart palette' }).querySelectorAll('span').length, 10);
      assert.ok(within(within(half).getByRole('region', { name: 'InlineEdit' })).getByTitle('Click to edit description'), 'InlineEdit is shown');
      const badges = within(half).getByRole('region', { name: 'Semantic badges' });
      const spans = [...badges.querySelectorAll('span')];
      for (const [bg, fg] of [
        ['bg-[var(--pos)]', 'text-[var(--on-pos)]'],
        ['bg-[var(--warn)]', 'text-[var(--on-warn)]'],
        ['bg-[var(--neg)]', 'text-[var(--on-neg)]'],
        ['bg-[var(--brass)]/20', 'text-[var(--brass-text)]'],
        ['bg-[var(--brass)]', 'text-[var(--on-brass)]'],
      ]) {
        assert.ok(spans.some(span => span.classList.contains(bg) && span.classList.contains(fg)), `${theme} half shows ${bg} with ${fg}`);
      }
    }
    assert.equal(GALLERY_PIECES.length, 16);
    assert.ok((GALLERY_PIECES as readonly string[]).includes('ExpandableSection'));
    assert.ok((GALLERY_PIECES as readonly string[]).includes('Selection states'));
    assert.ok((GALLERY_PIECES as readonly string[]).includes('InlineEdit'));
    assert.ok((GALLERY_PIECES as readonly string[]).includes('Semantic badges'));
  });

  // CodeRabbit on #1170: the app owns <html>'s theme class; the gallery scopes each half's colours itself
  test('the gallery never touches <html>’s theme class, whichever theme is saved or chosen while it is open', () => {
    const root = document.documentElement;
    for (const saved of ['light', 'dark']) {
      root.classList.remove('light', 'dark');
      root.classList.add(saved);
      const view = render(<ComponentGallery />);
      assert.deepEqual([...root.classList].filter(c => c === 'light' || c === 'dark'), [saved], `open with ${saved}`);
      const other = saved === 'light' ? 'dark' : 'light';
      root.classList.replace(saved, other); // the reader switches theme while the gallery is open (App's effect)
      view.rerender(<ComponentGallery />);
      assert.deepEqual([...root.classList].filter(c => c === 'light' || c === 'dark'), [other]);
      view.unmount();
      assert.deepEqual([...root.classList].filter(c => c === 'light' || c === 'dark'), [other], 'leaving keeps the current theme');
    }
    root.classList.remove('light', 'dark');
  });

  test('each half gets its own colours and dark: styles whatever the root says (src/index.css)', () => {
    const css = fs.readFileSync('src/index.css', 'utf8');
    // a .dark inside a .light root gets the dark colours back, not the inherited light ones
    assert.match(css, /:root, \.dark \{\n\s+--ink: #0A1920;/);
    // dark: styles stop at a .light inside a .dark root, so the light half never draws dark-theme text
    assert.match(css, /@custom-variant dark \(&:where\(\.dark, \.dark \*\):not\(:where\(\.dark \.light, \.dark \.light \*\)\)\);/);
    // and the app itself never nests them: only <html> gets a theme class
    const nested = fs.readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter(file => /\.tsx$/.test(file) && !file.startsWith('tests') && !file.startsWith('components/dev/'))
      .filter(file => NESTED_THEME.test(fs.readFileSync(`src/${file}`, 'utf8')));
    assert.deepEqual(nested, []);
    for (const hit of ['className="light p-4"', 'className="p-4 dark"', 'className={`dark p-4`}']) assert.match(hit, NESTED_THEME, hit);
    for (const miss of ['className="dark:bg-black p-4"', 'className="text-dark"', 'className="highlight"', 'className="bg-light-1 x"']) assert.doesNotMatch(miss, NESTED_THEME, miss);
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
