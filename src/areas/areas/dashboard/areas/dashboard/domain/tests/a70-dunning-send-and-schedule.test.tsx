import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DunningLettersReportView from '../components/reporting/DunningLettersReportView';
import {
  dunningAmountText,
  dunningLetter,
  invoiceDunningLog,
  parseDunningSchedule,
} from '../lib/dunningLetters';
import { emailInvoice, EmailSendError } from '../server/services/documentEmailService';
import { runDunningReminders } from '../server/services/reminderService';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';
import { workspaceSettingsCommand, workspaceSettingsInput } from '../server/commands/workspaceSettingsPanel';
import { executeCommand } from '../server/utils/commandExecutor';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { getLocalDateISO } from '../lib/utils';
import { captureResponse, fakeRequest, MemoryDb, runnerDependencies } from './helpers/commandTestUtils';

const shift = (iso: string, days: number) =>
  new Date(new Date(`${iso}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);

describe('A-70: dunning letters server send, once-per-step log, and workspace schedule (USD, JPY, KWD, ILS)', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    setMailTransportForTests(null);
    globalThis.fetch = origFetch;
  });

  test('worked figures in USD (2 dec), JPY (0 dec), KWD (3 dec), and ILS (Hebrew RTL)', () => {
    assert.equal(dunningAmountText(120_000, 'USD'), '1,200.00 USD');
    assert.equal(dunningAmountText(15_800, 'JPY'), '15,800 JPY');
    assert.equal(dunningAmountText(42_375, 'KWD'), '42.375 KWD');
    assert.equal(dunningAmountText(59_000, 'ILS'), '590.00 ILS');

    const jpyLetter = dunningLetter({
      invoiceNumber: 'INV-JPY-1',
      customerName: 'Tokyo Retail KK',
      companyName: 'Sakura Co',
      dueDate: '2026-10-01',
      outstandingCents: 15_800,
      currency: 'JPY',
      daysOverdue: 25,
      step: 2,
      language: 'en',
    });
    assert.match(jpyLetter.body, /15,800 JPY/);
    assert.doesNotMatch(jpyLetter.body, /158\.00/);

    const kwdLetter = dunningLetter({
      invoiceNumber: 'INV-KWD-1',
      customerName: 'Gulf Trading WLL',
      companyName: 'Oasis Books',
      dueDate: '2026-09-01',
      outstandingCents: 42_375,
      currency: 'KWD',
      daysOverdue: 50,
      step: 3,
      language: 'en',
    });
    assert.match(kwdLetter.body, /42\.375 KWD/);
  });

  test('server emailInvoice(template="dunning") sends each step once, logs on invoice & emailEvents, and refuses duplicates', async () => {
    const outbox: MailMessage[] = [];
    setMailTransportForTests(async msg => {
      outbox.push(msg);
      return { delivered: true, provider: 'test', messageId: `msg_${outbox.length}` };
    });

    const db = new MemoryDb();
    const today = getLocalDateISO();
    await db.collection('workspaces').doc('ws_dun').set({
      id: 'ws_dun',
      uid: 'u_owner',
      name: 'Harbor Books',
      currency: 'JPY',
      timezone: 'UTC',
      members: ['u_owner', 'u_viewer'],
      roles: { u_owner: 'owner', u_viewer: 'viewer' },
      reminderSettings: {
        enabled: false,
        daysAfterDue: [3, 14, 30],
        dunningSchedule: [
          { step: 1, fromDaysOverdue: 5 },
          { step: 2, fromDaysOverdue: 15 },
          { step: 3, fromDaysOverdue: 30 },
        ],
      },
    });
    await db.collection('customers').doc('c_jpy').set({
      id: 'c_jpy',
      workspaceId: 'ws_dun',
      name: 'Kyoto Craft',
      email: 'ap@kyoto.example',
    });
    await db.collection('invoices').doc('inv_jpy').set({
      id: 'inv_jpy',
      workspaceId: 'ws_dun',
      customerId: 'c_jpy',
      customerName: 'Kyoto Craft',
      number: 'INV-88',
      amountCents: 25_000,
      amountPaidCents: 5_000,
      currency: 'JPY',
      status: 'sent',
      date: shift(today, -20),
      dueDate: shift(today, -8), // 8 days overdue -> Step 1 on 5/15/30 schedule; ¥20,000 open
    });

    // Viewer refused with 403
    await assert.rejects(
      () => emailInvoice(db as never, {
        workspaceId: 'ws_dun',
        uid: 'u_viewer',
        invoiceId: 'inv_jpy',
        template: 'dunning',
        baseUrl: 'https://app.ledgerflow.test',
      }),
      (err: unknown) => err instanceof EmailSendError && err.status === 403,
    );

    // Owner sends Step 1
    const first = await emailInvoice(db as never, {
      workspaceId: 'ws_dun',
      uid: 'u_owner',
      invoiceId: 'inv_jpy',
      template: 'dunning',
      baseUrl: 'https://app.ledgerflow.test',
    });
    assert.equal(first.dunningStep, 1);
    assert.equal(outbox.length, 1);
    assert.match(outbox[0].subject, /Friendly reminder: invoice INV-88/);
    assert.match(outbox[0].text || '', /20,000 JPY/);

    // Re-sending while still at Step 1 is refused (409)
    await assert.rejects(
      () => emailInvoice(db as never, {
        workspaceId: 'ws_dun',
        uid: 'u_owner',
        invoiceId: 'inv_jpy',
        template: 'dunning',
        baseUrl: 'https://app.ledgerflow.test',
      }),
      (err: unknown) => err instanceof EmailSendError && err.status === 409 && /sent only once/.test(err.message),
    );
    assert.equal(outbox.length, 1);

    // Advance invoice age to 18 days overdue -> Step 2 is now due and sends in Hebrew RTL
    await db.collection('invoices').doc('inv_jpy').update({ dueDate: shift(today, -18) });
    const second = await emailInvoice(db as never, {
      workspaceId: 'ws_dun',
      uid: 'u_owner',
      invoiceId: 'inv_jpy',
      template: 'dunning',
      language: 'he',
      baseUrl: 'https://app.ledgerflow.test',
    });
    assert.equal(second.dunningStep, 2);
    assert.equal(outbox.length, 2);
    assert.match(outbox[1].subject, /תזכורת שנייה: חשבונית INV-88/);
    assert.match(outbox[1].html || '', /dir="rtl"/);

    const savedInv = (await db.collection('invoices').doc('inv_jpy').get()).data()!;
    const log = invoiceDunningLog({ id: 'inv_jpy', metadata: savedInv.metadata as Record<string, unknown> });
    assert.deepEqual(log.map(e => e.step), [1, 2]);
  });

  test('workspace.settings validates dunningSchedule, preserves sibling reminderSettings, and runDunningReminders sends once', async () => {
    const outbox: MailMessage[] = [];
    setMailTransportForTests(async msg => {
      outbox.push(msg);
      return { delivered: true, provider: 'test', messageId: `auto_${outbox.length}` };
    });

    const db = new MemoryDb();
    const today = getLocalDateISO();
    await db.collection('workspaces').doc('ws_auto').set({
      id: 'ws_auto',
      uid: 'u_owner',
      name: 'Oasis KWD',
      currency: 'KWD',
      timezone: 'UTC',
      members: ['u_owner'],
      roles: { u_owner: 'owner' },
      reminderSettings: { enabled: true, daysAfterDue: [3, 14], thankYou: true },
    });
    await db.collection('customers').doc('c_kwd').set({
      id: 'c_kwd',
      workspaceId: 'ws_auto',
      name: 'Kuwait Client',
      email: 'finance@kuwait.example',
    });
    await db.collection('invoices').doc('inv_kwd').set({
      id: 'inv_kwd',
      workspaceId: 'ws_auto',
      customerId: 'c_kwd',
      customerName: 'Kuwait Client',
      number: 'INV-KWD-9',
      amountCents: 12_500, // 12.500 KWD
      amountPaidCents: 0,
      currency: 'KWD',
      status: 'sent',
      date: shift(today, -60),
      dueDate: shift(today, -46),
    });

    // Invalid schedule (step 2 <= step 1) refused with 400
    assert.ok(parseDunningSchedule([10, 5, 20]).problem);
    const wsOwner = { uid: 'u_owner', email: 'owner@oasis.test', aal: 'aal2' as const, auth_time: Math.floor(Date.now() / 1000) };
    const badInput = workspaceSettingsInput.parse({
      reminderSettings: {
        dunningSchedule: [
          { step: 1, fromDaysOverdue: 10 },
          { step: 2, fromDaysOverdue: 5 },
          { step: 3, fromDaysOverdue: 20 },
        ],
      },
    });
    const badRes = captureResponse();
    const bad = await executeCommand(
      fakeRequest(wsOwner, { workspaceId: 'ws_auto', input: badInput }),
      badRes.response,
      { definition: workspaceSettingsCommand, workspaceId: 'ws_auto', input: badInput },
      runnerDependencies(db),
    );
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.status, 400);

    // Valid schedule merges cleanly without wiping thankYou / daysAfterDue
    const goodInput = workspaceSettingsInput.parse({
      reminderSettings: {
        dunningSchedule: [
          { step: 1, fromDaysOverdue: 7 },
          { step: 2, fromDaysOverdue: 21 },
          { step: 3, fromDaysOverdue: 45 },
        ],
        dunningEnabled: true,
      },
    });
    const goodRes = captureResponse();
    const good = await executeCommand(
      fakeRequest(wsOwner, { workspaceId: 'ws_auto', input: goodInput }),
      goodRes.response,
      { definition: workspaceSettingsCommand, workspaceId: 'ws_auto', input: goodInput },
      runnerDependencies(db),
    );
    assert.equal(good.ok, true);
    const wsAfter = (await db.collection('workspaces').doc('ws_auto').get()).data()!;
    const rs = wsAfter.reminderSettings as Record<string, unknown>;
    assert.equal(rs.thankYou, true);
    assert.deepEqual(rs.daysAfterDue, [3, 14]);
    assert.equal(rs.dunningEnabled, true);

    const run1 = await runDunningReminders(db as never, new Date(), 'https://app.ledgerflow.test');
    assert.deepEqual(run1, { sent: 1, failed: 0 });
    assert.match(outbox[0].text || '', /12\.500 KWD/);

    const run2 = await runDunningReminders(db as never, new Date(), 'https://app.ledgerflow.test');
    assert.deepEqual(run2, { sent: 0, failed: 0 }, 'step 3 already sent; second daily run sends zero');
  });

  test('DunningLettersReportView saves custom schedule and sends step email in a live workspace', async () => {
    const today = getLocalDateISO();
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method: init?.method || 'GET', body });
      if (url.includes('/commands/workspace.settings')) {
        return new Response(JSON.stringify({ workspaceId: 'ws_ui', changed: ['reminderSettings'], updatedAt: today }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/emails/invoices/inv_1')) {
        return new Response(JSON.stringify({
          status: 'success',
          to: 'ap@acme.example',
          dunningStep: 2,
          dunningLog: [{ invoiceId: 'inv_1', step: 2, sentAt: `${today}T10:00:00Z`, channel: 'email', recipient: 'ap@acme.example', language: 'en' }],
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    useAuthStore.setState({
      isGuest: false,
      user: { uid: 'u_owner', email: 'owner@acme.example' } as never,
      currentWorkspaceId: 'ws_ui',
      workspaces: [{
        id: 'ws_ui',
        uid: 'u_owner',
        name: 'Acme Books',
        currency: 'USD',
        members: ['u_owner'],
        roles: { u_owner: 'owner' },
      }] as never,
    });
    useDataNeedsStore.setState({ failed: {} as never });
    useLedgerStore.setState({
      customers: [{ id: 'c_1', workspaceId: 'ws_ui', name: 'Beta Corp', email: 'ap@acme.example' }] as never,
      invoices: [{
        id: 'inv_1',
        workspaceId: 'ws_ui',
        customerId: 'c_1',
        customerName: 'Beta Corp',
        number: 'INV-201',
        amountCents: 125_000,
        amountPaidCents: 0,
        currency: 'USD',
        status: 'sent',
        date: shift(today, -30),
        dueDate: shift(today, -22),
      }] as never,
      truncatedCollections: {} as never,
    });

    render(<DunningLettersReportView />);
    fireEvent.change(screen.getByLabelText('Step 1 from days overdue'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/workspace.settings'))));

    fireEvent.click(screen.getByRole('button', { name: 'Send step 2 email' }));
    await waitFor(() => assert.ok(calls.some(c => c.url.includes('/emails/invoices/inv_1'))));
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Send step 2 email' }), null, 'step 2 is no longer due after send'));
  });
});

test('dunning claims survive concurrent manual/cron sends and provider-acceptance bookkeeping failures (JPY/KWD)', async () => {
  class DeliveryDb extends MemoryDb {
    private tail: Promise<unknown> = Promise.resolve();
    failDeliveryLog = false;
    failInvoiceLog = false;
    override runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> {
      // the invoice's own note of the sending is written in a transaction: the fault is met there too
      const next = this.tail.then(() => super.runTransaction((tx => handler(new Proxy(tx as object, { get: (target, name) => {
        const own = Reflect.get(target, name);
        if (typeof own !== 'function') return own;
        return (ref: { path?: string }, ...rest: unknown[]) => {
          if (name === 'update' && this.failInvoiceLog && ref?.path === 'invoices/inv') { this.failInvoiceLog = false; throw new Error('Invoice metadata persistence unavailable'); }
          return own.call(target, ref, ...rest);
        };
      } }) as never)) as typeof handler));
      this.tail = next.catch(() => undefined);
      return next as Promise<T>;
    }
    override recordDirectWrite(write: Parameters<MemoryDb['recordDirectWrite']>[0]) {
      if (this.failDeliveryLog && write.path.startsWith('emailEvents/') && write.data?.event === 'sent') {
        this.failDeliveryLog = false;
        throw new Error('Acknowledgement persistence unavailable');
      }
      if (this.failInvoiceLog && write.path === 'invoices/inv') {
        this.failInvoiceLog = false;
        throw new Error('Invoice metadata persistence unavailable');
      }
      return super.recordDirectWrite(write);
    }
  }
  const { reconcileDunning } = await import('../server/services/documentEmailService');
  try {
    for (const [currency, amountCents] of [['JPY', 20000], ['KWD', 42375]] as const) {
      const db = new DeliveryDb();
      db.seed('workspaces/ws', { uid: 'owner', members: ['owner', 'viewer'], roles: { owner: 'owner', viewer: 'viewer' }, currency,
        reminderSettings: { dunningSchedule: [{ step: 1, fromDaysOverdue: 5 }, { step: 2, fromDaysOverdue: 15 }, { step: 3, fromDaysOverdue: 30 }] } });
      db.seed('customers/c', { workspaceId: 'ws', name: 'Buyer', email: 'buyer@example.test' });
      db.seed('invoices/inv', { id: 'inv', workspaceId: 'ws', customerId: 'c', status: 'sent', currency, amountCents,
        date: shift(getLocalDateISO(), -20), dueDate: shift(getLocalDateISO(), -8) });
      const outbox: MailMessage[] = [];
      setMailTransportForTests(async msg => { outbox.push(msg); return { delivered: true, provider: 'test', messageId: 'accepted-1' }; });
      db.failDeliveryLog = true;
      const send = (system = false) => emailInvoice(db as never, { workspaceId: 'ws', invoiceId: 'inv', uid: 'owner', template: 'dunning', baseUrl: 'https://app.example.test', system });
      const both = await Promise.allSettled([send(), send(true)]);
      assert.equal(outbox.length, 1, 'one provider call, even though both callers fail/receive ambiguity');
      assert.equal(both.filter(x => x.status === 'rejected').length, 2);
      const claim = db.entries('emailEvents')[0];
      assert.equal(claim.data.event, 'pending', 'accepted but unrecorded outcome is not automatically retried');
      assert.match(outbox[0].idempotencyKey || '', /^dunning-[a-f0-9]{64}-1$/);
      await assert.rejects(send, /already claimed/);
      assert.equal(outbox.length, 1);
      await assert.rejects(() => reconcileDunning(db as never, 'ws', 'viewer', claim.id, true, 'Provider shows acceptance'), /Only an owner/);
      await assert.rejects(() => reconcileDunning(db as never, 'ws', 'owner', claim.id, true, 'Provider shows acceptance'), /15 minutes/);
      for (const timestamp of [undefined, 'not-a-date', new Date(Date.now() + 60_000).toISOString()]) {
        db.seed(`emailEvents/${claim.id}`, { ...claim.data, timestamp });
        await assert.rejects(() => reconcileDunning(db as never, 'ws', 'owner', claim.id, false, 'Provider checked'), /15 minutes/);
        assert.equal(db.read(`emailEvents/${claim.id}`)?.event, 'pending', 'missing/invalid/future age must fail closed');
      }
      db.seed(`emailEvents/${claim.id}`, { ...claim.data, timestamp: new Date(Date.now() - 16 * 60000).toISOString() });
      await reconcileDunning(db as never, 'ws', 'owner', claim.id, true, 'Provider confirms accepted-1; no resend');
      await assert.rejects(send, /No new dunning step/);
      assert.equal(outbox.length, 1);
      assert.equal(db.read(`emailEvents/${claim.id}`)?.reconciledBy, 'owner');
      // A sent claim is authoritative even if the invoice's human-readable metadata update fails.
      const invoice = db.read('invoices/inv')!;
      db.seed('invoices/inv', { ...invoice, dueDate: shift(getLocalDateISO(), -20) });
      db.failInvoiceLog = true;
      await assert.rejects(send, /Invoice metadata persistence unavailable/);
      assert.equal(outbox.length, 2);
      await assert.rejects(send, /No new dunning step/);
      assert.equal(outbox.length, 2);
      // Explicitly verified NON-delivery can release only that claim, with a new provider attempt key.
      const next = db.entries('emailEvents').find(x => x.data.dunningStep === 2)!;
      db.seed(`emailEvents/${next.id}`, { ...next.data, event: 'ambiguous', timestamp: new Date(Date.now() - 16 * 60000).toISOString() });
      await reconcileDunning(db as never, 'ws', 'owner', next.id, false, 'Provider search confirms no delivery for this attempt');
      await send();
      assert.equal(outbox.length, 3);
      assert.match(outbox[2].idempotencyKey!, /-2$/);
    }
  } finally {
    setMailTransportForTests(null);
  }
});

test('dunning refuses a changed invoice snapshot before contacting the provider (JPY/KWD)', async () => {
  try {
    for (const currency of ['JPY', 'KWD']) {
      const db = new MemoryDb();
      db.seed('workspaces/ws', { uid: 'owner', currency });
      db.seed('customers/c', { workspaceId: 'ws', name: 'Original buyer', email: 'buyer@example.test' });
      db.seed('invoices/inv', { workspaceId: 'ws', customerId: 'c', status: 'sent', currency, amountCents: 11000,
        date: shift(getLocalDateISO(), -20), dueDate: shift(getLocalDateISO(), -8) });
      const original = db.runTransaction.bind(db);
      db.runTransaction = handler => {
        // The total and due date are unchanged: checking only those misses a different buyer/currency.
        db.seed('invoices/inv', { ...db.read('invoices/inv')!, customerId: 'different-buyer' });
        return original(handler);
      };
      const outbox: MailMessage[] = [];
      setMailTransportForTests(async message => { outbox.push(message); return { delivered: true, provider: 'test' }; });
      await assert.rejects(() => emailInvoice(db as never, { workspaceId: 'ws', invoiceId: 'inv', uid: 'owner',
        template: 'dunning', baseUrl: 'https://app.example.test' }), /no longer eligible/);
      assert.equal(outbox.length, 0);
      assert.equal(db.entries('emailEvents').length, 0);
    }
  } finally { setMailTransportForTests(null); }
});
