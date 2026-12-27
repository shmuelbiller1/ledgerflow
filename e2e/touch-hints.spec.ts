import { test, expect } from '@playwright/test';

/** EASE P-12: in a real phone page, a held button says what it does and does nothing else, and a tapped sign shows its hint. */
test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

test('hints open by touch', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ status: 200, json: {} }));
  await page.addInitScript(() => {
    localStorage.setItem('isGuest', 'true');
    localStorage.setItem('has_seen_onboarding', 'true');
    localStorage.setItem('ledgerflow-cookie-consent', 'accepted');
  });
  await page.goto('/#journal');
  await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:300px 0 auto 0;z-index:900;background:white;padding:20px';
    box.innerHTML = '<button id="t-button" title="Undo with a mirror entry" style="padding:20px">Undo</button><span id="t-sign" title="Counted in the closed month" style="padding:20px">!</span><div style="cursor:pointer"><span id="t-row" title="Open it" style="padding:20px">INV-1</span></div>';
    box.querySelector('#t-button')?.addEventListener('click', () => { box.dataset.clicks = String(Number(box.dataset.clicks || 0) + 1); });
    box.id = 't-box';
    document.body.appendChild(box);
  });
  const bubble = page.locator('.touch-hint');
  await expect(async () => {
    await page.locator('#t-sign').tap();
    await expect(bubble).toHaveText('Counted in the closed month', { timeout: 1_000 });
  }).toPass();
  await page.locator('#t-row').tap();
  await expect(bubble).toHaveCount(0);

  const touch = await page.context().newCDPSession(page);
  const at = await page.locator('#t-button').boundingBox();
  if (!at) throw new Error('no button');
  const touchPoints = [{ x: at.x + 20, y: at.y + 20 }];
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
  await expect(bubble).toHaveText('Undo with a mirror entry');
  const shown = await bubble.boundingBox();
  expect(shown && shown.x >= 0 && shown.x + shown.width <= 390 && shown.y >= 0).toBe(true);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(bubble).toBeVisible();
  await expect(page.locator('#t-box')).not.toHaveAttribute('data-clicks');
  await page.waitForTimeout(400);
  await page.locator('#t-button').tap();
  await expect(page.locator('#t-box')).toHaveAttribute('data-clicks', '1');
});
