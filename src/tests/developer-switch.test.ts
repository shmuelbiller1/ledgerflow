/**
 * FOR_YOU 11 / L-91: screens on made-up data only show with the developer switch on, and the
 * fake "success" API endpoints are gone.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { serverSource } from './helpers/serverSource';
import { isTabVisible } from '../config/tabVisibility';
import { readScreenSource } from './helpers/screenSource';

describe('Developer switch', () => {
  test('the Admin Panel shows to the platform admin without the developer switch, and to no one else (owner, 6 Dec)', () => {
    const registry = readFileSync('src/config/registry.tsx', 'utf8');
    assert.match(registry, /id: 'system-command-center'[^\n]*requiresOwner: true/);
    assert.doesNotMatch(registry, /id: 'system-command-center'[^\n]*developerOnly/);
    const admin = { requiresOwner: true };
    assert.equal(isTabVisible(admin, { isOwner: true, isProMode: false, developerMode: false }), true);
    assert.equal(isTabVisible(admin, { isOwner: false, isProMode: true, developerMode: true }), false);
    // other developer-only screens still wait for the switch
    assert.equal(isTabVisible({ developerOnly: true }, { isOwner: true, isProMode: true, developerMode: false }), false);
    for (const file of ['src/components/layout/Header.tsx', 'src/components/layout/Sidebar.tsx']) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), /isAdmin && (uiStore\.)?developerMode/, `${file}: the admin button no longer waits for the switch`);
    }
  });

  test('the page search offers the Admin Panel to the platform admin only', async () => {
    const { pageIndex } = await import('../config/pageIndex');
    const has = (isAdmin: boolean) => pageIndex('en', { isAdmin }).some(p => p.page.tab === 'system-command-center');
    assert.equal(has(false), false);
    assert.equal(has(true), true);
  });

  test('Support is one press away in the top bar; for the platform admin it is the inbox of all users', () => {
    const header = readScreenSource('src/components/layout/Header.tsx');
    assert.match(header, /setActiveTab\('support'/);
    assert.match(header, /'Support inbox'/);
    // on phones the header is already full: the button shows from the sm width up
    assert.match(header, /setActiveTab\('support'[^\n]*\n[^\n]*\n\s*className="hidden sm:inline-flex/);
  });

  test('no fake success endpoints on the server', () => {
    const server = serverSource();
    for (const path of ['ecommerce', 'marketing', 'helpdesk', 'hr', 'manufacturing', 'universal-ops']) {
      const route = ['', 'api', 'v1', path].join('/');
      assert.ok(!server.includes(`"${route}"`), `${route} is still there`);
    }
  });
});
