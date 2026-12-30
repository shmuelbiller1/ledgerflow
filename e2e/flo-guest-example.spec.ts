import { test, expect, type Page } from '@playwright/test';

const EXAMPLE = {
  total: '$10,860.52',
  top: '$684.12',
  customer: 'Beacon Market Group 12',
};

async function openGuestFlo(page: Page, language: 'en' | 'he', theme: 'light' | 'dark') {
  await page.addInitScript(({ lang, theme: chosenTheme }) => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
    localStorage.setItem('lf_language', lang);
    localStorage.setItem('lf_theme', chosenTheme);
    localStorage.setItem('lf_font_family', 'inter');
    const originalFetch = window.fetch.bind(window);
    (window as unknown as { __guestFetches: string[] }).__guestFetches = [];
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      (window as unknown as { __guestFetches: string[] }).__guestFetches.push(String(input));
      return originalFetch(input, init);
    }) as typeof fetch;
  }, { lang: language, theme });
  await page.goto('/#dashboard');
  await page.evaluate(theme => {
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.classList.add(theme);
  }, theme);
  const launcher = page.getByRole('button', { name: language === 'he' ? 'שאלו את Flo' : 'Ask Flo' });
  await expect(launcher).toBeVisible({ timeout: 30_000 });
  return launcher;
}

test('as a guest, keyboard opens Flo with the fixed example, its mark, and no network or AI call', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  const launcher = await openGuestFlo(page, 'en', 'light');
  const requests: string[] = [];
  page.on('request', request => requests.push(`${request.method()} ${request.resourceType()} ${request.url()}`));
  await page.evaluate(() => { (window as unknown as { __guestFetches: string[] }).__guestFetches.length = 0; });

  await launcher.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Flo · your AI assistant' });
  await expect(panel).toBeVisible();
  const example = panel.getByTestId('flo-guest-example');
  await expect(example).toBeVisible();
  await expect(panel.getByTestId('flo-guest-example-mark')).toContainText('Example');
  await expect(example).toContainText('Example with the sample books');
  await expect(example).toContainText('Who owes me money?');
  await expect(example).toContainText(EXAMPLE.total);
  await expect(example).toContainText(EXAMPLE.customer);
  await expect(example).toContainText(EXAMPLE.top);
  await expect(example).toContainText('Example only. No AI was used. Nothing was sent to a server.');
  await expect(example).toContainText('Sign in to ask about your own books.');
  await expect(panel.getByRole('button', { name: 'Sign in' })).toBeVisible();

  const draft = panel.getByTestId('flo-guest-draft');
  await expect(draft).toBeVisible();
  await expect(draft).toContainText('Draft invoice for Beacon Market Group 12');
  await expect(draft).toContainText('Example only — cannot be recorded');
  await expect(draft).toContainText('$419.12');
  await expect(draft).toContainText('$265.00');
  await expect(draft).toContainText('$684.12');
  await expect(panel.getByRole('button', { name: 'Accept' })).toBeDisabled();
  await expect(draft).toContainText('This draft is an example. It cannot be recorded in the sample books.');
  await expect(panel).not.toContainText(/\b(credits?|costs?|model|Gemini|GPT)\b/i);

  await page.waitForTimeout(300);
  const fetches = await page.evaluate(() => (window as unknown as { __guestFetches: string[] }).__guestFetches);
  expect(fetches, 'opening the guest example makes no fetch call').toEqual([]);
  expect(requests, 'opening the guest example makes no network request').toEqual([]);

  // Keyboard reaches the working Sign in button; the example draft cannot be recorded.
  const signIn = panel.getByRole('button', { name: 'Sign in' });
  await signIn.focus();
  await expect(signIn).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel).toBeHidden();
});

for (const width of [390, 1280] as const) {
  for (const theme of ['light', 'dark'] as const) {
    for (const language of ['en', 'he'] as const) {
      test(`guest Flo example, ${language}, ${theme}, ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        const launcher = await openGuestFlo(page, language, theme);
        const panel = page.getByRole('dialog', { name: language === 'he' ? 'Flo · עוזר ה-AI שלכם' : 'Flo · your AI assistant' });
        await launcher.focus();
        await page.keyboard.press('Enter');
        await expect(panel).toBeVisible();
        const example = panel.getByTestId('flo-guest-example');
        await expect(example).toBeVisible();
        await expect(panel.getByTestId('flo-guest-example-mark')).toBeVisible();
        await expect(example).toContainText(language === 'he' ? 'דוגמה עם ספרי הדוגמה' : 'Example with the sample books');
        await expect(example).toContainText(EXAMPLE.total);
        await expect(example).toContainText(EXAMPLE.customer);
        await expect(example).toContainText(EXAMPLE.top);
        await expect(panel.getByRole('button', { name: language === 'he' ? 'התחברות' : 'Sign in' })).toBeVisible();
        const region = panel.locator('div[role="region"][tabindex="0"]');
        expect(await region.evaluate(element => element.scrollHeight <= element.clientHeight + 1), 'the example fits the panel without scrolling').toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: `docs/verification/images/flo-guest-example/flo-guest-example-${width}-${theme}-${language}.png` });
      });
    }
  }
}
