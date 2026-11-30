import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';

const windowCurrency = () => (window as Window & { __ledgerBaseCurrency?: string }).__ledgerBaseCurrency;

test('component books align auth, ledger and display currencies, without pinning the run to USD', () => {
  const auth = useAuthStore.getState(), ledger = useLedgerStore.getState();
  try {
    for (const currency of ['KWD', 'USD', 'JPY']) {
      const workspace = setComponentWorkspace('owner', currency);
      assert.equal(workspace.currency, currency);
      assert.equal(useAuthStore.getState().getCurrentWorkspace()?.currency, currency);
      assert.equal(useLedgerStore.getState().baseCurrency, currency);
      assert.equal(windowCurrency(), currency);
    }
    setComponentWorkspace();
    assert.equal(useAuthStore.getState().getCurrentWorkspace()?.currency, TEST_CURRENCY);
    assert.equal(useLedgerStore.getState().baseCurrency, TEST_CURRENCY);
    assert.equal(windowCurrency(), TEST_CURRENCY);
  } finally {
    useAuthStore.setState(auth);
    useLedgerStore.setState(ledger);
  }
});
