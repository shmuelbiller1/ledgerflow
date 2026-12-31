import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/**
 * Guards the source-level causes of the logged-out contrast regression and the hover-only
 * button report. The rendered checks live in e2e/public-auth-contrast.spec.ts; these source
 * checks keep the wrong token pair or a hover-only regression from returning between browser runs.
 */
describe('logged-out and public contrast guards', () => {
  test('AuthScreen uses a panel surface for the form at every width and never paints muted text on muted', () => {
    const source = read('src/core/auth/AuthScreen.tsx');
    assert.match(source, /section className="[^"]*bg-\[var\(--panel\)\][^"]*"/, 'the sign-in/sign-up form section keeps the --panel surface at desktop and phone');
    assert.ok(!/bg-\[var\(--muted\)\](?!\/)/.test(source), 'AuthScreen does not use --muted as a solid background token');
    assert.ok(!source.includes('hover:bg-white'), 'provider buttons do not turn white with theme-dependent text on hover');
    assert.match(source, /bg-\[var\(--text\)\][^"]*text-\[var\(--ink\)\]/, 'the email submit pairs --text with --ink in both themes');
    assert.match(source, /aria-label=\{t\('auth\.aria\.guest'\)\}[^>]*>\s*\{t\('auth\.guest'\)\}/s, 'Guest stays a clearly visible secondary action');
    assert.match(source, /bg-\[var\(--surface\)\] text-\[var\(--text\)\]/, 'Guest keeps a surface fill and text colour without hover');
  });

  test('recovery, two-step, policy and initialization screens do not use --muted as a page background', () => {
    for (const file of [
      'src/core/auth/InitializationScreen.tsx',
      'src/core/auth/NewPasswordScreen.tsx',
      'src/core/auth/SecondFactorScreen.tsx',
      'src/components/legal/PolicyAcceptanceScreen.tsx',
    ]) {
      const source = read(file);
      assert.ok(!/bg-\[var\(--muted\)\]/.test(source), `${file}: --muted must not be the page background or a loading indicator fill`);
    }
    const init = read('src/core/auth/InitializationScreen.tsx');
    assert.match(init, /bg-\[var\(--surface\)\]/, 'InitializationScreen uses the --surface page token');
    assert.match(init, /bg-\[var\(--text\)\] animate-bounce/, 'loading dots contrast with the surface');
  });

  test('SavedViewsBar pin and view actions are not hidden until hover on any screen size', () => {
    const source = read('src/components/ui/SavedViewsBar.tsx');
    assert.ok(!/opacity-0[^"]*group-hover:opacity-100/.test(source), 'view actions are visible without hovering');
    assert.match(source, /aria-expanded=\{viewsExpanded\}/, 'the phone summary toggle exposes its expanded state');
    assert.match(source, /aria-controls=\{chipsId\}/, 'the phone summary toggle names the list it controls');
  });
});
