/**
 * D-52: one colour palette for every chart, light and dark.
 *
 * The colours live in `src/index.css` as CSS variables (`--chart-1` … `--chart-8`, set once for the dark
 * theme on `:root` and once for `.light`), so a chart follows the theme without re-rendering and no chart
 * carries its own hex list. Charts take colours from here only; `chart-palette.test.ts` checks that every
 * colour stands out from the panel by at least 3:1 in both themes (WCAG 1.4.11, graphical objects) and that
 * the chart files hold no colour literals of their own.
 *
 * The order is colour-blind friendly (blue, amber, green, coral, purple, teal, pink, olive): neighbours in
 * the list differ in lightness as well as hue.
 */

/** How many distinct series colours the palette has; a ninth category starts again at the first. */
export const CHART_SERIES_COUNT = 8;

/** The series colour for the n-th series or category (0-based), wrapping after eight. */
export function chartColor(index: number): string {
  const safe = Number.isFinite(index) ? Math.abs(Math.trunc(index)) : 0;
  return `var(--chart-${(safe % CHART_SERIES_COUNT) + 1})`;
}

/** Fixed meanings, the same on every chart: money in is always green, money out always coral, and so on. */
export const chartColors = {
  revenue: 'var(--chart-pos)',
  expense: 'var(--chart-neg)',
  profit: chartColor(0),
  balance: chartColor(0),
  assets: chartColor(0),
  liabilities: chartColor(3),
  equity: chartColor(4),
  forecast: chartColor(1),
  /** the axis tick labels */
  axis: 'var(--chart-axis)',
  /** the background grid lines */
  grid: 'var(--chart-gridline)',
  /** text drawn on top of a filled block (icicle, treemap labels): readable on every series colour */
  onFill: 'var(--chart-on)',
} as const;

/** Axis tick style for recharts (`tick={chartTick}`), so ticks follow the theme. */
export const chartTick = { fill: chartColors.axis, fontSize: 12 } as const;
