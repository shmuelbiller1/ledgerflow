import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type FullConfig } from '@playwright/test';

/**
 * The development server turns each screen into JavaScript the first time somebody opens it. On a busy CI machine the
 * test that happened to be first on a screen paid for that inside its own 5-second check, so every night another test
 * was "flaky" (#1373). Here every screen is opened once before the first test, so a test only waits for the screen.
 */
const SCREEN_LISTS = [
  'src/config/registry.tsx',
  'src/App.tsx',
  'src/core/layout/RootLayout.tsx',
  'src/components/layout/CommandPortal.tsx',
  'src/components/reporting/Reports.tsx',
];

/** The files these lists load on demand, as the addresses the development server gives them. */
export function screenModules(root: string): string[] {
  const found = new Set<string>();
  for (const list of SCREEN_LISTS) {
    const source = readFileSync(path.join(root, list), 'utf8');
    for (const [, target] of source.matchAll(/import\('(\.[^']+)'\)/g)) {
      const base = path.posix.join(path.posix.dirname(list), target);
      const file = ['', '.tsx', '.ts', '/index.tsx', '/index.ts'].map(end => base + end)
        .find(name => existsSync(path.join(root, name)) && statSync(path.join(root, name)).isFile());
      if (file) found.add(`/${file}`);
    }
  }
  return [...found];
}

export default async function warmScreens(config: FullConfig): Promise<void> {
  // On your own machine the server is usually running already; a built site has nothing to prepare.
  if (!process.env.CI || process.env.LF_EXTERNAL_WEB_SERVER === '1') return;
  const baseURL = config.projects[0]?.use.baseURL || 'http://localhost:3000';
  const started = Date.now();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch(config.projects[0]?.use.launchOptions);
    const page = await browser.newPage({ baseURL });
    await page.goto('/', { timeout: 60_000 });
    const modules = screenModules(process.cwd());
    const failed = await page.evaluate(async ({ urls, limit }) => {
      const ready = new Set<string>();
      const all = Promise.allSettled(urls.map(url => import(/* @vite-ignore */ url).then(() => ready.add(url))));
      // one file that never answers must not hold up the whole run
      await Promise.race([all, new Promise(resolve => { setTimeout(resolve, limit); })]);
      return urls.filter(url => !ready.has(url));
    }, { urls: modules, limit: 120_000 });
    console.log(`Prepared ${modules.length - failed.length} of ${modules.length} screens in ${Math.round((Date.now() - started) / 1000)} s.`);
    if (failed.length) console.warn(`Not prepared: ${failed.slice(0, 5).join(', ')}`);
  } catch (error) {
    // preparing only saves time: the tests still open every screen themselves and report what is wrong with it
    console.warn(`The screens could not be prepared: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await browser?.close();
  }
}
