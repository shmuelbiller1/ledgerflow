/** The CRM forms in a browser page: what is sent, and what is never sent. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CrmLeadForm from '../areas/crm/ui/CrmLeadForm';
import CrmDealForm from '../areas/crm/ui/CrmDealForm';
import DealPage from '../areas/crm/ui/DealPage';
import RecordNotesReportView from '../components/reporting/RecordNotesReportView';
import CrmToday from '../areas/crm/ui/CrmToday';
import CrmForecastView from '../areas/crm/ui/CrmForecastView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { inlineEditName } from './helpers/inlineEditName';

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; useLedgerStore.setState({ leads: [], deals: [], customers: [], truncatedCollections: {} } as never); });
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('a lead that arrives later fills its form; before that there is nothing to save over it', () => {
  setComponentWorkspace('owner', 'USD');
  render(<CrmLeadForm leadId="l1" onDone={() => {}} onMakeDeal={() => {}} canWrite />);
  assert.equal(screen.queryByRole('button', { name: 'Save' }), null);
  act(() => { useLedgerStore.setState({ leads: [{ id: 'l1', name: 'Dana Levi', email: 'dana@example.test' }] } as never); });
  assert.equal((screen.getByLabelText('Email') as HTMLInputElement).value, 'dana@example.test');
});

test('the same new lead sent again after a lost answer carries the same operation id; a changed one another', async () => {
  setComponentWorkspace('owner', 'USD');
  const ids: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('crm.leadcreate')) ids.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
    return answer({ message: 'The answer got lost' }, 503);
  }) as typeof fetch;
  render(<CrmLeadForm onDone={() => {}} onMakeDeal={() => {}} canWrite />);
  const save = async (count: number) => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); await waitFor(() => assert.equal(ids.length, count)); await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Save' }))); };
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Dana Levi' } });
  await save(1);
  await save(2);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Dana Cohen' } });
  await save(3);
  assert.ok(ids[0]);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[1], ids[2]);
});

test('with more deals than the browser holds, the forecast shows the figures of the server, or says it cannot', async () => {
  setComponentWorkspace('owner', 'JPY');
  useLedgerStore.setState({ truncatedCollections: { deals: true } } as never);
  let good = false;
  globalThis.fetch = (async () => good
    ? answer({ status: 'success', rows: [{ month: '2027-01', stageId: 'new', currency: 'JPY', count: 6000, expectedCents: 7000000, kind: 'expected' }] })
    : answer({ message: 'down' }, 500)) as typeof fetch;
  const view = render(<CrmForecastView deals={[]} stages={[{ id: 'new' }]} workspace={{ id: 'component-workspace' }} />);
  await waitFor(() => assert.match(screen.getByRole('alert').textContent!, /could not be read/));
  assert.equal((screen.getByRole('button', { name: /CSV/ }) as HTMLButtonElement).disabled, true);
  view.unmount();
  good = true;
  render(<CrmForecastView deals={[]} stages={[{ id: 'new' }]} workspace={{ id: 'component-workspace' }} />);
  await waitFor(() => assert.match(document.body.textContent!, /7,000,000/));
});

test('a new deal starts in the currency of its customer; an amount already typed keeps its number; a choice of the person stays', () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ customers: [{ id: 'c1', name: 'Gulf Trading', currency: 'KWD' }, { id: 'c2', name: 'Tokyo Works', currency: 'JPY' }] } as never);
  render(<CrmDealForm onDone={() => {}} canWrite />);
  const box = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
  const choose = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
  assert.equal(box('Currency').value, 'USD');
  choose('Customer', 'c1');
  assert.equal(box('Currency').value, 'KWD');
  assert.match(document.body.textContent!, /Gulf Trading/);
  choose('Expected amount', '1250.5');
  choose('Customer', 'c2');
  assert.equal(box('Currency').value, 'JPY');
  choose('Customer', 'c1');
  assert.equal(box('Expected amount').value, '1250.500');
  choose('Currency', 'EUR');
  choose('Customer', 'c2');
  assert.equal(box('Currency').value, 'EUR');
  assert.equal(box('Expected amount').value, '1250.50');
});

const dealRow = (id: string, more = {}) => ({ id, workspaceId: 'component-workspace', uid: 'test-user', title: `Deal ${id}`, expectedAmountCents: 100, currency: 'USD', expectedCloseDate: '2027-01-31', stage: 'new', ownerUid: 'test-user', labels: {}, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...more });

test('the deal page edits title in place with InlineEdit, sends the copy it opened, and keeps a refused draft', async () => {
  setComponentWorkspace('owner', 'USD');
  const sent: Array<{ name: string; body: { input: { opened?: { title?: string }; data: Record<string, unknown> } } }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/commands/')) return answer({ status: 'success', deal: dealRow('a'), estimates: [], invoices: [] });
    sent.push({ name: url.split('/commands/')[1], body: JSON.parse(String(init?.body)) });
    return answer({ status: 'error', code: 'CONFLICT', message: 'Somebody changed this' }, 409);
  }) as typeof fetch;
  render(<DealPage dealId="a" onBack={() => {}} canWrite />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: inlineEditName('Edit Title') })));
  assert.equal(screen.queryByRole('button', { name: 'Save' }), null, 'no separate deal form');
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Title') }));
  const box = screen.getByLabelText('Title') as HTMLInputElement;
  fireEvent.change(box, { target: { value: 'Renamed' } });
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
  await waitFor(() => assert.match(document.body.textContent!, /Somebody changed this/));
  assert.deepEqual(sent.map(call => call.name), ['crm.dealupdate']);
  assert.deepEqual(sent[0].body.input.data, { title: 'Renamed' });
  assert.equal(sent[0].body.input.opened?.title, 'Deal a');
  assert.equal((screen.getByLabelText('Title') as HTMLInputElement).value, 'Renamed', 'the draft stays for a retry');
});

test('the deal page edits title, amount, close date, stage and owner in place, one field at a time', async () => {
  const workspace = setComponentWorkspace('owner', 'USD');
  useAuthStore.setState({ workspaces: [{ ...workspace, roles: { 'test-user': 'owner', teammate: 'accountant' } }] });
  let saved = dealRow('a');
  const sent: Array<{ opened: ReturnType<typeof dealRow>; data: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/commands/')) return answer({ status: 'success', deal: saved, estimates: [], invoices: [], people: [{ uid: 'teammate', name: 'Dana Levi' }] });
    const { input: payload } = JSON.parse(String(init?.body)) as { input: { opened: ReturnType<typeof dealRow>; data: Record<string, unknown> } };
    sent.push({ opened: payload.opened, data: payload.data });
    saved = { ...saved, ...(payload.data as Partial<ReturnType<typeof dealRow>>), updatedAt: `2026-12-0${sent.length + 1}T00:00:00.000Z` };
    return answer({ status: 'success', deal: saved });
  }) as typeof fetch;
  render(<DealPage dealId="a" onBack={() => {}} canWrite />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: inlineEditName('Edit Title') })));
  const changeText = async (action: string, label: string, value: string, count: number) => {
    fireEvent.click(screen.getByRole('button', { name: inlineEditName(action) }));
    const box = screen.getByLabelText(label);
    fireEvent.change(box, { target: { value } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await waitFor(() => assert.equal(sent.length, count));
  };
  const changeSelect = async (action: string, label: string, value: string, count: number) => {
    fireEvent.click(screen.getByRole('button', { name: inlineEditName(action) }));
    const box = screen.getByLabelText(label);
    fireEvent.change(box, { target: { value } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await waitFor(() => assert.equal(sent.length, count));
  };
  await changeText('Edit Title', 'Title', 'Renamed', 1);
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Renamed' })));
  await changeText('Edit Expected amount', 'Expected amount', '1250.50', 2);
  await waitFor(() => assert.ok(screen.getByText('$1,250.50')));
  await changeText('Edit Expected close date', 'Expected close date', '2027-02-15', 3);
  await changeSelect('Edit Stage', 'Stage', 'qualified', 4);
  await changeSelect('Edit Owner', 'Owner', 'teammate', 5);
  assert.deepEqual(sent.map(call => Object.keys(call.data)), [
    ['title'], ['expectedAmountCents'], ['expectedCloseDate'], ['stage'], ['ownerUid'],
  ]);
  assert.deepEqual([sent[0].data.title, sent[1].data.expectedAmountCents, sent[2].data.expectedCloseDate, sent[3].data.stage, sent[4].data.ownerUid],
    ['Renamed', 125050, '2027-02-15', 'qualified', 'teammate']);
  assert.equal(sent[0].opened.title, 'Deal a');
  assert.equal(sent[1].opened.title, 'Renamed');
  assert.equal(sent[2].opened.expectedAmountCents, 125050);
  assert.equal(sent[3].opened.expectedCloseDate, '2027-02-15');
  assert.equal(sent[4].opened.stage, 'qualified');
  assert.equal(screen.queryByRole('button', { name: 'Save' }), null, 'no separate deal form');
});

test('a stage chosen after a colleague changed the deal carries the copy from when the field was opened and is refused', async () => {
  setComponentWorkspace('owner', 'USD');
  const initial = dealRow('a');
  const colleague = dealRow('a', { stage: 'qualified', expectedAmountCents: 99900, updatedAt: '2026-12-02T00:00:00.000Z' });
  let serverDeal = initial;
  let detailLoads = 0;
  const sent: Array<{ opened: ReturnType<typeof dealRow>; data: Record<string, unknown> }> = [];
  const conflict = 'Somebody changed this after you opened it, so nothing was saved. Close it, open it again to see their change, and then make yours.';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/commands/')) { detailLoads++; return answer({ status: 'success', deal: serverDeal, estimates: [], invoices: [] }); }
    const { input: payload } = JSON.parse(String(init?.body)) as { input: { opened: ReturnType<typeof dealRow>; data: Record<string, unknown> } };
    sent.push(payload);
    return answer({ status: 'error', code: 'CONFLICT', message: conflict }, 409);
  }) as typeof fetch;
  useLedgerStore.setState({ deals: [initial] } as never);
  render(<DealPage dealId="a" onBack={() => {}} canWrite />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: inlineEditName('Edit Stage') })));
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Stage') }));
  const select = screen.getByLabelText('Stage') as HTMLSelectElement;
  assert.equal(select.value, 'new');
  serverDeal = colleague;
  act(() => { useLedgerStore.setState({ deals: [colleague] } as never); });
  await waitFor(() => assert.ok(screen.getByText('$999.00')));
  assert.ok(detailLoads >= 2, 'the page refreshed from the store change while the stage list was open');
  fireEvent.change(select, { target: { value: 'won' } });
  await act(async () => { fireEvent.keyDown(select, { key: 'Enter' }); });
  await waitFor(() => assert.equal(sent.length, 1));
  assert.equal(sent[0].data.stage, 'won');
  assert.equal(sent[0].opened.stage, 'new', 'the save carries the first copy, not the colleague change');
  assert.equal(sent[0].opened.expectedAmountCents, 100);
  await waitFor(() => assert.match(document.body.textContent!, /Somebody changed this after you opened it/));
});

test('the lost-reason window sends the copy from when the stage field opened, and a double click saves once with the busy state', async () => {
  setComponentWorkspace('owner', 'USD');
  const initial = dealRow('a');
  const colleague = dealRow('a', { stage: 'qualified', expectedAmountCents: 99900, updatedAt: '2026-12-02T00:00:00.000Z' });
  let serverDeal = initial;
  const sent: Array<{ opened: ReturnType<typeof dealRow>; data: Record<string, unknown> }> = [];
  let release: ((response: Response) => void) | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/commands/')) return answer({ status: 'success', deal: serverDeal, estimates: [], invoices: [] });
    const { input: payload } = JSON.parse(String(init?.body)) as { input: { opened: ReturnType<typeof dealRow>; data: Record<string, unknown> } };
    sent.push(payload);
    return await new Promise<Response>(resolve => { release = resolve; });
  }) as typeof fetch;
  useLedgerStore.setState({ deals: [initial] } as never);
  render(<DealPage dealId="a" onBack={() => {}} canWrite />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: inlineEditName('Edit Stage') })));
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Stage') }));
  const select = screen.getByLabelText('Stage') as HTMLSelectElement;
  serverDeal = colleague;
  act(() => { useLedgerStore.setState({ deals: [colleague] } as never); });
  await waitFor(() => assert.ok(screen.getByText('$999.00')));
  fireEvent.change(select, { target: { value: 'lost' } });
  await act(async () => { fireEvent.keyDown(select, { key: 'Enter' }); });
  const dialog = await screen.findByRole('dialog');
  const reason = within(dialog).getByLabelText('Why was it lost?');
  assert.equal(document.activeElement, reason, 'focus stands in the lost reason field');
  fireEvent.change(reason, { target: { value: 'Price too high' } });
  const save = screen.getByRole('button', { name: 'Save' });
  fireEvent.click(save);
  fireEvent.click(save);
  await waitFor(() => assert.equal(sent.length, 1));
  const busy = screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement;
  assert.equal(busy.disabled, true);
  assert.equal(busy.getAttribute('aria-busy'), 'true');
  assert.equal(sent[0].opened.stage, 'new', 'the lost save carries the copy from when the stage field opened');
  assert.equal(sent[0].opened.expectedAmountCents, 100);
  assert.deepEqual(sent[0].data, { stage: 'lost', lostReason: 'Price too high' });
  await act(async () => { release?.(answer({ status: 'success', deal: { ...colleague, stage: 'lost', lostReason: 'Price too high' } })); await Promise.resolve(); });
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
  assert.equal(sent.length, 1, 'a double click sent one save only');
});

test('Make invoice waits for a slow inline save and then makes one invoice from the saved amount', async () => {
  setComponentWorkspace('owner', 'USD');
  let serverDeal = dealRow('a');
  const order: string[] = [];
  let invoiceAmount: number | null = null;
  let invoiceCalls = 0;
  let updateData: Record<string, unknown> = {};
  let release: ((response: Response) => void) | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/commands/')) return answer({ status: 'success', deal: serverDeal, estimates: [], invoices: [] });
    const name = url.split('/commands/')[1];
    const { input: payload } = JSON.parse(String(init?.body)) as { input: { data: Record<string, unknown> } };
    order.push(name);
    if (name === 'crm.dealupdate') {
      updateData = payload.data;
      return await new Promise<Response>(resolve => { release = resolve; });
    }
    if (name === 'crm.dealinvoice') {
      invoiceCalls++;
      invoiceAmount = serverDeal.expectedAmountCents;
      return answer({ status: 'success', data: { invoiceId: 'inv1', number: 'INV-1', customerName: 'Deal a', customerCreated: false, created: true } });
    }
    return answer({ status: 'error', message: 'unexpected command' }, 500);
  }) as typeof fetch;
  render(<DealPage dealId="a" onBack={() => {}} canWrite />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: inlineEditName('Edit Expected amount') })));
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Expected amount') }));
  const box = screen.getByLabelText('Expected amount') as HTMLInputElement;
  fireEvent.change(box, { target: { value: '250.00' } });
  await act(async () => { fireEvent.blur(box); });
  await waitFor(() => assert.deepEqual(order, ['crm.dealupdate']));
  fireEvent.click(screen.getByRole('button', { name: 'Make invoice' }));
  await waitFor(() => assert.equal(invoiceCalls, 0, 'no invoice is made while the save is still running'));
  assert.deepEqual(order, ['crm.dealupdate']);
  serverDeal = { ...serverDeal, ...(updateData as Partial<ReturnType<typeof dealRow>>), updatedAt: '2026-12-02T00:00:00.000Z' };
  await act(async () => { release?.(answer({ status: 'success', deal: serverDeal })); await Promise.resolve(); });
  await waitFor(() => assert.equal(invoiceCalls, 1));
  assert.deepEqual(order, ['crm.dealupdate', 'crm.dealinvoice'], 'the save finishes before document creation');
  assert.equal(invoiceAmount, 25000, 'the invoice command sees the saved amount');
});

test('a refused inline save says why and makes no invoice', async () => {
  setComponentWorkspace('owner', 'USD');
  const commands: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes('/commands/')) return answer({ status: 'success', deal: dealRow('a'), estimates: [], invoices: [] });
    const name = url.split('/commands/')[1];
    commands.push(name);
    if (name === 'crm.dealupdate') return answer({ status: 'error', code: 'CONFLICT', message: 'Somebody changed this' }, 409);
    return answer({ status: 'success', data: { invoiceId: 'inv1', number: 'INV-1', customerName: 'Deal a', created: true } });
  }) as typeof fetch;
  render(<DealPage dealId="a" onBack={() => {}} canWrite />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: inlineEditName('Edit Expected amount') })));
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Expected amount') }));
  const box = screen.getByLabelText('Expected amount') as HTMLInputElement;
  fireEvent.change(box, { target: { value: '250.00' } });
  fireEvent.blur(box);
  fireEvent.click(screen.getByRole('button', { name: 'Make invoice' }));
  await waitFor(() => assert.match(document.body.textContent!, /Somebody changed this/));
  await act(async () => { await Promise.resolve(); });
  assert.deepEqual(commands, ['crm.dealupdate'], 'a refused save makes no document');
  assert.equal((screen.getByRole('button', { name: 'Make invoice' }) as HTMLButtonElement).disabled, false, 'the button is usable again after the refusal');
});

test('a second open field keeps its own opening copy after the first save finishes', async () => {
  setComponentWorkspace('owner', 'USD');
  const initial = dealRow('a');
  let serverDeal = initial;
  const sent: Array<{ opened: ReturnType<typeof dealRow>; data: Record<string, unknown> }> = [];
  let releaseTitle: ((response: Response) => void) | null = null;
  const conflict = 'Somebody changed this after you opened it, so nothing was saved. Close it, open it again to see their change, and then make yours.';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/commands/')) return answer({ status: 'success', deal: serverDeal, estimates: [], invoices: [] });
    const { input: payload } = JSON.parse(String(init?.body)) as { input: { opened: ReturnType<typeof dealRow>; data: Record<string, unknown> } };
    sent.push(payload);
    if (payload.data.title) return await new Promise<Response>(resolve => { releaseTitle = resolve; });
    if (payload.opened.expectedAmountCents !== serverDeal.expectedAmountCents) return answer({ status: 'error', code: 'CONFLICT', message: conflict }, 409);
    serverDeal = { ...serverDeal, ...(payload.data as Partial<ReturnType<typeof dealRow>>), updatedAt: '2026-12-03T00:00:00.000Z' };
    return answer({ status: 'success', deal: serverDeal });
  }) as typeof fetch;
  useLedgerStore.setState({ deals: [initial] } as never);
  render(<DealPage dealId="a" onBack={() => {}} canWrite />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: inlineEditName('Edit Title') })));
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Title') }));
  const titleBox = screen.getByLabelText('Title') as HTMLInputElement;
  fireEvent.change(titleBox, { target: { value: 'Renamed' } });
  await act(async () => { fireEvent.keyDown(titleBox, { key: 'Enter' }); });
  await waitFor(() => assert.equal(sent.length, 1));
  // start a second field while the title save is still pending
  fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Expected amount') }));
  const amountBox = screen.getByLabelText('Expected amount') as HTMLInputElement;
  fireEvent.change(amountBox, { target: { value: '125.00' } });
  // a colleague changes the amount before the title save lands
  serverDeal = { ...serverDeal, title: 'Renamed', expectedAmountCents: 99900, updatedAt: '2026-12-02T00:00:00.000Z' };
  await act(async () => { releaseTitle?.(answer({ status: 'success', deal: serverDeal })); await Promise.resolve(); });
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Renamed' })));
  await waitFor(() => assert.ok(screen.getByText(/Expected \$999\.00/)));
  await act(async () => { fireEvent.keyDown(amountBox, { key: 'Enter' }); });
  await waitFor(() => assert.equal(sent.length, 2));
  assert.equal(sent[1].opened.expectedAmountCents, 100, 'the second field sends the copy from when it opened, not the colleague change');
  await waitFor(() => assert.match(document.body.textContent!, /Somebody changed this after you opened it/));
  assert.equal(serverDeal.expectedAmountCents, 99900, 'the colleague change is not overwritten');
});

test('a viewer sees the deal fields as plain text, with no InlineEdit controls', async () => {
  setComponentWorkspace('viewer', 'USD');
  globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes('/commands/')
    ? answer({ status: 'success' })
    : answer({ status: 'success', deal: dealRow('a'), estimates: [], invoices: [] })) as typeof fetch;
  const view = render(<DealPage dealId="a" onBack={() => {}} canWrite={false} />);
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Deal a' })));
  assert.equal(view.container.querySelectorAll('[data-inline-edit]').length, 0, 'viewers get plain text only');
  assert.equal(screen.queryByRole('button', { name: /^Edit / }), null);
  assert.ok(screen.getByText('$1.00'));
  assert.ok(screen.getByText('New'));
  assert.ok(screen.getByText('Expected close date'));
  assert.ok(screen.getAllByText(/2027/).length > 0);
});

test('the notes report lists the notes of leads and deals', () => {
  setComponentWorkspace('owner', 'USD');
  const metadata = (id: string, body: string, entityType: string) => ({ recordNotes: [{ id: `n-${id}`, workspaceId: 'component-workspace', entityType, entityId: id, body, authorName: 'Dana', authorUid: 'u1', createdAt: '2026-12-01T00:00:00.000Z' }] });
  useLedgerStore.setState({
    leads: [{ id: 'l1', workspaceId: 'component-workspace', name: 'Dana Levi', metadata: metadata('l1', 'Call Friday', 'lead') }],
    deals: [dealRow('a', { metadata: metadata('a', 'Wants blue tiles', 'deal') })],
  } as never);
  render(<RecordNotesReportView />);
  assert.ok(screen.getByRole('option', { name: 'Leads (1)' }));
  assert.ok(screen.getByRole('option', { name: 'Deals (1)' }));
  fireEvent.change(screen.getByLabelText('Record kind'), { target: { value: 'deal' } });
  assert.match(document.body.textContent!, /Wants blue tiles/);
  assert.ok(screen.getByRole('option', { name: 'Deal a' }));
});

test('a note added to a deal from the notes report is saved by the command of deals', async () => {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.setState({ deals: [dealRow('a')] } as never);
  const sent: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => { sent.push(String(input).split('/commands/')[1] ?? ''); return answer({ status: 'success', deal: dealRow('a') }); }) as typeof fetch;
  render(<RecordNotesReportView />);
  fireEvent.change(screen.getByLabelText('Record kind'), { target: { value: 'deal' } });
  fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Prefers mornings' } });
  fireEvent.click(screen.getByRole('button', { name: /^(Add|Save) note/ }));
  await waitFor(() => assert.ok(sent.includes('crm.dealupdate')));
});

test('a viewer ticks off a follow-up of their own, and not one of somebody else', async () => {
  setComponentWorkspace('viewer', 'USD');
  const task = (id: string, assignee: string) => ({ id, title: `Call ${id}`, assignee, createdBy: 'another-owner', due: '2026-01-01', status: 'open', record: { type: 'deal', id: 'a', label: 'Deal a' } });
  globalThis.fetch = (async () => answer({ status: 'success', tasks: [task('mine', 'test-user'), task('theirs', 'u2')], people: [] })) as typeof fetch;
  render(<CrmToday workspaceId="component-workspace" deals={[]} leads={[]} canWrite={false} onOpenDeal={() => {}} onOpenLead={() => {}} />);
  await waitFor(() => assert.ok(screen.getByText('Call mine')));
  fireEvent.click(screen.getByRole('button', { name: 'Everyone' }));
  const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
  assert.equal(box(/Call mine/).disabled, false);
  assert.equal(box(/Call theirs/).disabled, true);
});

test('after an inline save the same field can be changed and saved again', async () => {
  setComponentWorkspace('owner', 'USD');
  let saved = dealRow('a') as ReturnType<typeof dealRow> & { title: string };
  const openedAt: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes('/commands/')) return answer({ status: 'success', deal: saved, estimates: [], invoices: [] });
    const { input: sent } = JSON.parse(String(init?.body)) as { input: { opened: { title: string }; data: { title: string } } };
    openedAt.push(sent.opened.title);
    saved = { ...saved, title: sent.data.title, updatedAt: `2026-12-0${openedAt.length + 1}T00:00:00.000Z` };
    return answer({ status: 'success', deal: saved });
  }) as typeof fetch;
  render(<DealPage dealId="a" onBack={() => {}} canWrite />);
  const title = () => screen.getByRole('button', { name: inlineEditName('Edit Title') });
  await waitFor(() => assert.ok(title()));
  for (const [index, name] of ['Second', 'Third'].entries()) {
    fireEvent.click(title());
    const box = screen.getByLabelText('Title') as HTMLInputElement;
    fireEvent.change(box, { target: { value: name } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await waitFor(() => assert.equal(openedAt.length, index + 1));
    await waitFor(() => assert.ok(screen.getByRole('heading', { name })));
    await waitFor(() => assert.ok(title()));
  }
  assert.deepEqual(openedAt, ['Deal a', 'Second']);
  assert.match(title().textContent || '', /Third/);
});

test('a forecast of the server is asked for again when a deal changes', async () => {
  setComponentWorkspace('owner', 'JPY');
  useLedgerStore.setState({ truncatedCollections: { deals: true } } as never);
  let cents = 7000000;
  globalThis.fetch = (async () => answer({ status: 'success', rows: [{ month: '2027-01', stageId: 'new', currency: 'JPY', count: 6000, expectedCents: cents, kind: 'expected' }] })) as typeof fetch;
  const screenOf = (deals: never[]) => <CrmForecastView deals={deals} stages={[{ id: 'new' }]} workspace={{ id: 'component-workspace' }} />;
  const view = render(screenOf([]));
  await waitFor(() => assert.match(document.body.textContent!, /7,000,000/));
  cents = 8000000;
  view.rerender(screenOf([dealRow('a') as never]));
  await waitFor(() => assert.match(document.body.textContent!, /8,000,000/));
});
