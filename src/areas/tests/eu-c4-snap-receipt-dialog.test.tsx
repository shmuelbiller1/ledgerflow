/**
 * EU-C4: the "Snap a receipt" dialog, mounted. The database writes are stubbed at the dialog's own
 * boundary (`writes`), so these tests see exactly what would be saved, and in which order.
 */
import './helpers/dom';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { inputMoney } from './helpers/currencyExpectations';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SnapReceiptDialog, { type ReceiptWrites } from '../components/layout/SnapReceiptDialog';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { SAMPLE_UID, SAMPLE_WORKSPACE_ID, startGuestDatabase, initializeGuestDatabase, endGuestDatabase, guestRows } from '../lib/db/guestDatabase';
import { saveDocument } from '../lib/recordWrites';
import { documentSaveInput } from '../server/commands/attachments';
import type { Vendor, Workspace } from '../types';

type Call = [string, unknown[]];
const vendors = [
  { id: 'v1', name: 'Corner Hardware', status: 'active' },
  { id: 'v2', name: 'Old Supplier', status: 'archived' },
  { id: 'v3', name: 'Paused Vendor', status: 'inactive' },
] as unknown as Vendor[];

function stubWrites(calls: Call[], fail: Partial<Record<keyof ReceiptWrites, string>> = {}): ReceiptWrites {
  const step = <T,>(name: keyof ReceiptWrites, value: T) => async (...args: unknown[]) => {
    calls.push([name, args]);
    if (fail[name]) throw new Error(fail[name]);
    return value;
  };
  return { saveDocument: step('saveDocument', 'doc-1'), saveBill: step('saveBill', 'bill-1'), linkDocument: step('linkDocument', undefined) } as ReceiptWrites;
}

async function fillIn(amount = inputMoney(4250)) {
  const photo = new window.File([new Uint8Array([1, 2, 3])], 'IMG_0042.JPG', { type: 'image/jpeg' });
  await act(async () => { fireEvent.change(screen.getByTestId('snap-receipt-photo'), { target: { files: [photo] } }); });
  await screen.findByAltText('Snapped receipt');
  fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v1' } });
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: amount } });
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-12' } });
}

describe('EU-C4: Snap a receipt', () => {
  let calls: Call[] = [];
  let closed = 0;
  beforeEach(() => {
    const held = new Set<string>();
    Object.defineProperty(window.navigator, 'locks', { configurable: true, value: {
      async request(key: string, options: LockOptions, run: (lock: object | null) => Promise<void>) {
        assert.equal(options.ifAvailable, true);
        if (held.has(key)) return run(null);
        held.add(key);
        try { await run({}); } finally { held.delete(key); }
      },
    } });
    calls = [];
    closed = 0;
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith('ledgerflow:receipt-pending:')) window.localStorage.removeItem(key);
    }
    setComponentWorkspace('owner');
    useLedgerStore.setState({ vendors });
    markComponentCollectionsLoaded('vendors');
  });
  afterEach(() => cleanup());

  test('saves the photo, then a draft bill for it, then links the two', async () => {
    // StrictMode, as in the app (src/main.tsx): its extra effect cycle must not stop the dialog closing
    render(<React.StrictMode><SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} /></React.StrictMode>);
    await fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    await waitFor(() => assert.equal(closed, 1));
    assert.deepEqual(calls.map(([name]) => name), ['saveDocument', 'saveBill', 'linkDocument']);
    assert.equal(Object.keys(window.localStorage).some(k => k.startsWith('ledgerflow:receipt-pending:')), false, 'a completed receipt clears its checkpoint');
    const documentData = calls[0][1][0] as Record<string, unknown>;
    assert.deepEqual({ ...documentData, createdAt: 'x', fileUrl: String(documentData.fileUrl).slice(0, 15) }, {
      uid: 'test-user', workspaceId: 'component-workspace', name: 'Receipt 2026-11-12.jpg', fileUrl: 'data:image/jpeg',
      mimeType: 'image/jpeg', sizeBytes: 3, tags: ['Receipt'], createdAt: 'x',
    });
    assert.deepEqual(calls[1][1][0], {
      vendorId: 'v1', vendorName: 'Corner Hardware', amountCents: 4_250, amountPaidCents: 0,
      date: '2026-11-12', issueDate: '2026-11-12', dueDate: '2026-11-12', currency: TEST_CURRENCY,
      status: 'draft', posted: false, tags: ['Receipt'],
      splits: [{ amountCents: 4_250, accountId: '', description: 'Receipt' }],
      metadata: { source: 'phone-receipt', receiptDocId: 'doc-1' },
    });
    assert.deepEqual(calls[2][1], ['doc-1', { linkedCollection: 'bills', linkedId: 'bill-1', linkedLabel: 'Corner Hardware receipt (draft)' }]);
  });

  test('shows the chosen photo name; removing it clears the photo so the same file can be chosen again', async () => {
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    await fillIn();
    assert.ok(screen.getByText('IMG_0042.JPG'));
    const remove = screen.getByRole('button', { name: 'Remove photo' }) as HTMLButtonElement;
    assert.equal(remove.disabled, false);
    await act(async () => { fireEvent.click(remove); });
    assert.equal(screen.queryByRole('img', { name: 'Snapped receipt' }), null);
    assert.equal(screen.queryByText('IMG_0042.JPG'), null);
    assert.equal((screen.getByTestId('snap-receipt-photo') as HTMLInputElement).disabled, false);
    assert.deepEqual(calls, [], 'removing the photo writes nothing');
    await fillIn();
    assert.ok(screen.getByRole('img', { name: 'Snapped receipt' }));
    assert.ok(screen.getByText('IMG_0042.JPG'));
  });

  test('the signed-in receipt flow links the original file through document.save', async (t) => {
    const writes: Array<{ command: string; workspaceId: string; input: Record<string, unknown>; operationId: string | null; status: number }> = [];
    const documentId = 'saved-receipt';
    t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
      const command = String(url).split('/').at(-1) ?? '';
      if (!['document.save', 'bill.create'].includes(command)) return Response.json({ status: 'success', data: {} });
      const body = JSON.parse(String(init?.body)) as { workspaceId: string; input: Record<string, unknown> };
      const status = command === 'document.save' && !documentSaveInput.safeParse(body.input).success ? 400 : 200;
      writes.push({ command, ...body, operationId: new Headers(init?.headers).get('Idempotency-Key'), status });
      return status === 200
        ? Response.json({ status: 'success', data: command === 'document.save' ? { id: documentId } : { transactions: [] } })
        : Response.json({ status: 'error', message: 'Document save input refused' }, { status });
    });
    // No ReceiptWrites stub: exercise the same adapter and request serialization as a browser.
    render(<SnapReceiptDialog onClose={() => { closed++; }} />);
    await fillIn();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => assert.equal(closed, 1));
    assert.deepEqual(writes.map(w => [w.command, w.workspaceId]), [
      ['document.save', 'component-workspace'], ['bill.create', 'component-workspace'], ['document.save', 'component-workspace'],
    ]);
    assert.equal(writes[0].input.id, undefined, 'a new file uses the server-assigned ID');
    assert.equal(writes[0].input.uid, undefined, 'ownership stays with the signed-in session');
    assert.ok(writes[0].operationId, 'the document-create command is idempotent');
    const bill = writes[1].input.bill as { id: string; status: string; amountCents: number; metadata: { receiptDocId: string } };
    assert.deepEqual([bill.status, bill.amountCents, bill.metadata.receiptDocId], ['draft', 4_250, documentId]);
    assert.equal(writes[1].operationId, writes[0].operationId, 'the receipt workflow reuses the operation ID across its separately scoped commands');
    assert.deepEqual(writes[2].input, {
      id: documentId, linkedCollection: 'bills', linkedId: bill.id, linkedLabel: 'Corner Hardware receipt (draft)',
    });
    assert.deepEqual(writes.map(w => w.status), [200, 200, 200]);
  });

  test('archived and inactive vendors are not offered', () => {
    render(<SnapReceiptDialog onClose={() => {}} writes={stubWrites(calls)} />);
    const options = [...(screen.getByLabelText('Vendor') as HTMLSelectElement).options].map(o => o.textContent);
    assert.deepEqual(options, ['Choose a vendor', 'Corner Hardware']);
  });

  test('a refused bill can be retried without duplicating the photo or bill identity', async () => {
    const identities: unknown[] = [];
    const bills: unknown[] = [];
    let attempts = 0;
    const writes: ReceiptWrites = {
      saveDocument: async (...args) => { calls.push(['saveDocument', args]); return 'doc-retry'; },
      saveBill: async (bill, identity) => {
        calls.push(['saveBill', [bill, identity]]);
        bills.push(bill);
        identities.push(identity);
        attempts++;
        if (attempts === 1) throw new Error('the database refused it');
        return 'bill-retry';
      },
      linkDocument: async (...args) => { calls.push(['linkDocument', args]); },
    };
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={writes} />);
    await fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    const alert = await screen.findByRole('alert');
    assert.equal(alert.textContent, 'The photo is saved in Documents, but the database refused it. Retry the draft save; the same photo and draft identity will be reused.');
    assert.equal(closed, 0);
    assert.equal((screen.getByLabelText('Amount') as HTMLInputElement).disabled, true, 'the payload is frozen for an idempotent retry');
    act(() => useLedgerStore.setState({ vendors: vendors.map(v => v.id === 'v1' ? { ...v, name: 'Renamed supplier' } : v) }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry draft save' })); });
    await waitFor(() => assert.equal(closed, 1));
    assert.deepEqual(calls.map(([name]) => name), ['saveDocument', 'saveBill', 'saveBill', 'linkDocument']);
    assert.equal(identities[0], identities[1], 'the stable command identity is reused on retry');
    assert.equal((identities[0] as { id: string }).id.length > 0, true);
    assert.deepEqual(bills[0], bills[1], 'a subscribed vendor rename must not change the retried bill payload');
    assert.deepEqual(calls[3][1], ['doc-retry', { linkedCollection: 'bills', linkedId: 'bill-retry', linkedLabel: 'Corner Hardware receipt (draft)' }]);
  });

  test('a refused photo save stops before a bill; its idempotency key is reused on retry', async () => {
    let photos = 0;
    let bills = 0;
    const photoOperationIds: Array<string | undefined> = [];
    const writes: ReceiptWrites = {
      saveDocument: async (_data, operationId) => { photos++; photoOperationIds.push(operationId); if (photos === 1) throw new Error('storage refused the photo'); return 'doc-after-retry'; },
      saveBill: async () => { bills++; return 'bill-after-retry'; },
      linkDocument: async () => {},
    };
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={writes} />);
    await fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    assert.equal((await screen.findByRole('alert')).textContent, 'Not saved: storage refused the photo. Retry with the same receipt details; the photo save will be replayed safely.');
    assert.equal(closed, 0);
    assert.equal(bills, 0, 'a refusal before attachment persistence never creates a bill');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry draft save' })); });
    await waitFor(() => assert.equal(closed, 1));
    assert.equal(photos, 2);
    assert.equal(photoOperationIds[0], photoOperationIds[1], 'the photo create is replayable after an uncertain response');
    assert.equal(bills, 1);
  });

  test('a replacement photo must finish loading before Save can use it', async (t) => {
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    await fillIn();
    let finishRead: () => void = () => { throw new Error('No pending photo read'); };
    t.mock.method(window.FileReader.prototype, 'readAsDataURL', function (this: FileReader) {
      finishRead = () => {
        Object.defineProperty(this, 'result', { value: 'data:image/jpeg;base64,BAUG' });
        this.dispatchEvent(new window.Event('load'));
      };
    });
    const photo = new window.File([new Uint8Array([4, 5, 6])], 'replacement.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByTestId('snap-receipt-photo'), { target: { files: [photo] } });
    const save = screen.getByRole('button', { name: 'Save draft' }) as HTMLButtonElement;
    assert.equal(save.disabled, true);
    fireEvent.click(save);
    assert.deepEqual(calls, []);
    await act(async () => { finishRead(); });
    assert.equal(save.disabled, false);
    await act(async () => { fireEvent.click(save); });
    await waitFor(() => assert.equal(closed, 1));
    assert.equal((calls[0][1][0] as Record<string, unknown>).fileUrl, 'data:image/jpeg;base64,BAUG');
  });

  test('sample-company document creates replay a stable identity and do not overwrite the saved link', async () => {
    startGuestDatabase();
    try {
      initializeGuestDatabase({ workspaces: { [SAMPLE_WORKSPACE_ID]: { id: SAMPLE_WORKSPACE_ID } } });
      const photo = { name: 'Receipt.jpg', fileUrl: 'data:image/jpeg;base64,AQID', mimeType: 'image/jpeg', sizeBytes: 3 };
      const options = { operationId: '0123456789abcdef0123456789abcdef' };
      const first = await saveDocument(SAMPLE_WORKSPACE_ID, photo, options);
      await saveDocument(SAMPLE_WORKSPACE_ID, { id: first.id, linkedCollection: 'bills', linkedId: 'bill-sample' });
      const replay = await saveDocument(SAMPLE_WORKSPACE_ID, photo, options);
      assert.deepEqual(replay, first);
      assert.equal(guestRows('documents').length, 1);
      assert.equal(guestRows('documents')[0].data.linkedId, 'bill-sample');
      await assert.rejects(saveDocument(SAMPLE_WORKSPACE_ID, { ...photo, name: 'Other.jpg' }, options), /different record/);
      assert.equal(guestRows('documents').length, 1);
    } finally {
      endGuestDatabase();
    }
  });

  test('simultaneous tabs cannot both start a save even before a checkpoint is visible', async () => {
    // Both portals prepare their receipts against empty storage before either clicks Save.
    const open = () => render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    open();
    await fillIn();
    const first = screen.getByRole('button', { name: 'Save draft' });
    const portal = first.closest('[role="dialog"]')!;
    const parent = portal.parentElement!;
    portal.remove();
    open();
    await fillIn();
    const second = screen.getByRole('button', { name: 'Save draft' });
    parent.appendChild(portal);
    await act(async () => { fireEvent.click(first); fireEvent.click(second); });
    assert.deepEqual(calls.map(([name]) => name), ['saveDocument', 'saveBill', 'linkDocument']);
    assert.ok(screen.getByText(/another tab is saving/i));
  });

  for (const failedStep of ['saveDocument', 'saveBill'] as const) {
    test(`resume after ${failedStep} fails and dialog remounts`, async () => {
      const first = render(<SnapReceiptDialog onClose={() => {}} writes={stubWrites(calls, { [failedStep]: 'offline' })} />);
      await fillIn();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
      first.unmount();
      const replay: Call[] = [];
      render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(replay)} />);
      fireEvent.click(screen.getByRole('button', { name: 'Resume previous receipt' }));
      await fillIn();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
      assert.deepEqual(replay.slice(0, calls.length), calls);
      assert.equal(closed, 1);
      assert.equal(Object.keys(window.localStorage).some(k => k.startsWith('ledgerflow:receipt-pending:')), false);
    });
  }

  test('explains missing Web Locks before capture', () => {
    Object.defineProperty(window.navigator, 'locks', { configurable: true, value: undefined });
    render(<SnapReceiptDialog onClose={() => {}} writes={stubWrites(calls)} />);
    assert.match(screen.getByRole('alert').textContent || '', /Web Locks.*HTTPS/);
    assert.equal((screen.getByTestId('snap-receipt-photo') as HTMLInputElement).disabled, true);
  });

  test('a lost response survives dialog reopening and requires explicit reconciliation before recapture', async () => {
    const writes = stubWrites(calls, { saveBill: 'response lost after commit' });
    const first = render(<SnapReceiptDialog onClose={() => { closed++; }} writes={writes} />);
    await fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    await screen.findByRole('button', { name: 'Retry draft save' });
    const identity = calls[1][1][1] as { id: string };
    const key = Object.keys(window.localStorage).find(k => k.startsWith('ledgerflow:receipt-pending:'));
    assert.ok(key);
    assert.deepEqual(JSON.parse(window.localStorage.getItem(key)!), identity, 'only replay identity is persisted');
    first.unmount(); // new component, like reloading; no in-memory identity survives
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    assert.match((await screen.findByRole('alert')).textContent || '', /previous receipt save needs checking/i);
    assert.equal((screen.getByTestId('snap-receipt-photo') as HTMLInputElement).disabled, true);
    const start = screen.getByRole('button', { name: 'Start a new receipt' }) as HTMLButtonElement;
    assert.equal(start.disabled, true);
    fireEvent.click(start);
    assert.equal(calls.length, 2, 'no second document or draft is created without reconciliation');
    fireEvent.click(screen.getByRole('checkbox', { name: /I checked the previous receipt/i }));
    fireEvent.click(start);
    assert.deepEqual(JSON.parse(window.localStorage.getItem(key)!), identity, 'acknowledgement alone cannot prove completion');
    act(() => { useLedgerStore.setState({ bills: [{ id: identity.id } as ReturnType<typeof useLedgerStore.getState>['bills'][number]] }); });
    await act(async () => { fireEvent.click(start); });
    assert.equal(window.localStorage.getItem(key), null);
    assert.equal((screen.getByTestId('snap-receipt-photo') as HTMLInputElement).disabled, false);
  });

  test('an attachment-link failure retains the checkpoint for manual recovery', async () => {
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls, { linkDocument: 'link refused' })} />);
    await fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    await waitFor(() => assert.equal(closed, 1));
    const key = Object.keys(window.localStorage).find(k => k.startsWith('ledgerflow:receipt-pending:'));
    assert.ok(key);
    assert.equal(JSON.parse(window.localStorage.getItem(key)!).id, (calls[1][1][1] as { id: string }).id);
  });

  test('a failed checkpoint write refuses the receipt before any document or bill request', async (t) => {
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    await fillIn();
    t.mock.method(window.Storage.prototype, 'setItem', () => { throw new Error('storage blocked'); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    assert.match((await screen.findByRole('alert')).textContent || '', /No receipt write was started/);
    assert.deepEqual(calls, []);
  });

  test('a duplicate click while a save is pending makes only one draft request', async () => {
    let finishBill: (id: string) => void = () => {};
    let billAttempts = 0;
    const writes = { ...stubWrites(calls), saveBill: () => {
      billAttempts++;
      return new Promise<string>(resolve => { finishBill = resolve; });
    } } as ReceiptWrites;
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={writes} />);
    await fillIn();
    const saveButton = screen.getByRole('button', { name: 'Save draft' });
    await act(async () => {
      fireEvent.click(saveButton);
      fireEvent.click(saveButton);
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await waitFor(() => assert.equal(billAttempts, 1));
    assert.deepEqual(calls.map(([name]) => name), ['saveDocument']);
    await act(async () => { finishBill('bill-1'); });
    await waitFor(() => assert.equal(closed, 1));
  });

  test('switching workspace drops the receipt instead of saving it into the other books', async () => {
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    await fillIn();
    const other: Workspace = { ...useAuthStore.getState().workspaces[0], id: 'other-workspace' };
    act(() => { useAuthStore.setState({ workspaces: [...useAuthStore.getState().workspaces, other], currentWorkspaceId: 'other-workspace' }); });
    await waitFor(() => assert.equal(closed, 1));
    assert.deepEqual(calls, [], 'nothing was written');
  });

  test('the sample company saves through its local editor', async () => {
    const sample: Workspace = { id: SAMPLE_WORKSPACE_ID, uid: SAMPLE_UID, name: 'Sample', businessType: 'custom', createdAt: '2026-01-01', currency: 'USD', roles: {} };
    useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: SAMPLE_WORKSPACE_ID, workspaces: [sample] });
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    await fillIn('7');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    await waitFor(() => assert.equal(closed, 1));
    const documentData = calls[0][1][0] as Record<string, unknown>;
    assert.equal(documentData.uid, SAMPLE_UID);
    assert.equal(documentData.workspaceId, SAMPLE_WORKSPACE_ID);
    assert.equal((calls[1][1][0] as { amountCents: number }).amountCents, 700);
  });

  test('while saving, Close and Esc keep the dialog open so the result is seen', async () => {
    let finishBill: (id: string) => void = () => {};
    const writes = { ...stubWrites(calls), saveBill: () => new Promise<string>(resolve => { finishBill = resolve; }) } as ReceiptWrites;
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={writes} />);
    await fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    const close = screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement;
    assert.equal(close.disabled, true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.keyDown(document, { key: 'Escape' });
    assert.equal(closed, 0, 'still open while saving');
    await act(async () => { finishBill('bill-1'); });
    await waitFor(() => assert.equal(closed, 1, 'closes once the save is done'));
  });

  test('a save that finishes after the dialog was closed does not close the next one', async () => {
    let finishBill: (id: string) => void = () => {};
    const writes = { ...stubWrites(calls), saveBill: () => new Promise<string>(resolve => { finishBill = resolve; }) } as ReceiptWrites;
    const first = render(<SnapReceiptDialog onClose={() => { closed++; }} writes={writes} />);
    await fillIn();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); });
    first.unmount(); // closed while saving; a new receipt may be open by now
    await act(async () => { finishBill('bill-late'); });
    assert.equal(closed, 0, 'the late save did not call onClose');
  });

  test('G-18: a receipt the person paid for themselves is a claim draft, not a vendor payable', async () => {
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    // only the photo, amount and date: no vendor is chosen, because the person paid
    const photo = new window.File([new Uint8Array([1, 2, 3])], 'IMG_0042.JPG', { type: 'image/jpeg' });
    await act(async () => { fireEvent.change(screen.getByTestId('snap-receipt-photo'), { target: { files: [photo] } }); });
    await screen.findByAltText('Snapped receipt');
    fireEvent.click(screen.getByRole('radio', { name: /I did, to be paid back/i }));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: inputMoney(4250) } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-11-12' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save claim draft' })); });
    await waitFor(() => assert.equal(closed, 1));
    assert.deepEqual(calls.map(([name]) => name), ['saveDocument', 'saveBill', 'linkDocument']);
    const bill = calls[1][1][0] as Record<string, unknown> & { metadata: Record<string, unknown> };
    assert.deepEqual([bill.status, bill.vendorId, bill.vendorName, bill.amountPaidCents], ['draft', undefined, undefined, 0]);
    assert.deepEqual(bill.metadata.expenseClaim, {
      state: 'draft', createdBy: 'test-user', createdAt: bill.metadata.expenseClaim && (bill.metadata.expenseClaim as { createdAt: string }).createdAt, receiptDocId: 'doc-1',
    });
    assert.equal((bill.metadata.expenseClaim as { createdAt: string }).createdAt.length > 0, true);
    assert.equal(bill.metadata.receiptDocId, 'doc-1');
    assert.deepEqual(calls[2][1], ['doc-1', { linkedCollection: 'bills', linkedId: 'bill-1', linkedLabel: 'Receipt claim (draft)' }]);
  });

  test('G-18: the business path still needs a vendor, and the claim path does not ask for one', async () => {
    render(<SnapReceiptDialog onClose={() => { closed++; }} writes={stubWrites(calls)} />);
    const photo = new window.File([new Uint8Array([1, 2, 3])], 'IMG_0042.JPG', { type: 'image/jpeg' });
    await act(async () => { fireEvent.change(screen.getByTestId('snap-receipt-photo'), { target: { files: [photo] } }); });
    await screen.findByAltText('Snapped receipt');
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: inputMoney(4250) } });
    assert.match(document.body.textContent || '', /Choose who the receipt is from/, 'a business receipt still names the vendor');
    fireEvent.click(screen.getByRole('radio', { name: /I did, to be paid back/i }));
    assert.doesNotMatch(document.body.textContent || '', /Choose who the receipt is from/);
  });
});
