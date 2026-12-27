/**
 * CA-18: named rates of tax withheld at source. Kept once in Settings → Tax profiles, chosen on a vendor, filled in on a
 * payment once what the vendor was paid in the calendar year reaches the yearly amount; the vendor's certificate comes first.
 */
import './helpers/dom';
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PartyModal, { type PartyFields } from '../components/common/PartyModal';
import WithholdingField, { type Withholding } from '../components/purchases/WithholdingField';
import WithholdingRatesPanel from '../areas/purchases/ui/WithholdingRatesPanel';
import { paidInYearCents, withholdingRatesOf, withholdingRatesProblem, type WithholdingRate } from '../areas/purchases/domain/withholdingRates';
import { copyForNewBooks } from '../lib/newBooksCopy';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney, inputMoney } from './helpers/currencyExpectations';
import { makePayment } from './fixtures';

const services: WithholdingRate = { id: 'wr_aaaaaa', name: 'Services', ratePercent: 20, yearlyFromCents: 500_000 };
const rent: WithholdingRate = { id: 'wr_bbbbbb', name: 'Rent', ratePercent: 7.5 };
const paid = (date: string, amountCents: number, extra: Record<string, unknown> = {}) =>
  makePayment({ id: `${date}-${amountCents}`, date, amountCents, direction: 'made', contactId: 'v1', status: 'posted', currency: undefined, ...extra } as never);

describe('the list and the yearly total', () => {
  test('what a rate needs', () => {
    assert.equal(withholdingRatesProblem([services, rent, { ...rent, id: undefined, name: 'None', ratePercent: 0 }]), null);
    for (const [bad, why] of [
      [{}, /not readable/], [[{ ...services, name: ' ' }], /needs a name/], [[services, { ...rent, name: ' services ' }], /twice/],
      [[{ ...services, ratePercent: 101 }], /0 to 100/], [[{ ...services, ratePercent: 1.234 }], /two decimals/], [[{ ...services, ratePercent: Number.NaN }], /percentage/],
      [[{ ...services, yearlyFromCents: 0 }], /above zero/], [[{ ...services, yearlyFromCents: Number.NaN }], /above zero/],
      [[{ ...services, id: 'other' }], /not one of these books/], [[services, { ...rent, id: services.id }], /not one of these books/],
    ] as Array<[unknown, RegExp]>) assert.match(String(withholdingRatesProblem(bad)), why);
    assert.deepEqual(withholdingRatesOf({ withholdingRates: 'broken' }), []);
  });

  test('only what this vendor was really paid this calendar year, up to the day, counts; another currency at its own rate', () => {
    const rows = [
      paid('2026-01-01', 1_000), paid('2026-06-10', 2_000), paid('2025-12-31', 50_000), paid('2026-06-11', 70_000),
      paid('2026-03-01', 4_000, { status: 'void' }), paid('2026-03-02', 8_000, { contactId: 'v2' }), paid('2026-03-03', 16_000, { direction: 'received' }),
      paid('2026-04-01', 100, { currency: 'EUR', exchangeRate: 1.5 }),
    ];
    assert.equal(paidInYearCents(rows, 'v1', '2026-06-10', 'USD'), 3_150);
  });

  test('books moved to another currency take the yearly amount along, converted', () => {
    const copy = copyForNewBooks([], { taxProfiles: { withholdingRates: [services, rent] } }, { fromWorkspace: 'a', toWorkspace: 'b', uid: 'u', now: '2026-01-01', from: 'USD', to: 'EUR', rate: 0.5, newId: () => 'x' });
    assert.deepEqual((copy.settings.taxProfiles as { withholdingRates: unknown }).withholdingRates, [{ ...services, yearlyFromCents: 250_000 }, rent]);
  });
});

describe('on screen', () => {
  const books = (rates: WithholdingRate[] = [services, rent]) => {
    const workspace = { ...setComponentWorkspace(), taxProfiles: { books: { name: 'Main' }, withholdingRates: rates } };
    useAuthStore.setState({ workspaces: [workspace] });
    return workspace;
  };
  beforeEach(() => {
    books();
    useLedgerStore.setState({ payments: [paid('2026-02-01', 300_000)], truncatedCollections: {} });
    markComponentCollectionsLoaded('payments');
  });
  afterEach(async () => {
    cleanup();
    useDataNeedsStore.setState({ loaded: {} });
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  const bills = [{ id: 'bill', amountCents: 400_000, taxAmountCents: 0 }];
  const vendor = (withholdingRate: string, metadata = {}) => ({ id: 'v1', metadata: { withholdingRate, ...metadata } });
  const input = () => screen.getByLabelText('Tax withheld at source, %') as HTMLInputElement;
  const currency = () => useAuthStore.getState().getCurrentWorkspace()!.currency!;
  function field(who: ReturnType<typeof vendor>, cents: number, date = '2026-05-01') {
    const sent: Array<Withholding | null> = [];
    const node = (amount: number, on = date) => <WithholdingField vendor={who} date={on} currency={currency()} bills={bills} allocations={{ bill: amount }} onChange={w => { sent.push(w); }} />;
    const { rerender } = render(node(cents));
    return { sent, again: (amount: number, on?: string) => rerender(node(amount, on)) };
  }
  const text = () => document.body.textContent || '';

  test('the rate is filled in once the year, this payment included, reaches the amount', () => {
    const f = field(vendor(services.id), 199_999);
    assert.equal(input().value, '');
    assert.equal(f.sent.at(-1), null);
    assert.ok(text().includes(`starts at ${expectedMoney(500_000)} a year`), text());
    f.again(200_000);
    assert.equal(input().value, '20');
    assert.deepEqual(f.sent.at(-1), { withheldCents: 40_000, ratePercent: 20 });
    assert.ok(text().includes(`${expectedMoney(500_000)} with this payment`), text());
    f.again(200_000, '2027-01-02');
    assert.equal(input().value, '', 'a new year starts from nothing');
    f.again(200_000);
    fireEvent.change(input(), { target: { value: '5' } });
    f.again(100);
    assert.equal(input().value, '5', 'a typed rate is the person’s');
  });

  test('no yearly amount: from the first payment. A good certificate comes first, an expired one gives way', () => {
    field(vendor(rent.id), 1_000);
    assert.equal(input().value, '7.5');
    cleanup();
    const own = { withholding: { ratePercent: 3, number: 'C-1', expires: '2026-12-31' } };
    field(vendor(rent.id, own), 1_000);
    assert.equal(input().value, '3');
    assert.doesNotMatch(text(), /Rent/);
    cleanup();
    field(vendor(rent.id, own), 1_000, '2027-01-01');
    assert.equal(input().value, '7.5');
    assert.match(text(), /ran out/);
  });

  test('nothing is filled in before the payments have arrived, nor for a rate that is gone', () => {
    useDataNeedsStore.setState({ loaded: {} });
    field(vendor(services.id), 400_000);
    assert.equal(input().value, '');
    assert.match(text(), /adding up/);
    act(() => markComponentCollectionsLoaded('payments'));
    assert.equal(input().value, '20');
    cleanup();
    field(vendor('wr_cccccc'), 400_000);
    assert.equal(input().value, '');
  });

  test('a vendor names a rate, keeps it, and can let it go', () => {
    const saved: PartyFields[] = [];
    const edit = (metadata: Record<string, unknown>) => render(<PartyModal side="vendor" isOpen initial={{ id: 'v1', name: 'Harbor Print', category: 'Standard', metadata }} onClose={() => {}} onSave={p => { saved.push(p); }} />);
    const list = () => screen.getByLabelText(/Withholding rate from your list/) as HTMLSelectElement;
    const submit = () => fireEvent.submit(list().closest('form')!);
    edit({});
    fireEvent.change(list(), { target: { value: services.id } });
    submit();
    assert.equal(saved.at(-1)?.metadata?.withholdingRate, services.id);
    cleanup();
    edit({ withholdingRate: 'wr_gone00' });
    assert.equal(list().selectedOptions[0].textContent, 'A rate that was removed');
    fireEvent.change(list(), { target: { value: '' } });
    submit();
    assert.equal(saved.at(-1)?.metadata?.withholdingRate, null);
  });

  test('settings: a rate is added with its amount, one is removed, and people who may not change them only read', async () => {
    const answer = { status: 'success', profiles: { books: { name: 'Main' }, withholdingRates: [services, rent, { id: 'wr_dddddd', name: 'Design', ratePercent: 12.5, yearlyFromCents: 120_000 }] } };
    const calls = stubFetchWithBodies(200, answer);
    const sentBody = () => calls.at(-1)?.body as { withholdingRates: WithholdingRate[] };
    const { rerender } = render(<WithholdingRatesPanel canEdit />);
    assert.ok(text().includes(`from ${expectedMoney(500_000)} a year`), text());
    const add = screen.getByRole('button', { name: 'Add rate' }) as HTMLButtonElement;
    assert.equal(add.disabled, true);
    fireEvent.change(screen.getByLabelText('Name of the rate'), { target: { value: 'services' } });
    fireEvent.change(screen.getByLabelText('Rate, %'), { target: { value: '12,5' } });
    assert.match(screen.getByRole('status').textContent || '', /twice/);
    assert.equal(add.disabled, true);
    fireEvent.change(screen.getByLabelText('Name of the rate'), { target: { value: 'Design' } });
    fireEvent.change(screen.getByLabelText(/^Yearly amount it starts at/), { target: { value: inputMoney(120_000) } });
    fireEvent.click(add);
    await screen.findByText('Design');
    const sent = sentBody();
    assert.deepEqual(sent, { withholdingRates: [services, rent, { name: 'Design', ratePercent: 12.5, yearlyFromCents: 120_000 }], opened: [services, rent] });
    assert.equal(useAuthStore.getState().getCurrentWorkspace()?.taxProfiles?.books?.name, 'Main');
    await waitFor(() => assert.equal((screen.getByLabelText('Name of the rate') as HTMLInputElement).value, ''));

    fireEvent.click(screen.getByRole('button', { name: 'Remove Rent' }));
    await waitFor(() => assert.deepEqual(sentBody().withholdingRates.map(r => r.name), ['Services', 'Design']));
    await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Remove Design' }) as HTMLButtonElement).disabled, false));
    rerender(<WithholdingRatesPanel canEdit={false} />);
    assert.equal(screen.queryAllByRole('button').length, 0);
  });
});
