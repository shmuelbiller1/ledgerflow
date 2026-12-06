/**
 * E-51: Attachment OCR text search across documents (pure indexing + <Vault /> UI).
 */
import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Vault from '../components/forensics/Vault';
import {
  applyDocumentFilters,
  buildScannedOcrText,
  documentOcrMatchSnippet,
  documentSearchableText,
  extractEmbeddedDocumentText,
} from '../lib/documentLibrary';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

const realFetch = globalThis.fetch;

afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  localStorage.clear();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

const b64 = (text: string, encoding: BufferEncoding = 'utf8') => Buffer.from(text, encoding).toString('base64');

describe('E-51: pure attachment & OCR text search helpers', () => {
  test('extracts embedded UTF-8 text and uncompressed PDF text literals (Tj and TJ)', () => {
    const txtUrl = `data:text/plain;base64,${b64('עוסק מורשה 515987654 · חשבונית מס 40912')}`;
    assert.equal(extractEmbeddedDocumentText(txtUrl, 'text/plain'), 'עוסק מורשה 515987654 · חשבונית מס 40912');

    const pdfContent = '%PDF-1.4\n1 0 obj << >> stream\nBT (Invoice INV-9042) Tj [(Lakeside ) -12 (Hardware \\(Buffalo\\))] TJ ET\nendstream';
    const pdfUrl = `data:application/pdf;base64,${b64(pdfContent, 'latin1')}`;
    const extracted = extractEmbeddedDocumentText(pdfUrl, 'application/pdf');
    assert.match(extracted, /Invoice INV-9042/);
    assert.match(extracted, /Lakeside Hardware \(Buffalo\)/);
  });

  test('buildScannedOcrText, applyDocumentFilters, and documentOcrMatchSnippet match English and Hebrew OCR text', () => {
    const ocrText = buildScannedOcrText({
      vendorName: 'אופיס פלוס ציוד משרדי בע"מ',
      documentNumber: 'INV-40912',
      date: '2026-11-16',
      currency: 'ILS',
      totalAmountCents: 53100,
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
    assert.deepEqual(applyDocumentFilters(docs, { search: 'בעמ' }).rows.map(r => r.id), ['he-scan'], 'gershayim-insensitive match');
    assert.deepEqual(applyDocumentFilters(docs, { search: 'טונר שחור' }).rows.map(r => r.id), ['he-scan']);
    assert.deepEqual(applyDocumentFilters(docs, { search: 'PO-77410' }).rows.map(r => r.id), ['en-pdf']);
    assert.match(documentOcrMatchSnippet(docs[0], 'טונר שחור') || '', /טונר שחור/);
    assert.equal(documentOcrMatchSnippet(docs[2], 'PO-77410'), null);
  });
});

describe('E-51: <Vault /> OCR text search across workspace attachments', () => {
  test('searches OCR metadata and embedded PDF text and renders matching OCR snippets', async () => {
    setComponentWorkspace('owner');
    const rows = [
      {
        id: 'doc-he-ocr',
        updated_at: '2026-11-16T10:00:00.000Z',
        data: {
          workspaceId: 'component-workspace',
          uid: 'test-user',
          name: 'img_20261116.jpg',
          fileUrl: 'data:image/jpeg;base64,/9j/4AAQ',
          mimeType: 'image/jpeg',
          sizeBytes: 18432,
          createdAt: '2026-11-16T10:00:00.000Z',
          linkedCollection: 'bills',
          linkedId: 'b-19',
          linkedLabel: 'Bill 40912',
          metadata: { ocrText: 'אופיס פלוס בע"מ · עוסק מורשה 515987654 · טונר שחור למדפסת · 531.00 ILS' },
        },
      },
      {
        id: 'doc-en-pdf',
        updated_at: '2026-11-18T09:00:00.000Z',
        data: {
          workspaceId: 'component-workspace',
          uid: 'test-user',
          name: 'supplier-scan.pdf',
          fileUrl: `data:application/pdf;base64,${b64('%PDF-1.4\nBT (Redwood Paper Supply Order ORD-8810) Tj ET', 'latin1')}`,
          mimeType: 'application/pdf',
          sizeBytes: 9216,
          createdAt: '2026-11-18T09:00:00.000Z',
          linkedCollection: 'invoices',
          linkedId: 'inv-4',
          linkedLabel: 'INV-204',
        },
      },
    ];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/rest/v1/documents')) {
        return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    render(<Vault />);
    await waitFor(() => assert.ok(screen.getByText('img_20261116.jpg')));
    assert.ok(screen.getByText('supplier-scan.pdf'));

    const searchBox = screen.getByLabelText('Search documents by name, tag, or checksum');
    fireEvent.change(searchBox, { target: { value: '515987654' } });
    await waitFor(() => {
      assert.ok(screen.getByText('img_20261116.jpg'));
      assert.equal(screen.queryByText('supplier-scan.pdf'), null);
    });
    assert.match(screen.getByTestId('vault-ocr-snippet').textContent || '', /515987654/);

    fireEvent.change(searchBox, { target: { value: 'ORD-8810' } });
    await waitFor(() => {
      assert.ok(screen.getByText('supplier-scan.pdf'));
      assert.equal(screen.queryByText('img_20261116.jpg'), null);
    });
    assert.match(screen.getByTestId('vault-ocr-snippet').textContent || '', /ORD-8810/);
  });
});
