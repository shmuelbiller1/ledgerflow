/**
 * CE-01: a person says what an account is, and that beats every guess from its category and name. Also: an income account
 * could not be added from the chart (the form says "income", the command knew only "revenue").
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { inlineEditName } from './helpers/inlineEditName';
import { makeChartAccount } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import { ACCOUNT_KINDS, chosenKind, chosenRole, kindsForType } from '../areas/accounting/domain/accountKind';
import { isCustomersAccount, isSuppliersAccount, isUndepositedFundsAccount, resolveAccountRole } from '../lib/accountUtils';
import { isCashAccount } from '../lib/txFilters';
import { isCostOfGoods } from '../lib/costOfGoods';
import { isFixedAssetAccount } from '../lib/assetFromBill';
import { cashFlowSection } from '../server/reports/computeReports';
import { quickBooksAccountType } from '../lib/iifExport';
import ChartOfAccountsView from '../components/ledger/ChartOfAccountsView';
import { executeCommand } from '../server/utils/commandExecutor';
import { chartAccountCreateCommand, chartAccountCreateInput, chartAccountUpdateCommand, chartAccountUpdateInput } from '../server/commands/chartAccounts';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import type { ChartAccount } from '../types';

const account = (over: Partial<ChartAccount>) => makeChartAccount({ id: 'a', code: '', category: '', ...over });

describe('The chosen kind decides', () => {
  test('against the words in the name, both ways', () => {
    const advance = { name: 'Cash advance to staff', type: 'asset' } as const;
    assert.equal(resolveAccountRole(account(advance)), 'cash', 'a guess from its name');
    assert.equal(resolveAccountRole(account({ ...advance, subtype: 'loan_given' })), 'asset');
    assert.equal(isCashAccount(account({ ...advance, subtype: 'loan_given' })), false);
    const reserve = { name: 'Reserve', type: 'asset' } as const;
    assert.equal(resolveAccountRole(account(reserve)), 'asset');
    assert.equal(resolveAccountRole(account({ ...reserve, subtype: 'savings' })), 'cash');
    assert.equal(isCashAccount(account({ ...reserve, subtype: 'savings' })), true);
    assert.equal(isCashAccount(account({ name: 'First Bank card', type: 'liability', subtype: 'credit_card' })), false, 'a card is a debt, not money');
  });

  test('customers and suppliers', () => {
    const insurance = { name: 'Insurance claim receivable', type: 'asset' } as const;
    assert.equal(isCustomersAccount(account(insurance)), true);
    assert.equal(isCustomersAccount(account({ ...insurance, subtype: 'other_asset' })), false);
    assert.equal(isCustomersAccount(account({ name: 'Clients', type: 'asset', subtype: 'receivable' })), true);
    assert.equal(isSuppliersAccount(account({ name: 'Trade creditors', type: 'liability', subtype: 'payable' })), true);
    assert.equal(isSuppliersAccount(account({ name: 'Rent payable', type: 'liability', subtype: 'other_liability' })), false);
  });

  test('stock, deposits on their way, cost of sales, equipment and the QuickBooks file', () => {
    assert.equal(resolveAccountRole(account({ name: 'Goods', type: 'asset', subtype: 'inventory' })), 'inventory');
    assert.equal(isUndepositedFundsAccount(account({ name: 'Drawer', type: 'asset', subtype: 'undeposited_funds' })), true);
    assert.equal(isCostOfGoods(account({ name: 'Materials', type: 'expense', subtype: 'cost_of_goods' })), true);
    assert.equal(isFixedAssetAccount(account({ name: 'Stock room shelves', type: 'asset', subtype: 'fixed_asset' })), true);
    assert.equal(isFixedAssetAccount(account({ name: 'Licences', type: 'asset', subtype: 'prepaid' })), false);
    assert.deepEqual([['Van loan', 'liability', 'loan'], ['Visa', 'liability', 'credit_card'], ['Van', 'asset', 'fixed_asset'], ['Till', 'asset', 'cash']]
      .map(([name, type, subtype]) => quickBooksAccountType(account({ name, type: type as ChartAccount['type'], subtype }))), ['LTLIAB', 'CCARD', 'FIXASSET', 'BANK']);
  });

  test('the cash flow report puts it where it belongs', () => {
    const section = (name: string, type: ChartAccount['type'], subtype?: string) => cashFlowSection(account({ name, type, subtype }));
    assert.equal(section('Harbour Trust', 'liability'), 'operating', 'nothing in its name says loan');
    assert.equal(section('Harbour Trust', 'liability', 'loan'), 'financing');
    assert.equal(section('Loan officer card', 'liability', 'credit_card'), 'operating');
    assert.equal(section('Vans', 'asset', 'fixed_asset'), 'investing');
    assert.equal(section('Equipment rental paid ahead', 'asset', 'prepaid'), 'operating');
    assert.equal(section('Mortgage', 'liability', 'other_liability'), section('Mortgage', 'liability'), '"other" leaves the guess');
  });

  test('a word of another type, or one never offered, decides nothing', () => {
    assert.equal(chosenKind({ type: 'liability', subtype: 'bank' }), undefined);
    assert.equal(chosenKind({ type: 'asset', subtype: 'toString' }), undefined);
    assert.equal(chosenRole({ type: 'equity', subtype: 'bank' }), undefined);
    assert.equal(chosenKind({ type: 'liability', subtype: 'Credit Card' }), 'credit_card', 'as imports wrote it');
    assert.deepEqual(kindsForType('income'), []);
    assert.equal(new Set(ACCOUNT_KINDS).size, ACCOUNT_KINDS.length);
  });
});

describe('Saving it', () => {
  const create = (input: unknown, db: MemoryDb) => executeCommand(fakeRequest(owner, { workspaceId, input }), captureResponse().response,
    { definition: chartAccountCreateCommand, workspaceId, input }, runnerDependencies(db));
  const update = (input: unknown, db: MemoryDb) => executeCommand(fakeRequest(owner, { workspaceId, input }), captureResponse().response,
    { definition: chartAccountUpdateCommand, workspaceId, input }, runnerDependencies(db));

  test('an income account can be added from the chart; a kind is kept and must fit the type', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    assert.equal((await create(chartAccountCreateInput.parse({ code: '4100', name: 'Fees', type: 'income' }), db)).ok, true);
    const card = await create(chartAccountCreateInput.parse({ code: '2100', name: 'Blue card', type: 'liability', subtype: 'credit_card' }), db);
    const { id } = (card as unknown as { data: { id: string } }).data;
    assert.equal(db.read(`chartAccounts/${id}`)!.subtype, 'credit_card');
    const wrong = await create(chartAccountCreateInput.parse({ code: '4200', name: 'Tips', type: 'income', subtype: 'bank' }), db);
    assert.deepEqual([wrong.ok, (wrong as unknown as { code: string }).code], [false, 'CONFLICT']);
    assert.equal((await update(chartAccountUpdateInput.parse({ id, subtype: 'inventory' }), db)).ok, false);
    assert.equal(db.read(`chartAccounts/${id}`)!.subtype, 'credit_card');
    assert.equal((await update(chartAccountUpdateInput.parse({ id, subtype: null }), db)).ok, true);
    assert.equal(db.read(`chartAccounts/${id}`)!.subtype, null);
  });

  test('a system account keeps what it is for', async () => {
    const db = new MemoryDb();
    seedWorkspace(db);
    db.seed('chartAccounts/ar', { id: 'ar', workspaceId, name: 'Accounts Receivable', type: 'asset', isSystem: true });
    const refused = await update(chartAccountUpdateInput.parse({ id: 'ar', subtype: 'bank' }), db);
    assert.match((refused as unknown as { message: string }).message, /system account/);
    assert.equal(db.read('chartAccounts/ar')!.subtype, undefined);
  });
});

describe('On the chart of accounts', () => {
  beforeEach(() => setComponentWorkspace('owner'));
  afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

  test('it is chosen in place; accounts that have no kinds and system accounts offer none', async () => {
    const calls = stubFetchWithBodies(200, null);
    render(<ChartOfAccountsView searchTerm="" formatCurrency={c => String(c)} onDrillDown={() => {}} onDeleteAccount={() => {}} accounts={[
      makeChartAccount({ id: 'res', code: '1050', name: 'Reserve', type: 'asset', category: 'Other' }),
      makeChartAccount({ id: 'ar', code: '1100', name: 'Accounts Receivable', type: 'asset', isSystem: true }),
      makeChartAccount({ id: 'fee', code: '4000', name: 'Fees', type: 'income' }),
    ]} />);
    assert.equal(screen.queryByRole('button', { name: inlineEditName('Edit What Accounts Receivable is') }), null);
    assert.equal(screen.queryByRole('button', { name: inlineEditName('Edit What Fees is') }), null);
    assert.equal(screen.getAllByText('Not chosen').length, 1, 'only where somebody can choose');
    fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit What Reserve is') }));
    const list = screen.getByLabelText<HTMLSelectElement>('What Reserve is');
    assert.deepEqual([...list.options].map(o => o.text).slice(0, 3), ['Not chosen: read from its name', 'Bank account', 'Savings account']);
    await act(async () => { fireEvent.change(list, { target: { value: 'savings' } }); fireEvent.keyDown(list, { key: 'Enter' }); });
    await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/chartaccount.update'))));
    const { input } = calls.find(c => c.url.includes('/commands/chartaccount.update'))!.body as { input: Record<string, unknown> };
    assert.deepEqual([input.id, input.subtype], ['res', 'savings']);
  });
});
