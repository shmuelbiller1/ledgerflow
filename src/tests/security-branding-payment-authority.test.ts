/** RC-6c: changing the payment instructions printed on invoices is an owner decision, not an accountant's. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { brandingSaveCommand, brandingProfilesSaveCommand } from '../server/commands/workspaceHousekeeping';
import { commandHarness } from './helpers/commandTestUtils';
import type { AnyCommandDefinition } from '../server/commands/types';

const OWNER = 'owner-1';
const ACCOUNTANT = 'acct-1';
const WS = 'ws-branding-payment-test';

function harness() {
  return commandHarness({
    commands: [brandingSaveCommand, brandingProfilesSaveCommand] as AnyCommandDefinition[],
    workspaceId: WS,
    seed(db) {
      db.seed(`workspaces/${WS}`, {
        uid: OWNER, name: 'Branding Co', currency: 'USD', members: [OWNER, ACCOUNTANT],
        roles: { [OWNER]: 'owner', [ACCOUNTANT]: 'accountant' },
        branding: { howToPay: { text: 'Pay by bank transfer' } },
        brandingProfiles: { labels: { 'property:invoice': { howToPay: { text: 'Pay by bank transfer' } } } },
      });
    },
  });
}

test('an accountant cannot change invoice payment details, while ordinary branding saves still work', async () => {
  const h = await harness();
  try {
    const refused = await h.run(ACCOUNTANT, 'workspace.branding', { branding: { howToPay: { text: 'Pay to another account' } } });
    assert.equal(refused.status, 403);
    assert.equal(((await refused.json()) as { code?: string }).code, 'ROLE_REQUIRED');
    assert.equal((h.db.read(`workspaces/${WS}`)!.branding as { howToPay?: { text?: string } }).howToPay?.text, 'Pay by bank transfer');

    const ordinary = await h.run(ACCOUNTANT, 'workspace.branding', { branding: { color: '#1f6feb' } });
    assert.equal(ordinary.status, 200, await ordinary.text());

    const ownerChange = await h.run(OWNER, 'workspace.branding', { branding: { howToPay: { text: 'Pay to the new account' } } });
    assert.equal(ownerChange.status, 200, await ownerChange.text());
    assert.equal((h.db.read(`workspaces/${WS}`)!.branding as { howToPay?: { text?: string } }).howToPay?.text, 'Pay to the new account');
  } finally {
    await h.close();
  }
});

test('an accountant can save unchanged payment instructions with a footer change', async () => {
  const h = await harness();
  try {
    const saved = await h.run(ACCOUNTANT, 'workspace.branding', {
      branding: { footer: 'New footer', howToPay: { text: 'Pay by bank transfer' } },
    });
    assert.equal(saved.status, 200, await saved.text());
    const stored = h.db.read(`workspaces/${WS}`)!.branding as { footer?: string; howToPay?: { text?: string } };
    assert.equal(stored.footer, 'New footer');
    assert.equal(stored.howToPay?.text, 'Pay by bank transfer');

    const profile = await h.run(ACCOUNTANT, 'workspace.brandingprofiles', {
      label: 'property:invoice',
      branding: { howToPay: { text: 'Pay by bank transfer' }, footer: 'Label footer' },
      expected: { howToPay: { text: 'Pay by bank transfer' } },
    });
    assert.equal(profile.status, 200, await profile.text());
    const storedProfile = (h.db.read(`workspaces/${WS}`)!.brandingProfiles as { labels?: Record<string, { footer?: string; howToPay?: { text?: string } }> }).labels?.['property:invoice'];
    assert.equal(storedProfile?.footer, 'Label footer');
    assert.equal(storedProfile?.howToPay?.text, 'Pay by bank transfer');

    const changed = await h.run(ACCOUNTANT, 'workspace.brandingprofiles', {
      label: 'property:invoice',
      branding: { howToPay: { text: 'Pay to another account' }, footer: 'Label footer' },
      expected: { footer: 'Label footer', howToPay: { text: 'Pay by bank transfer' } },
    });
    assert.equal(changed.status, 403);
    assert.equal(((await changed.json()) as { code?: string }).code, 'ROLE_REQUIRED');
    const after = (h.db.read(`workspaces/${WS}`)!.brandingProfiles as { labels?: Record<string, { howToPay?: { text?: string } }> }).labels?.['property:invoice'];
    assert.equal(after?.howToPay?.text, 'Pay by bank transfer');
  } finally {
    await h.close();
  }
});

test('an accountant cannot change a label’s payment details', async () => {
  const h = await harness();
  try {
    const refused = await h.run(ACCOUNTANT, 'workspace.brandingprofiles', {
      label: 'property:invoice', branding: { howToPay: { text: 'Pay to another account' } },
    });
    assert.equal(refused.status, 403);
    assert.equal(((await refused.json()) as { code?: string }).code, 'ROLE_REQUIRED');
    const stored = h.db.read(`workspaces/${WS}`)!.brandingProfiles as { labels?: Record<string, { howToPay?: { text?: string } }> };
    assert.equal(stored.labels?.['property:invoice']?.howToPay?.text, 'Pay by bank transfer');

    const ownerChange = await h.run(OWNER, 'workspace.brandingprofiles', {
      label: 'property:invoice', branding: { howToPay: { text: 'Pay to the new account' } },
    });
    assert.equal(ownerChange.status, 200, await ownerChange.text());
  } finally {
    await h.close();
  }
});
