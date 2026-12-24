/**
 * D-52: one chart palette, light and dark (src/lib/chartPalette.ts + the --chart-* variables in src/index.css).
 * Contrast is computed here from the CSS itself (WCAG relative luminance), never copied from the code.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CHART_SERIES_COUNT, chartColor, chartColors, chartTick } from '../lib/chartPalette';

const css = fs.readFileSync('src/index.css', 'utf8');

/** The declarations of the first block whose selector line matches, brace-matched. */
function block(from: number, selector: RegExp): string {
  const rest = css.slice(from);
  const match = selector.exec(rest);
  assert.ok(match, `no ${selector} block in src/index.css`);
  const open = from + match.index + match[0].length - 1;
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error('unclosed block');
}
const vars = (body: string) => Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
const base = css.indexOf('@layer base');
const dark = vars(block(base, /:root, \.dark, [^{\n]*\{/)); // .dark too: the gallery's dark half inside a light page
const light = vars(block(base, /\.light\s*\{/));
const print = vars(block(css.indexOf('Y-19'), /@media print\s*\{/));

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, `${hex} is not a #rrggbb colour`);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const series = (theme: Record<string, string>) => Array.from({ length: CHART_SERIES_COUNT }, (_, i) => theme[`chart-${i + 1}`]);

describe('D-52 chart palette', () => {
  test('hand-checked anchors: white on black is 21:1, a colour on itself 1:1', () => {
    assert.equal(Math.round(contrast('#FFFFFF', '#000000') * 100) / 100, 21);
    assert.equal(contrast('#2F6DB3', '#2F6DB3'), 1);
  });

  for (const [name, theme, backgrounds] of [
    ['dark', dark, [dark.panel, dark.elevated, dark.surface]],
    ['light', light, [light.panel, light.surface]],
    ['print', print, ['#FFFFFF']],
  ] as const) {
    test(`${name}: eight distinct series colours, each at least 3:1 on the chart backgrounds`, () => {
      const colours = series(theme);
      assert.equal(new Set(colours.map(c => c?.toLowerCase())).size, CHART_SERIES_COUNT, `${name} needs eight different colours`);
      for (const colour of colours) for (const background of backgrounds) {
        assert.ok(contrast(colour, background) >= 3, `${name} ${colour} on ${background} is ${contrast(colour, background).toFixed(2)}:1`);
      }
    });
    test(`${name}: text on a filled block (--chart-on) reads at 4.5:1 on every series colour`, () => {
      for (const colour of series(theme)) assert.ok(contrast(theme['chart-on'], colour) >= 4.5, `${name} ${theme['chart-on']} on ${colour}`);
    });
    test(`${name}: money in and money out are palette colours, axis labels readable at 4.5:1`, () => {
      const colours = series(theme);
      assert.ok(colours.includes(theme['chart-pos']) && colours.includes(theme['chart-neg']) && theme['chart-pos'] !== theme['chart-neg']);
      for (const background of backgrounds) assert.ok(contrast(theme['chart-axis'], background) >= 4.5, `${name} axis on ${background}`);
      assert.match(theme['chart-gridline'], /^rgba\(/);
    });
  }

  test('the series colour wraps after eight and never breaks on an odd index', () => {
    assert.deepEqual([0, 1, 7, 8, 9, 15, 16].map(chartColor), ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-8)', 'var(--chart-1)', 'var(--chart-2)', 'var(--chart-8)', 'var(--chart-1)']);
    assert.deepEqual([-1, 2.7, Number.NaN, Number.POSITIVE_INFINITY].map(chartColor), ['var(--chart-2)', 'var(--chart-3)', 'var(--chart-1)', 'var(--chart-1)']);
    assert.equal(chartColors.revenue, 'var(--chart-pos)');
    assert.equal(chartColors.expense, 'var(--chart-neg)');
    assert.equal(chartTick.fill, 'var(--chart-axis)');
  });

  test('every chart file takes its colours from the palette (no hex, hsl or rgba of its own)', () => {
    const files = [
      'src/components/charts/AccountIcicle.tsx', 'src/components/charts/CashRunwayChart.tsx', 'src/components/reporting/TaxChart.tsx', 'src/components/charts/AlgorithmChart.tsx', 'src/components/charts/ChartExploration.tsx',
      'src/components/charts/FinancialChartPanels.tsx', 'src/components/charts/FinancialSeriesPlot.tsx', 'src/components/forensics/ForensicAudit.tsx',
      'src/components/intelligence/D3LedgerVisualizer.tsx', 'src/components/intelligence/ProjectProfitMatrix.tsx', 'src/components/ledger/ProjectProfitabilityView.tsx',
    ];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      assert.ok(source.includes('lib/chartPalette'), `${file} does not use the palette`);
      // only the drawn marks are checked: fill/stroke/background values and recharts tick styles
      const literal = /(?:fill|stroke|background)\s*[=:]\s*\{?\s*[`'"](?:#[0-9a-f]{3,8}|hsl|rgba?\()/i.exec(source);
      assert.equal(literal, null, `${file} has its own chart colour: ${literal?.[0]}`);
    }
    const centre = fs.readFileSync('src/components/intelligence/IntelligenceCenter.tsx', 'utf8');
    const radar = centre.slice(centre.indexOf('<RadarChart'), centre.indexOf('</RadarChart>'));
    assert.ok(radar.length > 0 && !/#[0-9a-f]{6}/i.test(radar), 'the metrics radar uses the palette');
  });
});
