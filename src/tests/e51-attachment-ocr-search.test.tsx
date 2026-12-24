/**
 * E-51: Attachment OCR text search across documents:
 *  - pure indexing & currency-aware minor-unit formatting (USD, ILS, JPY 0-decimal, KWD 3-decimal, no guessed currency)
 *  - real `document.save` command (`executeCommand` + `MemoryDb`) validation, non-clobbering metadata merge & RBAC
 *  - end-to-end `<Vault />` scan -> `document.save` -> unmount -> fresh reload -> search + failed-save error handling
 */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import type { Request } from 'express';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import Vault from '../components/forensics/Vault';
import {
  applyDocumentFilters,
  buildScannedOcrText,
  documentOcrMatchSnippet,
  documentSearchableText,
  extractEmbeddedDocumentText,
} from '../lib/documentLibrary';
import { executeCommand } from '../server/utils/commandExecutor';
import { AIBackendService } from '../server/services/aiBackendService';
import { documentSaveCommand, documentSaveInput } from '../server/commands/attachments';
import type { RequestUser } from '../server/auth/requestUser';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, type TestCounters } from './helpers/commandTestUtils';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import { forgetKeptLists } from '../lib/keptLists';

const realFetch = globalThis.fetch;

afterEach(async () => {
  cleanup(); forgetKeptLists();
  globalThis.fetch = realFetch;
  localStorage.clear();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

const b64 = (text: string, encoding: BufferEncoding = 'utf8') => Buffer.from(text, encoding).toString('base64');

describe('E-51: pure attachment & currency-aware OCR text search helpers', () => {
  test('extracts embedded UTF-8 text and uncompressed PDF text literals (Tj and TJ) in source order', () => {
    const txtUrl = `data:text/plain;base64,${b64('עוסק מורשה 515987654 · חשבונית \u200F40912')}`;
    assert.equal(extractEmbeddedDocumentText(txtUrl, 'text/plain'), 'עוסק מורשה 515987654 · חשבונית \u200F40912');

    const pdfContent = '%PDF-1.4\n1 0 obj << >> stream\nBT (Redwood ) Tj [(Paper )] TJ (Supply ) Tj [(SKU [A12] ) -12 (Hardware \\(Buffalo\\))] TJ ET\nendstream';
    const pdfUrl = `data:application/pdf;base64,${b64(pdfContent, 'latin1')}`;
    const extracted = extractEmbeddedDocumentText(pdfUrl, 'application/pdf');
    assert.equal(extracted, 'Redwood Paper Supply SKU [A12] Hardware (Buffalo)');
  });

  test('formats receipt totals strictly in explicit currency minor units (ILS/USD 2dp, JPY 0dp, KWD 3dp) and never guesses currency', () => {
    const jpyText = buildScannedOcrText({
      vendorName: 'Tokyo Station Supplies',
      date: '2026-11-16',
      currency: 'JPY',
      totalMinor: 4950,
      totalAmountCents: 495_000,
    });
    assert.match(jpyText, /\b4950\b/);
    assert.match(jpyText, /4,950/);
    assert.equal(jpyText.includes('49.50'), false, 'JPY 4950 minor units must never be divided by 100 into 49.50');

    const kwdText = buildScannedOcrText({
      vendorName: 'Kuwait Fiber Co',
      date: '2026-11-16',
      currency: 'KWD',
      totalMinor: 18_250,
      totalAmountCents: 1_825,
    });
    assert.match(kwdText, /\b18\.250\b/);
    assert.equal(kwdText.includes('182.50'), false, 'KWD 18250 fils must never be divided by 100 into 182.50');

    const ambiguousCurrencyText = buildScannedOcrText({
      vendorName: 'Corner Hardware',
      date: '2026-11-16',
      currency: 'USD',
      needsReview: ['currency'],
      totalMinor: 4950,
      totalAmountCents: 4950,
    });
    assert.equal(ambiguousCurrencyText, 'Corner Hardware · 2026-11-16', 'unclear/fallback currency is never guessed or formatted');

    const missingCurrencyText = buildScannedOcrText({
      vendorName: 'Unknown Symbol Cafe',
      totalAmountCents: 1250,
    });
    assert.equal(missingCurrencyText, 'Unknown Symbol Cafe');
  });

  test('buildScannedOcrText, applyDocumentFilters, and documentOcrMatchSnippet match English and Hebrew OCR text', () => {
    const ocrText = buildScannedOcrText({
      vendorName: 'אופיס פלוס ציוד משרדי בע"מ',
      documentNumber: 'INV-40912',
      date: '2026-11-16',
      currency: 'ILS',
      totalMinor: 53100,
      lines: [{ description: 'טונר שחור למדפסת לייזר', amountCents: 30000 }],
    });
    const docs = [
      { id: 'he-scan', name: 'scan-001.jpg', mimeType: 'image/jpeg', metadata: { ocrText } },
      {
        id: 'en-pdf',
        name: 'attachment.pdf',
        mimeType: 'application/pdf',
        fileUrl: `data:application/pdf;base64,${b64('%PDF-1.4\nBT (PO-77410 Cordless Drill Bit Set) Tj ET', 'latin1')}`,
      },
      { id: 'other', name: 'logo.png', mimeType: 'image/png' },
    ];

    assert.match(documentSearchableText(docs[0]), /טונר שחור למדפסת לייזר/);
    assert.match(ocrText, /531\.00/);
    assert.deepEqual(applyDocumentFilters(docs, { search: 'בעמ' }).rows.map(r => r.id), ['he-scan'], 'gershayim-insensitive match');
    assert.deepEqual(applyDocumentFilters(docs, { search: 'טונר שחור' }).rows.map(r => r.id), ['he-scan']);
    assert.deepEqual(applyDocumentFilters(docs, { search: 'PO-77410' }).rows.map(r => r.id), ['en-pdf']);
    assert.match(documentOcrMatchSnippet(docs[0], 'טונר שחור') || '', /טונר שחור/);
    assert.equal(documentOcrMatchSnippet(docs[2], 'PO-77410'), null);

    // Bidi control stripping + exact original-offset snippet mapping across heavy Hebrew niqqud
    const vocalizedDoc = {
      id: 'he-niqqud',
      name: 'vocalized.txt',
      metadata: { ocrText: `${'שָׁלוֹם '.repeat(30)}חשבונית \u200F40912 TARGET-99` },
    };
    assert.deepEqual(applyDocumentFilters([vocalizedDoc], { search: 'חשבונית 40912' }).rows.map(r => r.id), ['he-niqqud']);
    const mappedSnippet = documentOcrMatchSnippet(vocalizedDoc, 'TARGET-99') || '';
    assert.match(mappedSnippet, /TARGET-99/, 'snippet maps normalized match offset back to original vocalized text');
    assert.match(mappedSnippet, /שָׁלוֹם/, 'original vocalized display text is preserved');
  });
});

describe('E-51: real document.save command schema, metadata merge, and RBAC', () => {
  const ws = 'ws-e51';
  const bookkeeper: RequestUser = {
    uid: 'bookkeeper-1',
    email: 'book@example.test',
    aal: 'aal2',
    auth_time: Math.floor(Date.now() / 1000),
  };

  test('strictly rejects raw metadata keys while allowing bounded ocrText without clobbering existing metadata', async () => {
    assert.equal(documentSaveInput.safeParse({ id: 'doc-1', metadata: { ocrText: 'x' } }).success, false);
    assert.equal(documentSaveInput.safeParse({ id: 'doc-1', ocrText: 'x'.repeat(20_001) }).success, false);
    assert.equal(documentSaveInput.safeParse({ id: 'doc-1', ocrText: 'Receipt INV-77' }).success, true);

    const db = new MemoryDb();
    db.seed(`workspaces/${ws}`, {
      uid: owner.uid,
      members: [owner.uid, bookkeeper.uid],
      roles: { [bookkeeper.uid]: 'bookkeeper' },
      currency: 'USD',
    });
    db.seed('documents/doc-1', {
      workspaceId: ws,
      uid: owner.uid,
      name: 'receipt.png',
      fileUrl: 'https://example.test/receipt.png',
      mimeType: 'image/png',
      metadata: { auditChecksum: 'sha256-keep-me', source: 'mobile' },
    });

    const runSave = (input: Record<string, unknown>, actor: RequestUser) => {
      const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
      const req = fakeRequest(actor, { workspaceId: ws, input }) as Request;
      return executeCommand(req, captureResponse().response, { definition: documentSaveCommand, workspaceId: ws, input }, runnerDependencies(db, counters));
    };

    // Bookkeeper can populate initial OCR text on an un-scanned workspace document without clobbering sibling metadata
    const first = await runSave({ id: 'doc-1', ocrText: 'Tokyo Station Supplies · JPY · 4950' }, bookkeeper);
    assert.equal(first.ok, true);
    assert.deepEqual(db.read('documents/doc-1')?.metadata, {
      auditChecksum: 'sha256-keep-me',
      source: 'mobile',
      ocrText: 'Tokyo Station Supplies · JPY · 4950',
    });

    // Bookkeeper cannot overwrite another member's already-populated OCR text with different content
    const overwrite = await runSave({ id: 'doc-1', ocrText: 'Tampered OCR' }, bookkeeper);
    assert.equal(overwrite.ok, false);
    if (!overwrite.ok) assert.equal(overwrite.code, 'ROLE_REQUIRED');

    // Owner can re-scan/update OCR text while preserving sibling metadata
    const ownerUpdate = await runSave({ id: 'doc-1', ocrText: 'Tokyo Station Supplies · JPY · 4950 · ¥4,950' }, owner);
    assert.equal(ownerUpdate.ok, true);
    assert.deepEqual(db.read('documents/doc-1')?.metadata, {
      auditChecksum: 'sha256-keep-me',
      source: 'mobile',
      ocrText: 'Tokyo Station Supplies · JPY · 4950 · ¥4,950',
    });
  });
});

describe('E-51: <Vault /> scan -> real document.save -> reload round-trip and save-error surfacing', () => {
  const ws = 'component-workspace';
  const vaultOwner: RequestUser = {
    uid: 'test-user',
    email: 'owner@example.test',
    aal: 'aal2',
    auth_time: Math.floor(Date.now() / 1000),
  };

  function seedVaultDb() {
    const db = new MemoryDb();
    db.seed(`workspaces/${ws}`, { uid: vaultOwner.uid, members: [vaultOwner.uid], roles: {}, currency: 'USD' });
    db.seed('documents/doc-jpy', {
      workspaceId: ws,
      uid: vaultOwner.uid,
      name: 'tokyo-receipt.png',
      fileUrl: 'https://example.test/tokyo-receipt.png',
      mimeType: 'image/png',
      sizeBytes: 4096,
      createdAt: '2026-11-16T10:00:00.000Z',
      metadata: { keepExisting: 'yes' },
    });
    db.seed('documents/doc-kwd', {
      workspaceId: ws,
      uid: vaultOwner.uid,
      name: 'kuwait-receipt.png',
      fileUrl: 'https://example.test/kuwait-receipt.png',
      mimeType: 'image/png',
      sizeBytes: 4096,
      createdAt: '2026-11-17T10:00:00.000Z',
    });
    db.seed('documents/doc-pdf', {
      workspaceId: ws,
      uid: vaultOwner.uid,
      name: 'supplier-scan.pdf',
      fileUrl: `data:application/pdf;base64,${b64('%PDF-1.4\nBT (Redwood Paper Supply Order ORD-8810) Tj ET', 'latin1')}`,
      mimeType: 'application/pdf',
      sizeBytes: 9216,
      createdAt: '2026-11-18T09:00:00.000Z',
    });
    return db;
  }

  test('persists JPY and KWD OCR text through real AIBackendService + documentSaveCommand and finds them after unmount + reload', async (t) => {
    setComponentWorkspace('owner');
    const db = seedVaultDb();
    let nextReceiptCurrency: 'JPY' | 'KWD' = 'JPY';
    const oldModels = { simple: process.env.ASSISTANT_MODEL_SIMPLE, strong: process.env.ASSISTANT_MODEL_STRONG, ocr: process.env.ASSISTANT_MODEL_OCR };
    process.env.ASSISTANT_MODEL_SIMPLE = 'gemini-3.5-flash-lite';
    process.env.ASSISTANT_MODEL_STRONG = 'gemini-3.8-flash';
    process.env.ASSISTANT_MODEL_OCR = 'gemini-3.5-flash-lite';
    t.after(() => {
      for (const [key, value] of Object.entries({ ASSISTANT_MODEL_SIMPLE: oldModels.simple, ASSISTANT_MODEL_STRONG: oldModels.strong, ASSISTANT_MODEL_OCR: oldModels.ocr })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    });
    const aiTarget = AIBackendService as unknown as { getAiClient: () => unknown };
    const origGetAiClient = aiTarget.getAiClient;
    aiTarget.getAiClient = () => ({
      models: {
        generateContent: async () => ({
          text: JSON.stringify(nextReceiptCurrency === 'JPY'
            ? {
                vendorName: 'Tokyo Station Supplies',
                documentNumber: 'INV-8821',
                date: '2026-11-16',
                currency: 'JPY',
                total: '4950',
                tax: '0',
                lines: [{ description: 'Shinkansen Thermal Paper', amount: '4950' }],
                confidence: 96,
              }
            : {
                vendorName: 'Kuwait Fiber Co',
                documentNumber: 'KWD-3310',
                date: '2026-11-17',
                currency: 'KWD',
                total: '18.250',
                tax: '0.000',
                lines: [{ description: 'Dedicated Fiber Patch', amount: '18.250' }],
                confidence: 95,
              }),
        }),
      },
    });
    t.after(() => { aiTarget.getAiClient = origGetAiClient; });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const json = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

      if (url.startsWith('https://example.test/')) {
        return new Response(new Blob(['fake-image'], { type: 'image/png' }), { status: 200 });
      }
      if (url.includes('/rest/v1/documents') && method === 'GET') {
        const rows = ['doc-jpy', 'doc-kwd', 'doc-pdf']
          .map(id => ({ id, updated_at: '2026-11-18T10:00:00.000Z', data: db.read(`documents/${id}`) }))
          .filter(r => r.data);
        return json(rows);
      }
      if (url.includes('/api/ai/process') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as { task: string; payload: Record<string, unknown> };
        const result = await AIBackendService.processTask(body.task, body.payload);
        return json(result);
      }
      if (url.includes('/api/v1/commands/document.save') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}')) as { workspaceId: string; input: Record<string, unknown> };
        const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
        const req = fakeRequest(vaultOwner, body) as Request;
        const outcome = await executeCommand(req, captureResponse().response, {
          definition: documentSaveCommand,
          workspaceId: body.workspaceId,
          input: body.input,
        }, runnerDependencies(db, counters));
        if (!outcome.ok) return json({ status: 'error', code: outcome.code, message: outcome.message }, outcome.status);
        return json({ status: 'ok', command: 'document.save', data: outcome.data, replayed: false }, 200);
      }
      return json({});
    }) as typeof fetch;

    const firstMount = render(<Vault />);
    await waitFor(() => assert.ok(screen.getByText('tokyo-receipt.png')));

    // Scan JPY receipt -> executes real documentSaveCommand -> updates MemoryDb
    nextReceiptCurrency = 'JPY';
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open tokyo-receipt.png' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Deep OCR Scan/ })); });
    await waitFor(() => assert.ok( (db.read('documents/doc-jpy')?.metadata as Record<string, unknown>)?.ocrText ), { timeout: 4000 });
    assert.equal((db.read('documents/doc-jpy')?.metadata as Record<string, unknown>)?.keepExisting, 'yes');

    // Scan KWD receipt -> executes real documentSaveCommand -> updates MemoryDb
    nextReceiptCurrency = 'KWD';
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open kuwait-receipt.png' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Deep OCR Scan/ })); });
    await waitFor(() => assert.ok( (db.read('documents/doc-kwd')?.metadata as Record<string, unknown>)?.ocrText ), { timeout: 4000 });

    // Unmount completely and mount a fresh <Vault /> reading strictly from persisted DB rows
    firstMount.unmount();
    cleanup();

    // a scanned file is named in the list for preparing bills too, so the card is looked up by its button
    render(<Vault />);
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Open tokyo-receipt.png' })));
    const searchBox = screen.getByLabelText('Search documents by name, tag, or checksum');

    // JPY 4,950 / 4950 matches persisted OCR after reload; 49.50 never matches
    fireEvent.change(searchBox, { target: { value: '4,950' } });
    await waitFor(() => {
      assert.ok(screen.getByRole('button', { name: 'Open tokyo-receipt.png' }));
      assert.equal(screen.queryByRole('button', { name: 'Open kuwait-receipt.png' }), null);
    });
    assert.match(screen.getByTestId('vault-ocr-snippet').textContent || '', /4,950/);

    fireEvent.change(searchBox, { target: { value: '49.50' } });
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Open tokyo-receipt.png' }), null));

    // Scanned documentNumber (forwarded by parse-receipt) is also persisted and searchable after reload
    fireEvent.change(searchBox, { target: { value: 'INV-8821' } });
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Open tokyo-receipt.png' })));
    assert.match(screen.getByTestId('vault-ocr-snippet').textContent || '', /INV-8821/);

    // KWD 18.250 matches persisted OCR after reload; 182.50 never matches
    fireEvent.change(searchBox, { target: { value: '18.250' } });
    await waitFor(() => {
      assert.ok(screen.getByRole('button', { name: 'Open kuwait-receipt.png' }));
      assert.equal(screen.queryByRole('button', { name: 'Open tokyo-receipt.png' }), null);
    });
    assert.match(screen.getByTestId('vault-ocr-snippet').textContent || '', /18\.250/);

    fireEvent.change(searchBox, { target: { value: '182.50' } });
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Open kuwait-receipt.png' }), null));

    // Embedded PDF text also remains searchable
    fireEvent.change(searchBox, { target: { value: 'ORD-8810' } });
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Open supplier-scan.pdf' })));
  });

  test('surfaces toast.error, marks OCR unsaved, does not claim local persistence, and succeeds on Retry', async t => {
    const errorToast = t.mock.method(toast, 'error');
    setComponentWorkspace('owner');
    const db = seedVaultDb();
    let failSave = true;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const json = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
      if (url.startsWith('https://example.test/')) {
        return new Response(new Blob(['fake-image'], { type: 'image/png' }), { status: 200 });
      }
      if (url.includes('/rest/v1/documents') && method === 'GET') {
        return json([{ id: 'doc-jpy', updated_at: '2026-11-18T10:00:00.000Z', data: db.read('documents/doc-jpy') }]);
      }
      if (url.includes('/api/ai/process') && method === 'POST') {
        return json({
          status: 'draft',
          vendorName: 'Tokyo Station Supplies',
          date: '2026-11-16',
          currency: 'JPY',
          totalMinor: 4950,
          totalAmountCents: 495_000,
          lines: [],
        });
      }
      if (url.includes('/api/v1/commands/document.save') && method === 'POST') {
        if (failSave) return json({ status: 'error', message: 'Database write refused' }, 500);
        const body = JSON.parse(String(init?.body || '{}')) as { workspaceId: string; input: Record<string, unknown> };
        const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
        const req = fakeRequest(vaultOwner, body) as Request;
        const outcome = await executeCommand(req, captureResponse().response, {
          definition: documentSaveCommand,
          workspaceId: body.workspaceId,
          input: body.input,
        }, runnerDependencies(db, counters));
        if (!outcome.ok) return json({ status: 'error', code: outcome.code, message: outcome.message }, outcome.status);
        return json({ status: 'ok', command: 'document.save', data: outcome.data, replayed: false }, 200);
      }
      return json({});
    }) as typeof fetch;

    render(<Vault />);
    await waitFor(() => assert.ok(screen.getByText('tokyo-receipt.png')));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open tokyo-receipt.png' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Deep OCR Scan/ })); });

    await waitFor(() => {
      assert.ok(
        errorToast.mock.calls.some(call =>
          String(call.arguments[0]).includes('searchable OCR text could not be saved'),
        ),
      );
      assert.ok(screen.getByRole('button', { name: 'Retry saving OCR text' }));
    }, { timeout: 4000 });

    // Unsaved OCR text must NOT appear as persisted in search results (even including background cards behind dialog)
    const searchBox = screen.getByLabelText('Search documents by name, tag, or checksum', { selector: 'input' });
    fireEvent.change(searchBox, { target: { value: 'Tokyo Station Supplies' } });
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Open tokyo-receipt.png', hidden: true }), null));
    assert.equal(screen.queryByTestId('vault-ocr-snippet'), null);

    // Retry succeeds -> persists to DB and becomes searchable immediately
    failSave = false;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry saving OCR text' })); });
    await waitFor(() => {
      assert.equal(screen.queryByRole('button', { name: 'Retry saving OCR text' }), null);
      assert.ok(screen.getByRole('button', { name: 'Open tokyo-receipt.png', hidden: true }));
    }, { timeout: 4000 });
    assert.match(screen.getByTestId('vault-ocr-snippet').textContent || '', /Tokyo Station Supplies/);
  });
});
