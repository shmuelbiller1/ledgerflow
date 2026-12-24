import { words } from './helpers/words';
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { initGuest, setThemeAndLanguage } from './helpers/phase9Matrix';
import { onboardingText } from '../src/lib/i18n/onboardingTranslations';
import type { UiLanguageTag } from '../src/lib/i18n/useUiLanguage';

/**
 * Rendered contrast and hover-only regressions for signed-out pages and the guest sample:
 *  - AuthScreen (sign-in, sign-up, password-rule error, consent error, legal modal, reset prompt)
 *  - guest Dashboard (including the compact Saved Views summary)
 *  - /make-invoice, /status, /c/<token>, /e/<token>, /i/<token>
 *  - the transient InitializationScreen before it unmounts
 *
 * Unlike a token scan, every check computes the rendered foreground against the real background
 * composited through transparent ancestors, before/after hover and focus, and also flags
 * interactive controls that are invisible until hover/focus.
 */

interface ContrastFailure {
  selector: string;
  text: string;
  fg: string;
  bg: string;
  ratio: number;
  required: number;
  reason: string;
}

async function audit(page: Page, scope = 'body'): Promise<ContrastFailure[]> {
  return page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector);
    if (!root) return [{ selector: scopeSelector, text: '', fg: '', bg: '', ratio: 0, required: 4.5, reason: 'contrast scope not found' }];
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('2D canvas unavailable for colour normalisation');
    const cache = new Map<string, [number, number, number, number]>();
    const parse = (css: string): [number, number, number, number] => {
      const key = css || 'rgba(0, 0, 0, 0)';
      const hit = cache.get(key);
      if (hit) return hit;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'rgba(0, 0, 0, 0)';
      context.fillStyle = key;
      context.fillRect(0, 0, 1, 1);
      const data = context.getImageData(0, 0, 1, 1).data;
      const parsed: [number, number, number, number] = [data[0], data[1], data[2], data[3] / 255];
      cache.set(key, parsed);
      return parsed;
    };
    const blend = (top: number[], bottom: number[]): [number, number, number, number] => {
      const a = top[3];
      return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
    };
    const bgCache = new WeakMap<Element, [number, number, number, number]>();
    const backgroundOf = (element: Element): [number, number, number, number] => {
      const cached = bgCache.get(element);
      if (cached) return cached;
      const layers: Array<[number, number, number, number]> = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if (color[3] > 0.001) layers.push(color);
      }
      const html = document.documentElement;
      const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
      let result: [number, number, number, number];
      if (bodyBg[3] > 0.999) result = bodyBg;
      else {
        const htmlBg = parse(getComputedStyle(html).backgroundColor);
        result = htmlBg[3] > 0.999
          ? htmlBg
          : (html.classList.contains('dark') ? [10, 25, 32, 1] : [255, 255, 255, 1]);
        if (htmlBg[3] > 0.001 && htmlBg[3] <= 0.999) result = blend(htmlBg, result);
        if (bodyBg[3] > 0.001) result = blend(bodyBg, result);
      }
      for (let index = layers.length - 1; index >= 0; index -= 1) result = blend(layers[index], result);
      bgCache.set(element, result);
      return result;
    };
    const luminance = (color: number[]): number => {
      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
    };
    const contrast = (a: number[], b: number[]): number => {
      const first = luminance(a);
      const second = luminance(b);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };
    const alphaOf = (element: Element): number => {
      let alpha = 1;
      for (let node: Element | null = element; node; node = node.parentElement) {
        alpha *= Number.parseFloat(getComputedStyle(node).opacity || '1');
      }
      return alpha;
    };
    const visible = (element: Element): boolean => {
      if (element.closest('.sr-only')) return false;
      const box = element.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const describe = (element: Element): string => {
      const tag = element.tagName.toLowerCase();
      const id = element.id ? `#${element.id}` : '';
      const cls = typeof (element as HTMLElement).className === 'string'
        ? `.${(element as HTMLElement).className.trim().split(/\s+/).slice(0, 3).join('.')}`
        : '';
      const text = (element.textContent || '').trim().slice(0, 48).replace(/\s+/g, ' ');
      return `${tag}${id}${cls}${text ? ` "${text}"` : ''}`;
    };
    const failures: ContrastFailure[] = [];
    const elements = Array.from(root.querySelectorAll('*'));
    if (root instanceof HTMLElement) elements.unshift(root);
    const skipped = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION', 'TITLE', 'META', 'LINK']);
    for (const element of elements) {
      if (skipped.has(element.tagName.toUpperCase())) continue;
      if (!visible(element)) continue;
      if (element.closest('[aria-hidden="true"]') && !element.matches('button, a, [role="button"], [role="link"]')) continue;
      const style = getComputedStyle(element);
      const directText = Array.from(element.childNodes).some(node => node.nodeType === Node.TEXT_NODE && (node.textContent || '').trim().length > 0);
      const isField = ['INPUT', 'SELECT', 'TEXTAREA'].includes(element.tagName) && !['hidden', 'checkbox', 'radio'].includes((element as HTMLInputElement).type);
      const label = element.getAttribute('aria-label') || element.getAttribute('title') || '';
      const iconOnly = element.matches('button, a, [role="button"], [role="link"]') && Boolean(label) && Boolean(element.querySelector('svg, img')) && !directText;
      if (!directText && !isField && !iconOnly) continue;
      if (element.closest('button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]')) continue;
      const alpha = alphaOf(element);
      if (element.matches('button, a, [role="button"], [role="link"], summary, [role="tab"]') && alpha < 0.5) {
        failures.push({
          selector: describe(element), text: (element.textContent || '').trim().slice(0, 60),
          fg: style.color, bg: '', ratio: 0, required: 4.5,
          reason: `interactive control is invisible until hover/focus (effective opacity ${alpha.toFixed(2)})`,
        });
      }
      const background = backgroundOf(element);
      const foreground = parse(style.color);
      const composited = blend([foreground[0], foreground[1], foreground[2], foreground[3] * alpha], background);
      const ratio = contrast(composited, background);
      const fontSize = Number.parseFloat(style.fontSize);
      const bold = Number(style.fontWeight) >= 700;
      const large = fontSize >= 24 || (fontSize >= 18.66 && bold);
      const required = large ? 3 : 4.5;
      if (ratio < required - 0.01) {
        failures.push({
          selector: describe(element), text: (element.textContent || '').trim().slice(0, 60),
          fg: style.color,
          bg: `rgb(${background.slice(0, 3).map(value => Math.round(value)).join(',')})`,
          ratio: Math.round(ratio * 100) / 100, required,
          reason: 'rendered text contrast is below WCAG AA',
        });
      }
    }
    for (const icon of Array.from(root.querySelectorAll('button[aria-label] svg, a[aria-label] svg'))) {
      if (!visible(icon)) continue;
      if (icon.closest('[aria-hidden="true"]') && !icon.closest('button, a')) continue;
      const control = icon.closest('button, a');
      if (control && ((control instanceof HTMLButtonElement && control.disabled) || control.getAttribute('aria-disabled') === 'true')) continue;
      const style = getComputedStyle(icon);
      const background = backgroundOf(icon);
      const foreground = parse(style.color);
      const alpha = alphaOf(icon);
      const composited = blend([foreground[0], foreground[1], foreground[2], foreground[3] * alpha], background);
      const ratio = contrast(composited, background);
      if (ratio < 3 - 0.01) {
        failures.push({
          selector: describe(icon), text: (icon.closest('button, a')?.getAttribute('aria-label') || '').slice(0, 60),
          fg: style.color,
          bg: `rgb(${background.slice(0, 3).map(value => Math.round(value)).join(',')})`,
          ratio: Math.round(ratio * 100) / 100, required: 3,
          reason: 'essential icon contrast is below 3:1',
        });
      }
    }
    return failures;
  }, scope);
}

async function expectReadable(page: Page, scope: string, label: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // A message that is just coming up or going away is see-through for that moment: judge it once it is there, or gone.
  await expect(page.locator('[data-sonner-toast][data-mounted="false"], [data-sonner-toast][data-removed="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    // Finish every finite transition/animation at its resting state. Waiting on `finished` can hang
    // on a paused or looping toast animation; finishing is bounded and gives the final colors.
    for (const animation of document.getAnimations()) {
      const end = animation.effect?.getComputedTiming().endTime;
      if (typeof end === 'number' && Number.isFinite(end)) {
        try { animation.finish(); } catch { /* already idle or non-finishable */ }
      }
    }
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  const failures = await audit(page, scope);
  expect(failures, `${label}: ${JSON.stringify(failures, null, 2)}`).toEqual([]);
}

let probeCounter = 0;
async function expectElementReadable(page: Page, locator: Locator, label: string): Promise<void> {
  probeCounter += 1;
  const probe = `contrast-probe-${probeCounter}`;
  await locator.evaluate((element, value) => element.setAttribute('data-contrast-probe', value), probe);
  await expectReadable(page, `[data-contrast-probe="${probe}"]`, label);
  await locator.evaluate(element => element.removeAttribute('data-contrast-probe'));
}

async function exerciseHoverAndFocus(page: Page, controls: Array<[Locator, string]>): Promise<void> {
  for (const [locator, label] of controls) {
    await expect(locator, `${label} is visible`).toBeVisible();
    await locator.scrollIntoViewIfNeeded();
    await locator.hover();
    await expectElementReadable(page, locator, `${label} (hover)`);
    await locator.focus();
    await expectElementReadable(page, locator, `${label} (focus)`);
  }
}

async function prepareSignedOut(page: Page, width: number, theme: 'light' | 'dark', language: UiLanguageTag): Promise<void> {
  await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(({ selectedTheme, selectedLanguage }) => {
    localStorage.clear();
    localStorage.setItem('lf_theme', selectedTheme);
    localStorage.setItem('lf_language', selectedLanguage);
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  }, { selectedTheme: theme, selectedLanguage: language });
  await page.route('**/api/v1/public/registration-status', route => route.fulfill({
    json: { registrationAllowed: true, maxRegistrationLimit: 100, totalSystemUsers: 0 },
  }));
}

const AUTH_WIDTHS = [390, 1280, 1920] as const;
for (const width of AUTH_WIDTHS) {
  for (const theme of ['light', 'dark'] as const) {
    for (const language of ['en', 'he'] as const) {
      test(`logged-out auth contrast ${width}px ${theme} ${language}`, async ({ page }) => {
        test.setTimeout(120_000);
        await prepareSignedOut(page, width, theme, language);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#auth-email-input')).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('html')).toHaveAttribute('dir', language === 'he' ? 'rtl' : 'ltr');
        const t = (key: Parameters<typeof onboardingText>[0]) => onboardingText(key, language);
        await expectReadable(page, 'main', `sign-in ${width}px ${theme} ${language}`);

        const submit = page.getByRole('button', { name: t('auth.aria.submitLogin') });
        const google = page.getByRole('button', { name: t('auth.aria.google') });
        const guest = page.getByRole('button', { name: t('auth.aria.guest') });
        const forgot = page.locator('form > button[type="button"]');
        const freeInvoice = page.getByRole('link', { name: t('auth.freeInvoice') });
        const switchMode = page.locator('main p button').last();
        const footerTerms = page.locator('main div.border-t button').first();
        await exerciseHoverAndFocus(page, [
          [submit, 'email sign-in submit'],
          [google, 'Google sign-in'],
          [guest, 'Continue as Guest'],
          [forgot, 'Forgot your password'],
          [freeInvoice, 'free invoice link'],
          [switchMode, 'switch to sign-up'],
          [footerTerms, 'footer Terms of Service'],
        ]);

        // Sign-up form, including its password rule, validation errors and consent links.
        await switchMode.click();
        await expect(page.locator('#auth-agree-input')).toBeVisible({ timeout: 15_000 });
        await expectReadable(page, 'main', `sign-up ${width}px ${theme} ${language}`);
        await page.locator('#auth-email-input').fill('new@example.test');
        await page.locator('#auth-password-input').fill('short');
        await page.locator('form button[type="submit"]').click();
        await expect(page.locator('#auth-password-error')).toBeVisible();
        await expectReadable(page, 'main', `sign-up password error ${width}px ${theme} ${language}`);
        await page.locator('#auth-password-input').fill('blue-harbor-41-lantern');
        await page.locator('form button[type="submit"]').click();
        await expect(page.locator('#auth-agree-error')).toBeVisible();
        await expectReadable(page, 'main', `sign-up consent error ${width}px ${theme} ${language}`);

        // Legal modal opened from the sign-up consent line.
        await page.locator('form label button').first().click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible({ timeout: 15_000 });
        await expectReadable(page, '[role="dialog"]', `legal modal ${width}px ${theme} ${language}`);
        await dialog.getByRole('button', { name: words(language, 'legal', 'legalModal.closeModal') }).click();
        await expect(dialog).toHaveCount(0);

        // Back to sign-in: the reset prompt with an empty email must be visible/readable too.
        await page.locator('main p button').last().click();
        await expect(page.locator('#auth-agree-input')).toHaveCount(0);
        await page.locator('#auth-email-input').fill('');
        await forgot.click();
        await expect(page.locator('[data-sonner-toast]')).toBeVisible({ timeout: 10_000 });
        await expectReadable(page, 'body', `password reset prompt ${width}px ${theme} ${language}`);
      });
    }
  }
}

for (const width of [390, 1280, 1920] as const) {
  test(`Continue as Guest opens the sample workspace with empty inputs and readable dashboard ${width}px`, async ({ page }, testInfo: TestInfo) => {
    test.setTimeout(90_000);
    await prepareSignedOut(page, width, 'light', 'en');
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#auth-email-input')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#auth-email-input')).toHaveValue('');
    await expect(page.locator('#auth-password-input')).toHaveValue('');
    await expectReadable(page, 'main', `empty sign-in before Guest ${width}px`);
    await page.evaluate(() => document.fonts.ready);
    await testInfo.attach(`auth-before-guest-${width}.png`, { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByRole('button', { name: 'Continue as Guest' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#auth-email-input')).toHaveCount(0);
    await expectReadable(page, 'body', `guest sample dashboard after Guest ${width}px`);
    await testInfo.attach(`guest-workspace-${width}.png`, { body: await page.screenshot(), contentType: 'image/png' });
  });
}

for (const width of [390, 1280] as const) {
  for (const theme of ['light', 'dark'] as const) {
    for (const language of ['en', 'he'] as const) {
      test(`guest dashboard contrast ${width}px ${theme} ${language}`, async ({ page }) => {
        test.setTimeout(120_000);
        await initGuest(page);
        await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
        await page.goto('/#dashboard', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#main-content').getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible({ timeout: 30_000 });
        // Disable transitions before switching theme: inherited colour transitions can stick on a
        // descendant when the custom properties flip, which would audit a mid-transition colour.
        await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
        await setThemeAndLanguage(page, theme, language);
        await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /light/);
        await expectReadable(page, 'body', `guest dashboard ${width}px ${theme} ${language}`);

        const toggle = page.getByRole('button', { name: /^(Show|Hide) views|^(הצגת|הסתרת) התצוגות/ });
        if (width <= 390) {
          await expect(toggle).toBeVisible();
          await expect(toggle).toHaveAttribute('aria-expanded', 'false');
          await exerciseHoverAndFocus(page, [[toggle, 'Saved Views summary toggle']]);
          await toggle.click();
          await expect(toggle).toHaveAttribute('aria-expanded', 'true');
          await expectReadable(page, 'body', `guest dashboard expanded views ${width}px ${theme} ${language}`);
        }
        const firstView = page.locator('[id^="saved-views-chips"] button.option-state').first();
        await expect(firstView).toBeVisible();
        await exerciseHoverAndFocus(page, [[firstView, 'first Saved View']]);
        const phoneNav = page.getByRole('navigation', { name: /^(Phone navigation|ניווט בטלפון)$/ }).getByRole('button').first();
        if (width <= 390 && await phoneNav.isVisible()) {
          await exerciseHoverAndFocus(page, [[phoneNav, 'phone navigation item']]);
        } else if (width >= 1280) {
          await exerciseHoverAndFocus(page, [[page.getByTestId('nav-dashboard'), 'desktop navigation item']]);
        }
      });
    }
  }
}

const PUBLIC_SCREENS: Array<{
  id: string;
  path: string;
  ready: (page: Page) => Locator;
  route?: (page: Page) => Promise<void>;
  scope: string;
}> = [
  {
    id: 'make-invoice', path: '/make-invoice', scope: 'main',
    ready: page => page.getByRole('heading', { name: /Make an invoice/ }),
  },
  {
    id: 'status', path: '/status', scope: 'main',
    ready: page => page.getByRole('heading', { name: 'System status' }),
    route: async page => {
      await page.route('**/api/v1/public/status', route => route.fulfill({ json: {
        state: 'operational', checkedAt: '2026-12-21T00:00:00.000Z',
        components: [
          { id: 'database', name: 'Database', state: 'operational', detail: 'Connected' },
          { id: 'signin', name: 'Sign-in', state: 'operational', detail: 'Configured' },
          { id: 'email', name: 'Email', state: 'not_configured', detail: 'Not set up' },
        ],
      } }));
    },
  },
  {
    id: 'portal', path: '/c/portal-token', scope: 'main',
    ready: page => page.getByRole('heading', { name: /Invoices for/ }),
    route: async page => {
      await page.route('**/api/v1/invoices/public/portal/**', route => route.fulfill({ json: {
        business: 'Harbor & Olive Supply Co.', customer: 'Beacon Market Group', currency: 'USD', owedCents: 56036,
        invoices: [
          { number: 'INV-2026-0001', date: '2026-01-02', dueDate: '2026-02-01', totalCents: 19593, dueCents: 0, currency: 'USD', status: 'paid', payPath: '/i/inv-1' },
          { number: 'INV-2026-0271', date: '2026-10-02', dueDate: '2026-11-01', totalCents: 70636, dueCents: 56036, currency: 'USD', status: 'overdue', payPath: '/i/inv-271' },
        ],
      } }));
    },
  },
  {
    id: 'estimate', path: '/e/sign-token', scope: 'main',
    ready: page => page.getByRole('heading', { name: /Estimate/ }),
    route: async page => {
      await page.route('**/api/v1/invoices/public/estimate/**', route => route.fulfill({ json: {
        estimate: {
          company: 'Harbor & Olive Supply Co.', number: 'EST-2026-0014', date: '2026-10-01', expiryDate: '2026-11-01',
          customerName: 'Beacon Market Group', currency: 'USD', taxCents: 1200, amountCents: 16200,
          notes: 'Valid for 30 days.', state: 'open',
          lines: [{ key: 'line-1', description: 'Warehouse shelving', quantity: 2, amountCents: 15000 }],
        },
      } }));
    },
  },
  {
    id: 'public-invoice', path: '/i/pay-token', scope: 'body',
    ready: page => page.getByRole('heading', { name: /Invoice INV-2026-0007/ }),
    route: async page => {
      await page.route('**/api/v1/invoices/public/pay-token', route => route.fulfill({ json: {
        invoice: {
          id: 'inv-public', number: 'INV-2026-0007', date: '2026-09-01', dueDate: '2026-09-30',
          customerName: 'Beacon Market Group', amountCents: 12000, currency: 'USD', status: 'sent',
          paymentToken: 'pay-token', depositCents: 0, amountPaidCents: 0, payOnline: false,
          metadata: { memo: 'Monthly bookkeeping' },
        },
      } }));
    },
  },
];

for (const screen of PUBLIC_SCREENS) {
  test(`public ${screen.id} contrast light/dark phone/desktop`, async ({ page }) => {
    test.setTimeout(120_000);
    for (const width of [390, 1280] as const) {
      for (const theme of ['light', 'dark'] as const) {
        await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
        await page.addInitScript(({ selectedTheme }) => {
          localStorage.clear();
          localStorage.setItem('lf_theme', selectedTheme);
          localStorage.setItem('lf_language', 'en');
          localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
        }, { selectedTheme: theme });
        if (screen.route) await screen.route(page);
        await page.goto(screen.path, { waitUntil: 'domcontentloaded' });
        await expect(screen.ready(page)).toBeVisible({ timeout: 30_000 });
        await setThemeAndLanguage(page, theme, 'en');
        await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /light/);
        await expectReadable(page, screen.scope, `${screen.id} ${width}px ${theme}`);
        const controls = page.locator(`${screen.scope} button:not([disabled]), ${screen.scope} a[href]`);
        const count = Math.min(await controls.count(), 4);
        const pairs: Array<[Locator, string]> = [];
        for (let index = 0; index < count; index += 1) pairs.push([controls.nth(index), `${screen.id} control ${index + 1}`]);
        await exerciseHoverAndFocus(page, pairs);
      }
    }
  });
}

test('transient InitializationScreen is readable before it unmounts', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('lf_theme', 'light');
    localStorage.setItem('lf_language', 'en');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
    // Plant an expired stored session and hold its refresh request, so auth initialization stays
    // pending long enough to inspect the transient loading screen in dev and production builds.
    const heldSession = {
      access_token: 'held-access-token', token_type: 'bearer', expires_in: 1, expires_at: 1,
      refresh_token: 'held-refresh-token',
      user: {
        id: '00000000-0000-0000-0000-000000000000', aud: 'authenticated', role: 'authenticated',
        email: 'hold@example.test', app_metadata: {}, user_metadata: {}, created_at: new Date(0).toISOString(),
      },
    };
    for (const key of ['sb-sbxxbbscuwmlkvcvkbxi-auth-token', 'sb-ledgerflow-unconfigured-auth-token']) {
      localStorage.setItem(key, JSON.stringify(heldSession));
    }
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.includes('/auth/v1/token') ? new Promise<Response>(() => undefined) : originalFetch(input, init);
    };
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const loading = page.getByTestId('initialization-screen');
  await expect(loading).toBeVisible({ timeout: 15_000 });
  const dots = loading.locator('.rounded-full');
  await expect(dots).toHaveCount(4);
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
  for (const width of [390, 1280] as const) {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
    for (const theme of ['light', 'dark'] as const) {
      await setThemeAndLanguage(page, theme, 'en');
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /light/);
      await expectReadable(page, '[data-testid="initialization-screen"]', `initialization ${width}px ${theme}`);
      const dotColors = await dots.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
      const surface = await loading.evaluate(node => getComputedStyle(node).backgroundColor);
      expect(dotColors.every(color => color !== surface), `loading dots distinguish from the page background at ${width}px ${theme}`).toBe(true);
    }
  }
});
