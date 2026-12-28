import type { Page, Route } from '@playwright/test';

/** Mount the payroll import dialog on its bare fixture page and return the dialog locator. */
export async function mountPayrollDialog(page: Page, onPost: (route: Route) => Promise<void>) {
  await page.route('**/api/v1/workspaces/*/pay-runs/imports', async route => {
    if (onPost) await onPost(route);
    else await route.fulfill({ status: 200, json: { status: 'success', entries: [{ transactionId: 'payroll-import-p4-2', payDate: '2026-05-15' }] } });
  });
  await page.route('**/rest/v1/**', route => route.fulfill({ status: 200, json: [] }));
  await page.route('**/payroll-import-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payroll import</title><link rel="stylesheet" href="/src/index.css"></head><body><div id="root"></div></body></html>' }));
  await page.addInitScript(() => { localStorage.setItem('isGuest', 'true'); localStorage.setItem('has_seen_onboarding', 'true'); localStorage.setItem('ledgerflow-cookie-consent', 'accepted'); });
  await page.goto('/');
  await page.waitForFunction(() => Boolean(document.querySelector('#root')?.childElementCount));
  await page.goto('/payroll-import-fixture');
  await page.evaluate(async () => {
    const refresh = await import('/@react-refresh'); refresh.default.injectIntoGlobalHook(window);
    Object.assign(window, { $RefreshReg$: () => {}, $RefreshSig$: () => (type: unknown) => type, __vite_plugin_react_preamble_installed__: true });
    await import('/src/index.css');
    const paths = ['/node_modules/.vite/deps/react.js', '/node_modules/.vite/deps/react-dom_client.js', '/src/components/hr/PayrollImportDialog.tsx'];
    const [r, d, m] = await Promise.all(paths.map(path => import(path)));
    const account = (id: string, code: string, name: string, type: string, category?: string) => ({ id, code, name, type, ...(category ? { category } : {}) });
    const accounts = [
      account('bank', '1000', 'Checking', 'asset', 'Bank'), account('clear', '2100', 'Payroll clearing', 'liability'),
      account('wh', '2110', 'Withholdings payable', 'liability'), account('ded', '2120', 'Deductions payable', 'liability'),
      account('ertaxdue', '2130', 'Payroll taxes payable', 'liability'), account('erbendue', '2140', 'Benefits payable', 'liability'),
      account('wages', '6000', 'Wages', 'expense'), account('ertax', '6010', 'Payroll taxes', 'expense'), account('erben', '6020', 'Employee benefits', 'expense'),
    ];
    const host = document.createElement('div'); document.body.append(host);
    d.default.createRoot(host).render(r.default.createElement(m.default, { workspaceId: 'ws-five', accounts, dimensions: [{ id: 'property', name: 'Facility' }], currency: 'USD', onClose: () => { host.dataset.closed = 'yes'; } }));
  });
  return page.getByRole('dialog', { name: 'Import payroll from a provider' });
}
