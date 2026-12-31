import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * A-260's app-wide half: the theme's background/foreground pairs, checked as constants, so a
 * palette edit that would sink a screen below the contrast minimum fails the unit suite — before
 * it reaches a Chromium shard. The axe side (e2e/contrast.spec.ts) measures the rendered screens;
 * its baseline (e2e/contrast-baseline.json) holds 0 failing elements for every main view in both
 * themes and for Banking, Reconcile, Balance sheet, Trial balance and Taxes in dark.
 *
 * Pairs are the theme tokens each text colour legitimately sits on:
 *  --ink (page body), --surface (stripes/rows), --panel (cards), --elevated (raised cards,
 *  popovers), --brass-soft (the tinted chip the brass label sits on, composited over --panel).
 *
 * Floors: every pair currently at or above WCAG AA for normal text (4.5:1) must stay there; the
 * two measured dark offenders (faint on elevated, neg on elevated — 4.13 / 3.89) may only go UP,
 * note A-260: raising them is a palette change, and a palette change regenerates every
 * e2e/__screenshots__ reference image, which needs a machine with a browser.
 */

function relativeLuminance(hex: string): number {
  const c = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((v) =>
    v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  let a = relativeLuminance(foreground);
  let b = relativeLuminance(background);
  if (a < b) [a, b] = [b, a];
  return (a + 0.05) / (b + 0.05);
}

/** Composites rgba(hex, alpha) over an opaque hex background. */
function composite(foreground: string, background: string, alpha: number): string {
  const f = foreground.replace('#', '');
  const b = background.replace('#', '');
  const rgb = [0, 2, 4].map((i) => {
    const fc = parseInt(f.slice(i, i + 2), 16);
    const bc = parseInt(b.slice(i, i + 2), 16);
    return Math.round(alpha * fc + (1 - alpha) * bc);
  });
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

type Theme = Record<string, string>;

function parseTheme(css: string, selector: string): Theme {
  const match = css.match(new RegExp(`${selector.replace(/[.*]/g, (m) => `\\${m}`)}[^:}\\n]*\\{([^}]*)\\}`));
  if (!match) throw new Error(`theme block ${selector} not found in index.css`);
  const out: Theme = {};
  for (const decl of match[1].matchAll(/--(ink|surface|panel|elevated|line|text|muted|faint|brass-hover|brass-text|on-brass|on-pos|on-neg|on-warn|paper-ink|paper|brass|pos|neg|warn|warn-text|focus):\s*(#[0-9A-Fa-f]{6})/g)) {
    out[decl[1]] = decl[2].toUpperCase();
  }
  return out;
}

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const themes: Record<'dark' | 'light', Theme> = { dark: parseTheme(css, ':root'), light: parseTheme(css, '.light') };

/** Measured 29 Oct 2026 (see docs/verification/ai3-a259-a260-2026-10-29.md). */
const FLOORS: Record<'dark' | 'light', Record<string, Record<string, number>>> = {
  dark: {
    text: { ink: 14.32, surface: 12.81, panel: 11.95, elevated: 10.12 },
    muted: { ink: 6.46, surface: 5.78, panel: 5.4, elevated: 4.57 },
    faint: { ink: 5.84, surface: 5.23, panel: 4.88, elevated: 4.13 /* sub-AA on elevated: raise in a browser session */ },
    brass: { ink: 8.17, surface: 7.31, panel: 6.82, elevated: 5.78 },
    pos: { ink: 7.06, surface: 6.32, panel: 5.9, elevated: 4.99 },
    neg: { ink: 5.51, surface: 4.93, panel: 4.6, elevated: 3.89 /* sub-AA on elevated: raise in a browser session */ },
  },
  light: {
    text: { ink: 13.84, surface: 15.33, panel: 16.41, elevated: 16.41 },
    muted: { ink: 5.27, surface: 5.84, panel: 6.25, elevated: 6.25 },
    faint: { ink: 5.27, surface: 5.84, panel: 6.25, elevated: 6.25 },
    brass: { ink: 5.65, surface: 6.26, panel: 6.7, elevated: 6.7 },
    pos: { ink: 4.81, surface: 5.33, panel: 5.71, elevated: 5.71 },
    neg: { ink: 5.09, surface: 5.64, panel: 6.04, elevated: 6.04 },
  },
};

const AA_NORMAL_TEXT = 4.5;

describe('theme background/foreground pairs (A-260)', () => {
  for (const themeName of ['dark', 'light'] as const) {
    const theme = themes[themeName];
    for (const [text, pairs] of Object.entries(FLOORS[themeName])) {
      for (const [surface, floor] of Object.entries(pairs)) {
        test(`${themeName}: --${text} on --${surface} is at least ${floor}:1`, () => {
          const ratio = contrastRatio(theme[text], theme[surface]);
          // A pair already at AA must not sink below it; the two documented offenders may only rise.
          assert.ok(ratio >= Math.min(floor, AA_NORMAL_TEXT) - 0.005, `${ratio.toFixed(2)} below the AA floor it already meets`);
          assert.ok(ratio >= floor - 0.05, `${ratio.toFixed(2)} below its 29-Oct floor ${floor}`);
        });
      }
    }

    test(`${themeName}: warning text stays readable on the warning banner and button tints`, () => {
      const theme = themes[themeName];
      assert.ok(theme['warn-text'], `${themeName} defines --warn-text`);
      for (const surface of ['ink', 'surface', 'panel', 'elevated']) {
        const banner = composite(theme.warn, theme[surface], 0.1);
        for (const alpha of [0.2, 0.3]) {
          const tinted = composite(theme.warn, banner, alpha);
          const ratio = contrastRatio(theme['warn-text'], tinted);
          assert.ok(ratio >= AA_NORMAL_TEXT - 0.005,
            `${themeName}: --warn-text on warning tint ${alpha} over --${surface} is ${ratio.toFixed(2)}:1, below AA`);
        }
      }
    });

    test(`${themeName}: filled semantic badges and print barcode pairs meet AA`, () => {
      const theme = themes[themeName];
      for (const [on, fill] of [['on-pos', 'pos'], ['on-neg', 'neg'], ['on-warn', 'warn'], ['paper-ink', 'paper']] as const) {
        assert.ok(theme[on] && theme[fill], `${themeName} defines both --${on} and --${fill}`);
        const ratio = contrastRatio(theme[on], theme[fill]);
        assert.ok(ratio >= AA_NORMAL_TEXT - 0.005, `${themeName}: --${on} on --${fill} is ${ratio.toFixed(2)}:1, below AA`);
      }
    });

    test(`${themeName}: the dedicated keyboard focus colour meets 3:1 on every surface and focused tint`, () => {
      const theme = themes[themeName];
      assert.ok(theme.focus, `${themeName} defines --focus`);
      for (const surface of ['ink', 'surface', 'panel', 'elevated']) {
        const ratio = contrastRatio(theme.focus, theme[surface]);
        assert.ok(ratio >= 3, `${themeName}: --focus on --${surface} is ${ratio.toFixed(2)}:1, below 3:1`);
      }
      const alpha = themeName === 'dark' ? 0.15 : 0.1;
      for (const surface of ['ink', 'surface', 'panel', 'elevated']) {
        const tinted = composite(theme.brass, theme[surface], alpha);
        const ratio = contrastRatio(theme.focus, tinted);
        assert.ok(ratio >= 3, `${themeName}: --focus on brass-tinted --${surface} is ${ratio.toFixed(2)}:1, below 3:1`);
      }
    });

    test(`${themeName}: the brass label on the tinted chip --brass-soft meets AA`, () => {
      const alpha = themeName === 'dark' ? 0.14 : 0.1;
      const chip = composite(theme.brass, theme.panel, alpha);
      assert.ok(contrastRatio(theme.brass, chip) >= AA_NORMAL_TEXT - 0.005);
      assert.ok(contrastRatio(theme.text, chip) >= AA_NORMAL_TEXT - 0.005, `${themeName}: selected text on brass-soft misses AA`);
      for (const surface of [theme.ink, theme.surface, theme.panel, theme.elevated]) {
        const selectedSurface = composite(theme.brass, surface, alpha);
        assert.ok(contrastRatio(theme.text, selectedSurface) >= AA_NORMAL_TEXT - 0.005, `${themeName}: selected text on tinted surface misses AA`);
        assert.ok(contrastRatio(theme.brass, selectedSurface) >= 3, `${themeName}: selected border/focus cue misses non-text contrast`);
      }
    });

    test(`${themeName}: --warn text on a warn-tinted banner and button meets AA`, () => {
      const theme = themes[themeName];
      const surfaces = themeName === 'light' ? ['ink', 'surface', 'panel', 'elevated'] : ['ink'];
      for (const surface of surfaces) {
        const banner = composite(theme.warn, theme[surface], 0.1);
        const button = composite(theme.warn, banner, 0.2);
        assert.ok(contrastRatio(theme.warn, banner) >= AA_NORMAL_TEXT - 0.005,
          `${themeName}: --warn on the 10% banner over --${surface} is ${contrastRatio(theme.warn, banner).toFixed(2)}:1, below 4.5:1`);
        assert.ok(contrastRatio(theme.warn, button) >= AA_NORMAL_TEXT - 0.005,
          `${themeName}: --warn on the 10% banner + 20% button tint over --${surface} is ${contrastRatio(theme.warn, button).toFixed(2)}:1, below 4.5:1`);
        if (themeName === 'light') {
          const hover = composite(theme.warn, banner, 0.3);
          assert.ok(contrastRatio(theme.warn, hover) >= AA_NORMAL_TEXT - 0.005,
            `light: --warn on the 10% banner + 30% hover tint over --${surface} is ${contrastRatio(theme.warn, hover).toFixed(2)}:1, below 4.5:1`);
        }
      }
    });

    test(`${themeName}: --brass-text on brass tints from 5% to 20% meets AA on every surface`, () => {
      const theme = themes[themeName];
      assert.ok(theme['brass-text'], `${themeName} defines --brass-text`);
      for (const alpha of [0.05, 0.1, 0.14, 0.15, 0.2]) {
        for (const surface of ['ink', 'surface', 'panel', 'elevated']) {
          const tinted = composite(theme.brass, theme[surface], alpha);
          const ratio = contrastRatio(theme['brass-text'], tinted);
          assert.ok(ratio >= AA_NORMAL_TEXT - 0.005,
            `${themeName}: --brass-text on ${Math.round(alpha * 100)}% brass over --${surface} is ${ratio.toFixed(2)}:1, below 4.5:1`);
        }
      }
    });
  }

  // #1333 P0.5: the foreground on a --brass fill is a token of its own (--on-brass), so a button
  // never hardcodes black or white against a theme-dependent brass: black on light #7A550E was
  // 3.13:1, white on the light theme's white --elevated hover was a nominal 1:1.
  describe('#1333 P0.5: the semantic pair on a brass fill', () => {
    for (const themeName of ['dark', 'light'] as const) {
      test(`${themeName}: --on-brass on --brass and on --brass-hover meets AA`, () => {
        const theme = themes[themeName];
        assert.ok(theme['on-brass'], `${themeName} defines --on-brass`);
        assert.ok(theme['brass-hover'], `${themeName} defines --brass-hover`);
        assert.ok(contrastRatio(theme['on-brass'], theme.brass) >= AA_NORMAL_TEXT - 0.005,
          `${themeName}: on-brass on brass ${contrastRatio(theme['on-brass'], theme.brass).toFixed(2)}`);
        assert.ok(contrastRatio(theme['on-brass'], theme['brass-hover']) >= AA_NORMAL_TEXT - 0.005,
          `${themeName}: on-brass on brass-hover ${contrastRatio(theme['on-brass'], theme['brass-hover']).toFixed(2)}`);
      });
    }

    test('AsyncButton paints its variants with the semantic pair, never a hardcoded white/black', () => {
      const source = readFileSync(new URL('../components/ui/AsyncButton.tsx', import.meta.url), 'utf8');
      assert.ok(!source.includes('hover:text-white'), 'secondary hover must not turn white on the light theme');
      assert.ok(!/text-black/.test(source), 'a brass fill takes --on-brass, not text-black');
      assert.ok(source.includes('var(--on-brass)'), 'primary/outline use --on-brass');
    });

    test('.btn-primary paints its label with --on-brass', () => {
      assert.match(css, /\.btn-primary \{[^}]*text-\[var\(--on-brass\)\]/s);
    });
  });

  test('#1333 P1 selected-state cue is balanced, non-color and follows ARIA state', () => {
    // docs/DESIGN_SYSTEM.md selected-state contract: soft accent fill, ONE boundary,
    // semibold text as the non-color cue, no underline, no inset border, no side rail.
    const selectedRule = css.match(/\.option-state:where\(\[aria-pressed="true"\], \[aria-selected="true"\], \[aria-checked="true"\], \[aria-current\]:not\(\[aria-current="false"\]\)\)\s*\{([^}]*)\}/s);
    assert.ok(selectedRule, 'the selected state follows ARIA state');
    const rule = selectedRule[1];
    assert.match(rule, /position:\s*relative/);
    assert.match(rule, /background-color:\s*var\(--brass-soft\)/);
    assert.match(rule, /border-color:\s*var\(--brass\)/);
    assert.match(rule, /color:\s*var\(--text\)/);
    assert.match(rule, /font-weight:\s*600/, 'semibold text is the non-color selection cue');
    assert.match(rule, /text-decoration-line:\s*none/, 'selected controls are not heavily underlined');
    assert.match(rule, /box-shadow:\s*none/, 'no inset border or second boundary');
    assert.doesNotMatch(css, /\.option-state[^{]*\{[^}]*scale\(/, 'selection must not change control dimensions');
    assert.doesNotMatch(css, /\.option-state[^{]*\{[^}]*inset\s+0\s+0\s+0\s+1px/, 'no inset second border');
    assert.match(css, /\[data-reorder-item\]\[data-reorder-drop\]::before/,
      'drag-and-drop drop indicators must be preserved');
  });

  test('#1333 P1 text links have a resting cue without a filled-button treatment', () => {
    assert.match(css, /\.link-affordance\s*\{[^}]*color:\s*var\(--brass\)[^}]*text-decoration-line:\s*underline/s);
    assert.match(css, /\.link-affordance:hover\s*\{[^}]*var\(--brass-hover\)/);
    assert.ok(!/\.link-affordance\s*\{[^}]*background-color/s.test(css));
    for (const themeName of ['dark', 'light'] as const) {
      const theme = themes[themeName];
      for (const surface of ['ink', 'surface', 'panel', 'elevated']) {
        assert.ok(contrastRatio(theme.brass, theme[surface]) >= AA_NORMAL_TEXT, `${themeName} link on ${surface} misses AA`);
        assert.ok(contrastRatio(theme['brass-hover'], theme[surface]) >= AA_NORMAL_TEXT, `${themeName} hovered link on ${surface} misses AA`);
      }
    }
  });

  test('#1333 P1 focus remains visible and reduced motion is respected globally', () => {
    assert.match(css, /:where\(a, button, input, select, textarea, summary, \[tabindex\], \[role="button"\], \[role="switch"\]\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus\)/s);
    assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
  });

  test('high contrast preference strengthens text, boundaries and focus in both themes', () => {
    const high = {
      dark: parseTheme(css, 'html.high-contrast'),
      light: parseTheme(css, 'html.light.high-contrast'),
    };
    for (const themeName of ['dark', 'light'] as const) {
      const base = themes[themeName];
      const hc = high[themeName];
      for (const token of ['text', 'muted', 'faint', 'line', 'focus'] as const) {
        assert.ok(hc[token], `${themeName} high contrast defines --${token}`);
        assert.notEqual(hc[token], base[token], `${themeName} high contrast overrides --${token}`);
      }
      for (const surface of ['ink', 'surface', 'panel', 'elevated'] as const) {
        const background = base[surface];
        assert.ok(contrastRatio(hc.text, background) >= 7, `${themeName} high contrast text on ${surface} misses AAA`);
        assert.ok(contrastRatio(hc.muted, background) >= 7, `${themeName} high contrast muted on ${surface} misses AAA`);
        assert.ok(contrastRatio(hc.faint, background) >= 4.5, `${themeName} high contrast faint on ${surface} misses AA`);
        assert.ok(contrastRatio(hc.focus, background) >= 3, `${themeName} high contrast focus on ${surface} misses 3:1`);
        assert.ok(contrastRatio(hc.line, background) >= 3, `${themeName} high contrast boundary on ${surface} misses 3:1`);
      }
    }
    assert.match(css, /html\.high-contrast :where\([^)]*\):focus-visible\s*\{[^}]*outline-width:\s*3px/s);
    const settings = readFileSync(new URL('../components/platform/settings/AppearanceSettings.tsx', import.meta.url), 'utf8');
    assert.ok(!settings.includes('bg-black'), 'switch knobs use semantic tokens, never a hardcoded black');
  });

  test('every pair used as text meets AA or is one of the two documented offenders', () => {
    const offenders = new Set(['faint/elevated', 'neg/elevated']);
    for (const themeName of ['dark', 'light'] as const) {
      for (const [text, pairs] of Object.entries(FLOORS[themeName])) {
        for (const surface of Object.keys(pairs)) {
          const key = `${text}/${surface}`;
          if (themeName === 'dark' && offenders.has(key)) continue;
          assert.ok(
            contrastRatio(themes[themeName][text], themes[themeName][surface]) >= AA_NORMAL_TEXT - 0.005,
            `${themeName} ${key} fell below AA`,
          );
        }
      }
    }
  });
});

describe('the dark bar and button are dark in both themes', () => {
  test('what is written on them uses the dark colours, also when the page is light', () => {
    assert.match(css, /\[class~="bg-\[var\(--contrast-bg\)\]"\],\s*:root, \.dark \{/);
    const dark = parseTheme(css, '.dark');
    for (const token of ['text', 'muted', 'faint', 'pos', 'neg', 'warn', 'brass-text']) {
      assert.ok(contrastRatio(dark[token], '#0E2229') >= 4.5, `--${token} on the dark bar`);
    }
  });
});
