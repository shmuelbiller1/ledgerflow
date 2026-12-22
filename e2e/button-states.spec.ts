import { test, expect, type Page } from '@playwright/test';

/**
 * #1333 P0.5: every shared button kind, as it renders, keeps readable text in both themes in each state
 * a person can see: at rest, under the pointer, focused from the keyboard, selected and loading.
 * Text contrast is measured from the computed colours, painted on a canvas so that any CSS colour
 * syntax and see-through backgrounds give the colour on screen. Disabled buttons are exempt (WCAG),
 * but must look different from the same button enabled.
 */
const VARIANTS = ['primary', 'secondary', 'danger', 'ghost', 'outline'] as const;
const CLASSES = ['btn-primary', 'btn-tonal', 'btn-quiet', 'btn-danger'] as const;

async function mount(page: Page, theme: 'light' | 'dark') {
  await page.route('**/button-states-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en" class="${theme}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/src/index.css"></head><body style="background:var(--surface);color:var(--text)"><div id="fixture" style="padding:16px"></div></body></html>` }));
  await page.goto('/button-states-fixture');
  await page.evaluate(async ({ variants, classes }) => {
    const refresh = await import(/* @vite-ignore */ '/@react-refresh' as string);
    refresh.default.injectIntoGlobalHook(window);
    Object.assign(window, { $RefreshReg$: () => {}, $RefreshSig$: () => (type: unknown) => type, __vite_plugin_react_preamble_installed__: true });
    const paths = ['/node_modules/.vite/deps/react.js', '/node_modules/.vite/deps/react-dom_client.js', '/src/components/ui/AsyncButton.tsx'];
    const [{ default: React }, { default: { createRoot } }, { default: AsyncButton }] = await Promise.all(paths.map(path => import(/* @vite-ignore */ path)));
    const h = React.createElement;
    createRoot(document.getElementById('fixture')!).render(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '12px' } },
      ...variants.flatMap(v => [
        h(AsyncButton, { key: v, variant: v }, `async ${v}`),
        h(AsyncButton, { key: `${v}-off`, variant: v, disabled: true }, `async ${v} off`),
        h(AsyncButton, { key: `${v}-busy`, variant: v, loading: true, loadingText: `async ${v} busy` }, v),
      ]),
      ...classes.flatMap(c => [
        h('button', { key: c, type: 'button', className: c }, c),
        h('button', { key: `${c}-off`, type: 'button', className: c, disabled: true }, `${c} off`),
      ]),
      h('button', { type: 'button', className: 'btn-tonal option-state', 'aria-pressed': true }, 'selected choice'),
    ));
  }, { variants: VARIANTS, classes: CLASSES });
  await expect(page.getByRole('button', { name: 'selected choice' })).toBeVisible();
}

/** Text colour against what is behind it, once transitions have finished. */
async function contrast(page: Page, name: string): Promise<number> {
  return page.getByRole('button', { name, exact: true }).evaluate(async el => {
    // every transition on the page, the background behind the button too (the spinners never finish)
    await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => null)));
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const paint = (colour: string) => { ctx.fillStyle = colour; ctx.fillRect(0, 0, 1, 1); };
    const read = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const chain: Element[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) chain.unshift(node);
    paint('#fff');
    for (const node of chain.slice(0, -1)) paint(getComputedStyle(node).backgroundColor);
    const behind = read();
    const style = getComputedStyle(el);
    paint(style.backgroundColor);
    // the site-wide hover wash is a background image: a flat gradient of one see-through colour
    const wash = /(?:rgba?|color|oklab|oklch|color-mix)\((?:[^()]|\([^()]*\))*\)/.exec(style.backgroundImage)?.[0];
    if (wash) paint(wash);
    let back = read();
    paint(style.color);
    let front = read();
    // a see-through button shows what is behind it through both its text and its fill
    const opacity = Number(style.opacity);
    const dim = (rgb: number[]) => rgb.map((v, i) => Math.round(v * opacity + behind[i] * (1 - opacity)));
    back = dim(back);
    front = dim(front);
    const light = (rgb: number[]) => rgb.map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const [hi, lo] = [light(front), light(back)].sort((a, b) => b - a);
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`shared buttons stay readable in every state (${theme})`, async ({ page }) => {
    await mount(page, theme);
    const names = [...VARIANTS.map(v => `async ${v}`), ...CLASSES, 'selected choice'];
    const failures: string[] = [];
    const check = async (name: string, state: string) => {
      const ratio = await contrast(page, name);
      if (ratio < 4.5) failures.push(`${name} ${state}: ${ratio}:1`);
    };
    for (const name of names) {
      const button = page.getByRole('button', { name, exact: true });
      await page.mouse.move(0, 0);
      await check(name, 'at rest');
      await button.hover();
      await check(name, 'under the pointer');
      await page.mouse.move(0, 0);
      await button.focus();
      await check(name, 'focused');
      await button.blur();
    }
    for (const v of VARIANTS) await check(`async ${v} busy`, 'loading');
    // the same buttons sit on cards, menus and the page behind them
    for (const surface of ['--panel', '--elevated', '--ink']) {
      await page.evaluate(token => { document.body.style.background = `var(${token})`; }, surface);
      for (const name of names) await check(name, `at rest on ${surface}`);
    }
    expect(failures).toEqual([]);
    for (const name of [...VARIANTS.map(v => `async ${v}`), ...CLASSES]) {
      const look = (label: string) => page.getByRole('button', { name: label, exact: true }).evaluate(el => getComputedStyle(el).opacity);
      expect(await look(`${name} off`), `${name} looks disabled`).not.toBe(await look(name));
    }
  });
}
