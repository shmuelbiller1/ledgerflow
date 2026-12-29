import { test, expect } from '@playwright/test';
import { mountJourney, captured } from './support/journeyFixture';
for (const width of [390, 1280]) test(`EU-F1 one categorized menu with all tools ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await mountJourney(page, { workspaceId: 'business-menu', ledger: {}, mounts: [{ module: '/src/components/layout/Sidebar.tsx', props: { activeTab: 'dashboard', setActiveTab: '__capture:tab', onLogout: '__fn:noop', projects: [], onNewProject: '__fn:noop', workspaces: [], currentWorkspaceId: 'business-menu', onSelectWorkspace: '__fn:noop', onNewWorkspace: '__fn:noop', onAction: '__fn:noop' } }] });
  await page.evaluate(async () => { const { useUIStore } = await import('/src/stores/useUIStore.ts'); useUIStore.setState({ isSidebarOpen: true, developerMode: true }); });
  const nav = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  await expect(nav.getByLabel('Find a tool')).toBeVisible();
  await expect(nav.getByRole('region', { name: 'Bookmarks', exact: true })).toBeVisible();
  await expect(nav.getByRole('navigation', { name: 'Daily tools', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('navigation', { name: 'Recommended tools', exact: true })).toHaveCount(0);
  await expect(nav.getByLabel('Pro mode', { exact: true })).toHaveCount(0);
  await expect(nav.getByText('Show all tools', { exact: true })).toHaveCount(0);

  const find = nav.getByLabel('Find a tool');
  await find.fill('journal');
  await expect(nav.getByRole('navigation', { name: 'All tools', exact: true }).getByRole('button', { name: 'Ledger & Journal', exact: true })).toBeVisible();
  await find.fill('');

  const all = nav.getByRole('navigation', { name: 'All tools', exact: true });
  // Every topic is a white card only when open; open each one to walk every permitted tool.
  for (const summary of await all.locator('summary').all()) {
    if (!(await summary.evaluate(el => (el.parentElement as HTMLDetailsElement).open))) await summary.click();
  }
  const eligible = await page.evaluate(async () => {
    const { APP_TABS } = await import('/src/config/registry.tsx');
    return APP_TABS.filter(t => !t.requiresOwner && !t.developerOnly).map(t => ({ id: t.id, name: t.label.en }));
  });
  for (const tool of eligible) {
    const button = all.locator(`[data-reorder-item="${tool.id}"]`);
    await expect(button).toBeVisible();
    await expect(button.locator('svg')).toHaveCount(1);
    await button.click();
    expect((await captured(page, 'tab')).at(-1)).toEqual([tool.id]);
  }
  // Pro mode is no longer a menu switch; with the module off, Inventory still leaves the menu.
  await page.evaluate(async () => {
    const { useAuthStore } = await import('/src/stores/useAuthStore.ts');
    useAuthStore.setState({ workspaces: useAuthStore.getState().workspaces.map(w => ({ ...w, modules: { ...(w.modules || {}), inventory: false } })) });
  });
  await expect(all.locator('[data-reorder-item="inventory"]')).toHaveCount(0);
});
