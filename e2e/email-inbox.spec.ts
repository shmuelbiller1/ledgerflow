import { test, expect } from '@playwright/test';
import { openFixture, seedAndRender, stubApi, type MountOptions } from './helpers/browserMount';

/**
 * K-35 browser journey for the 'email-inbox' screen (fake mail only): a conversation carrying a fake PDF arrives, a person reads it
 * (bank-details warning visible, formatted view sandboxed), makes a draft bill from the kept file, and
 * replies — all at phone width. The inbox API and the two commands are stubbed at the request boundary;
 * the real-database half of the same journey is `src/tests/email-inbox-postgres.test.ts`.
 */
test('email inbox: see the fake PDF email, make a draft bill from it, and reply', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const conversation = {
    id: 'conv-1', subject: 'Bill for services', snippet: 'Bill attached.',
    lastFrom: 'ap@supplier.example.test', lastMessageAt: '2026-12-20T09:00:00.000Z',
    linkedCustomerId: null, linkedVendorId: null, linkedInvoiceId: null, linkedBillId: null,
  };
  const message = {
    id: 'msg-1', direction: 'in',
    from: { address: 'ap@supplier.example.test', name: 'Supplier' },
    to: ['billing42@inbox.example.test'],
    subject: 'Bill for services',
    textBody: 'Bill attached. Please note our new bank details for payment.',
    htmlBody: '<p>Bill attached.</p>',
    receivedAt: '2026-12-20T09:00:00.000Z',
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    warnings: ['bank_details_mentioned'],
    attachments: [{
      id: 'att-1', filename: 'bill.pdf', mimeType: 'application/pdf', sizeBytes: 2048,
      status: 'saved', documentId: 'doc-1',
    }],
  };

  const options: MountOptions = {
    title: 'Email inbox',
    screen: '/src/areas/email/ui/EmailInboxView.tsx',
    workspace: { id: 'inbox-browser', name: 'Browser books', currency: 'USD' },
    collections: {
      vendors: [{ id: 'vendor-1', name: 'North Paper', currency: 'EUR' }],
      customers: [{ id: 'cust-1', name: 'Fake Customer' }],
      invoices: [{ id: 'inv-1', number: 'INV-1', customerName: 'Fake Customer' }],
      bills: [],
    },
    loaded: {},
    requests: [],
    api: ({ url, method }) => {
      if (url.includes('/commands/bill.create')) return { status: 'success', data: { documentId: 'bill-1' } };
      if (url.includes('/commands/document.save')) return { status: 'success', data: { id: 'doc-1', created: false } };
      if (url.includes('/email-inbox/address')) {
        return {
          status: 'success',
          configuration: { domain: true, webhookSecret: true, sending: true },
          address: 'billing42@inbox.example.test', localPart: 'billing42', enabled: true,
        };
      }
      if (url.includes('/conversations/conv-1/links')) return { status: 'success', conversation };
      if (url.includes('/email-inbox/conversations/conv-1') && method === 'GET') {
        return { status: 'success', conversation, messages: [message] };
      }
      if (url.includes('/email-inbox/conversations/conv-1/reply')) {
        return { status: 'success', message: { ...message, id: 'msg-2', direction: 'out' } };
      }
      if (url.includes('/email-inbox/messages/msg-1/html')) {
        return {
          status: 'success',
          html: `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head><body><p>Bill attached.</p></body></html>`,
        };
      }
      if (url.includes('/email-inbox/conversations')) return { status: 'success', conversations: [conversation] };
      return { status: 'success' };
    },
  };

  const errors = await openFixture(page, 'fixture-email-inbox', options.title);
  await stubApi(page, options);
  await seedAndRender(page, options, { uid: 'inbox-owner', email: 'owner@example.test', displayName: 'Owner' });
  await page.route('**/rest/v1/documents**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    json: {
      id: 'doc-1',
      updated_at: '2026-12-20T09:00:00.000Z',
      data: {
        workspaceId: 'inbox-browser', uid: 'inbox-owner',
        name: 'bill.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0=', mimeType: 'application/pdf',
        createdAt: '2026-12-20T09:00:00.000Z',
      },
    },
  }));

  await expect(page.getByText('billing42@inbox.example.test')).toBeVisible();
  await page.getByRole('button', { name: /Bill for services/ }).first().click();

  // On a phone the open thread covers the list; one tap must bring the list back.
  await page.getByRole('button', { name: 'Back to conversations' }).click();
  await expect(page.getByRole('button', { name: /Bill for services/ }).first()).toBeVisible();
  await page.getByRole('button', { name: /Bill for services/ }).first().click();

  await expect(page.getByText(/bank details/i).first()).toBeVisible();
  await expect(page.getByText('bill.pdf')).toBeVisible();
  await expect(page.getByText(/Kept in Documents/)).toBeVisible();
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(pageWidth).toBeLessThanOrEqual(390);

  await page.getByRole('button', { name: 'Formatted' }).click();
  const frame = page.locator('iframe');
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute('sandbox', '');
  await expect(page.getByText(/Pictures are blocked/)).toBeVisible();

  // Rapid show-then-hide: the slower images-enabled answer must never overwrite the newer hidden
  // state (the screen would say pictures are blocked while the frame fetches them openly).
  await page.route('**/messages/*/html**', async route => {
    const withImages = route.request().url().includes('images=1');
    if (withImages) await new Promise(resolve => setTimeout(resolve, 1_200));
    await route.fulfill({
      status: 200, contentType: 'application/json',
      json: { status: 'success', html: withImages ? '<p><img src="https://tracker.example.test/p.png"></p>' : '<p><img data-lf-src="kept"></p>' },
    });
  });
  await page.getByRole('button', { name: /Show pictures/i }).click();
  await page.getByRole('button', { name: /Hide pictures/i }).click();
  await expect(page.getByText(/Pictures are blocked/)).toBeVisible();
  await page.waitForTimeout(1_500); // the slow images-enabled answer lands by now — discarded
  expect(await page.locator('iframe').getAttribute('srcdoc') ?? '').not.toContain('tracker.example.test');
  await expect(page.getByText(/Pictures are blocked/)).toBeVisible();

  // Saving unrelated metadata refreshes the thread behind the scenes; the reply being written
  // must still be there afterwards, untouched.
  await page.getByPlaceholder('Write your reply…').fill('Draft in progress');
  const detailGets = () => (options.requests ?? []).filter(req => req.url.includes('/email-inbox/conversations/conv-1') && req.method === 'GET').length;
  const getsBefore = detailGets();
  await page.getByRole('button', { name: 'Save links' }).click();
  await expect.poll(() => detailGets()).toBeGreaterThan(getsBefore);
  await expect(page.getByPlaceholder('Write your reply…')).toHaveValue('Draft in progress');

  // A supplier with its own currency starts the draft in that currency — visibly, before any amount
  // is typed (these books are USD; an EUR amount saved as USD would misstate the bill).
  const draftForm = page.locator('xpath=//button[contains(normalize-space(.), "Make draft bill")]/ancestor::span[1]');
  await draftForm.getByLabel(/Vendor/).selectOption('vendor-1');
  await expect(draftForm.getByLabel(/Currency/)).toHaveValue('EUR');

  // A mistyped amount is refused in place: no bill is created behind the error.
  await page.getByLabel(/Amount/).fill('not-a-number');
  await page.getByRole('button', { name: 'Make draft bill' }).click();
  await expect(page.getByText(/valid amount/i)).toBeVisible();
  expect((options.requests ?? []).some(req => req.url.includes('/commands/bill.create'))).toBe(false);

  await page.getByLabel(/Amount/).fill('42.50');
  let createdBillCurrency: string | undefined;
  let operationKeyLength = 0;
  await page.route('**/commands/bill.create**', async route => {
    createdBillCurrency = (route.request().postData() ?? '').match(/"currency"\s*:\s*"([A-Z]{3})"/)?.[1];
    operationKeyLength = (route.request().headers()['idempotency-key'] ?? '').length;
    await new Promise(resolve => setTimeout(resolve, 900));
    await route.fulfill({ status: 200, contentType: 'application/json', json: { status: 'success', data: { documentId: 'bill-1' } } });
  });
  await page.getByRole('button', { name: 'Make draft bill' }).click();
  await expect(page.getByLabel(/Amount/)).toBeDisabled();
  await expect(page.getByText(/Draft bill made/)).toBeVisible();
  expect(createdBillCurrency, 'the draft bill was made in the supplier currency').toBe('EUR');
  expect(operationKeyLength, 'operation key fits the 128-character cap').toBeGreaterThan(0);
  expect(operationKeyLength).toBeLessThanOrEqual(128);

  await page.getByPlaceholder('Write your reply…').fill('Received, thank you.');
  await page.getByRole('button', { name: 'Send reply' }).click();
  await expect(page.getByText('Reply sent.')).toBeVisible();
  const replyCall = (options.requests ?? []).find(req => req.url.includes('/conversations/conv-1/reply'));
  expect(replyCall?.method).toBe('POST');

  expect(errors.filter(error => !error.includes('favicon'))).toEqual([]);
});

test('email inbox: suspicious mail stands apart, names the pretence plainly, and its file is fetched only when asked', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });

  let fetched = false;
  const conversation = {
    id: 'conv-9', subject: 'Urgent: change our bank account', snippet: 'Please pay to the new account.',
    lastFrom: 'Boss <boss@lookalike.example.test>', lastMessageAt: '2026-12-20T10:00:00.000Z', suspicious: true,
    linkedCustomerId: null, linkedVendorId: null, linkedInvoiceId: null, linkedBillId: null,
  };
  const heldAttachment = {
    id: 'att-9', filename: 'invoice.pdf', mimeType: 'application/pdf', sizeBytes: 4096,
    status: 'not_fetched', refusal: 'not_fetched',
  };
  const message = {
    id: 'msg-9', direction: 'in',
    from: { address: 'boss@lookalike.example.test', name: 'Boss' },
    to: ['billing42@inbox.example.test'],
    subject: 'Urgent: change our bank account',
    textBody: 'Please pay to the new account. Invoice attached.',
    htmlBody: '<p>Please pay to the new account.</p>',
    receivedAt: '2026-12-20T10:00:00.000Z',
    auth: { spf: 'fail', dkim: 'fail', dmarc: 'fail' },
    warnings: ['sender_impostor', 'sender_auth_failed'],
    attachments: [heldAttachment],
  };

  const options: MountOptions = {
    title: 'Email inbox',
    screen: '/src/areas/email/ui/EmailInboxView.tsx',
    workspace: { id: 'inbox-browser', name: 'Browser books', currency: 'USD' },
    collections: { vendors: [{ id: 'vendor-1', name: 'North Paper' }], customers: [], invoices: [], bills: [] },
    loaded: {},
    requests: [],
    api: ({ url, method }) => {
      if (url.includes('/email-inbox/address')) {
        return {
          status: 'success',
          configuration: { domain: true, webhookSecret: true, sending: true },
          address: 'billing42@inbox.example.test', localPart: 'billing42', enabled: true,
        };
      }
      if (url.includes('/email-inbox/conversations/conv-9') && method === 'GET') {
        return {
          status: 'success', conversation,
          messages: [{ ...message, attachments: [fetched ? { ...heldAttachment, status: 'saved', documentId: 'doc-9' } : heldAttachment] }],
        };
      }
      if (url.includes('/email-inbox/messages/msg-9/attachments/att-9/refetch')) {
        fetched = true;
        return { status: 'success', attachment: { ...heldAttachment, status: 'saved', documentId: 'doc-9' } };
      }
      if (url.includes('/email-inbox/conversations')) return { status: 'success', conversations: [conversation] };
      return { status: 'success' };
    },
  };

  const errors = await openFixture(page, 'fixture-email-inbox', options.title);
  await stubApi(page, options);
  await seedAndRender(page, options, { uid: 'inbox-owner', email: 'owner@example.test', displayName: 'Owner' });

  await expect(page.getByText('Suspicious')).toBeVisible();
  await page.getByRole('button', { name: /Urgent: change our bank account/ }).first().click();

  await expect(page.getByText('This says it is from you, but it is not.')).toBeVisible();
  await expect(page.getByText('invoice.pdf')).toBeVisible();
  await expect(page.getByText(/Kept in Documents/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Make draft bill' })).toHaveCount(0, { timeout: 2_000 });

  await page.getByRole('button', { name: 'Fetch this file' }).click();
  await expect(page.getByText(/Kept in Documents/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make draft bill' })).toHaveCount(0, { timeout: 2_000 });
  const refetchCall = (options.requests ?? []).find(req => req.url.includes('/attachments/att-9/refetch'));
  expect(refetchCall?.method).toBe('POST');

  expect(errors.filter(error => !error.includes('favicon'))).toEqual([]);
});
