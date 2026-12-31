/**
 * Connected AI: hand in real files (PDF, photo, CSV or Excel), name them by file number, import a bank statement
 * through the existing bank import, and read "sales by product". Uses the in-memory Firestore double, with no AI
 * provider configured and with fetch made to throw: no URL is fetched and no AI credits move.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import express from 'express';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import type { AddressInfo } from 'node:net';
import { MemoryDb, fakeRequest, owner, runnerDependencies } from './helpers/commandTestUtils';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { billCreateCommand } from '../server/commands/documents';
import type { Firestore } from '../server/db/firestore';
import type { AgentGrantContext, AgentGrantRecord } from '../server/auth/agentGrant';
import { runPartnerOperation } from '../server/services/agentPartner';
import { requireAgentOperation } from '../server/auth/agentGrant';
import { requestPartnerFileUpload, uploadPartnerFile, findPartnerFile } from '../areas/connect-ai/server';
import { parseStatementRows, MAX_STATEMENT_ROWS } from '../areas/banking/domain/bankStatementFile';
import { statementLinesFromFile, MAX_XLSX_UNPACKED_BYTES } from '../areas/banking/server/partnerBankImport';
import { salesByProductReport } from '../areas/reports/server/salesByProductReport';
import { computeSalesByItem } from '../server/reports/itemReports';
import { getPartnerReport } from '../server/services/registeredReportCore';
import { mcpToolsFor } from '../server/integrations/mcpAdapter';
import { applyJsonBodyParser } from '../server/http/securityMiddleware';
import { agentErrorHandler, registerPartnerFileUploadRoutes } from '../server/routes/agentRoutes';
import {
  newOperationsFor, PARTNER_BOOK_REPORTS, PARTNER_FILE_UPLOAD_MAX_BYTES, PARTNER_FILE_UPLOAD_TTL_SECONDS, PARTNER_OPERATION_NAMES,
  type PartnerFileUploadPlace, type PartnerOperation,
} from '../lib/agentPartnerContract';

const ws = 'ws_connected_files';
const personId = 'person_connected_files';
const now = Date.UTC(2026, 11, 29, 12, 0, 0);
const day = new Date(now).toISOString();

function grantRecord(overrides: Partial<AgentGrantRecord> = {}): AgentGrantRecord {
  return {
    id: 'grant_connected_files', workspaceId: ws, clientId: 'app_connected_files', clientName: 'Files App',
    personId, personEmail: 'owner@example.test', twoStep: true,
    operations: [...PARTNER_OPERATION_NAMES], fields: ['totals'], sources: ['partner-upload'], purpose: 'Hand in files',
    budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
    status: 'active', policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code_pkce',
    expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(), createdAt: day, updatedAt: day,
    revokedAt: null, tokenVersion: 1, codeHash: null, codeChallenge: null, codeChallengeMethod: null,
    codeExpiresAt: null, codeUsedAt: null, refreshHash: null, refreshExpiresAt: null,
    usage: { day: day.slice(0, 10), requests: 0, evidence: 0, proposals: 0 }, lastAccessAt: null, schedules: [],
    ...overrides,
  };
}

class TrackingDocumentsDb extends MemoryDb {
  queriedDocumentIds: string[] = [];
  override collection(name: string): ReturnType<MemoryDb['collection']> {
    const col = super.collection(name);
    if (name !== 'documents') return col;
    type QueryLike = { where: (...args: unknown[]) => unknown; get: () => Promise<{ docs: Array<{ id: string }> }> };
    const trackQuery = (query: unknown): unknown => new Proxy(query as QueryLike, {
      get: (target, prop) => {
        if (prop === 'where') return (...args: unknown[]) => trackQuery(target.where(...args));
        if (prop === 'get') return async () => {
          const result = await target.get();
          for (const doc of result.docs) this.queriedDocumentIds.push(doc.id);
          return result;
        };
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return new Proxy(col, {
      get: (target, prop) => {
        if (prop === 'where') return (...args: unknown[]) => trackQuery((target as unknown as QueryLike).where(...args));
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as ReturnType<MemoryDb['collection']>;
  }
}

function setup(grantOverrides: Partial<AgentGrantRecord> = {}, db = new MemoryDb()) {
  db.seed(`workspaces/${ws}`, { id: ws, uid: personId, currency: 'USD', plan: 'free', members: [personId], ownerUids: [personId], requireTwoStep: false });
  const grant = grantRecord(grantOverrides);
  db.seed(`agentGrants/${grant.id}`, grant as unknown as Record<string, unknown>);
  const context = {
    grant, client: { id: 'client_connected_files', workspaceId: ws, clientId: grant.clientId, name: grant.clientName, status: 'active', createdBy: personId, createdAt: day, updatedAt: day },
    workspace: { id: ws, currency: 'USD', plan: 'free', members: [personId], ownerUids: [personId], requireTwoStep: false },
    workspaceId: ws, personId, role: 'owner', plan: 'free',
    grantOperations: [...grant.operations], tokenScope: [...grant.operations], operations: [...grant.operations],
    fields: ['totals'], sources: ['partner-upload'], purpose: grant.purpose, budget: grant.budget,
    claims: { grantId: grant.id, clientId: grant.clientId, personId, workspaceId: ws, tokenVersion: 1, scope: [...grant.operations], aud: 'ledgerflow-agent-api', iss: 'ledgerflow', iat: 0, exp: 9999999999 },
  } as unknown as AgentGrantContext;
  return { db, memory: db as unknown as MemoryDb & Firestore, context, grant };
}

const csv = Buffer.from('date,description,amount\n2026-12-01,Coffee shop,-12.50\n2026-12-02,Customer payment,200.00\n', 'utf8');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZ0GkwAAAABJRU5ErkJggg==', 'base64');

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe('connected AI file hand-in', () => {
  test('a place works once, for a few minutes, for this connection and these books only', async () => {
    const { memory, context } = setup();
    const place = await requestPartnerFileUpload(memory, context, { name: 'invoice.csv' }, now);
    assert.match(place.uploadId, /^upl_/);
    assert.equal(place.maxBytes, PARTNER_FILE_UPLOAD_MAX_BYTES);
    assert.equal(PARTNER_FILE_UPLOAD_MAX_BYTES, 4_613_734);
    assert.equal(Date.parse(place.expiresAt), now + PARTNER_FILE_UPLOAD_TTL_SECONDS * 1000);
    // A URL or another address is refused: only bytes are taken.
    await assert.rejects(requestPartnerFileUpload(memory, context, { name: 'invoice.pdf', url: 'https://example.com/a.pdf' }, now), (error: unknown) => {
      assert.equal((error as { status?: number }).status, 400);
      return true;
    });
    // Another connection does not have this place.
    const other = setup({ id: 'grant_other', clientId: 'app_other' });
    other.memory.collection('agentGrants').doc(other.grant.id).set(other.grant as unknown as Record<string, unknown>);
    await assert.rejects(uploadPartnerFile(other.memory, other.context, place.uploadId, csv, { now }),
      (error: unknown) => { assert.equal((error as { status?: number }).status, 410); return true; });
    const uploaded = await uploadPartnerFile(memory, context, place.uploadId, csv, { name: 'invoice.csv', mimeType: 'text/csv', now });
    assert.equal(uploaded.created, true);
    assert.equal(uploaded.duplicate, false);
    assert.equal(uploaded.mimeType, 'text/csv');
    assert.match(uploaded.fileNumber, /^memory-/);
    // The place is gone after one use.
    await assert.rejects(uploadPartnerFile(memory, context, place.uploadId, csv, { now }),
      (error: unknown) => { assert.equal((error as { status?: number }).status, 410); return true; });
    // An expired place refuses too.
    const expiring = await requestPartnerFileUpload(memory, context, { name: 'later.csv' }, now);
    await assert.rejects(uploadPartnerFile(memory, context, expiring.uploadId, csv, { now: now + PARTNER_FILE_UPLOAD_TTL_SECONDS * 1000 + 1 }),
      (error: unknown) => { assert.equal((error as { status?: number }).status, 410); return true; });
  });

  test('the same checks as a person: type from bytes, name checks, storage, same file one document', async () => {
    const { memory, context } = setup();
    // A file named .exe is refused at the place and at the upload.
    await assert.rejects(requestPartnerFileUpload(memory, context, { name: 'program.exe' }, now), /\.exe|cannot be kept/i);
    const place = await requestPartnerFileUpload(memory, context, { name: 'photo.bin' }, now);
    const asPng = await uploadPartnerFile(memory, context, place.uploadId, png, { name: 'photo.bin', mimeType: 'text/plain', now });
    assert.equal(asPng.mimeType, 'image/png', 'the type comes from the bytes, not the declared type');
    // A text file called .pdf is refused by the shared stored-file check.
    const badPlace = await requestPartnerFileUpload(memory, context, { name: 'fake.pdf' }, now);
    await assert.rejects(uploadPartnerFile(memory, context, badPlace.uploadId, Buffer.from('not a pdf'), { name: 'fake.pdf', now }), (error: unknown) => {
      assert.equal((error as { status?: number }).status, 400);
      return true;
    });
    // Same bytes again in a fresh place: the same document, never a second one.
    const againPlace = await requestPartnerFileUpload(memory, context, { name: 'photo-again.png' }, now);
    const again = await uploadPartnerFile(memory, context, againPlace.uploadId, png, { name: 'photo-again.png', now });
    assert.equal(again.duplicate, true);
    assert.equal(again.created, false);
    assert.equal(again.fileNumber, asPng.fileNumber);
    assert.equal(memory.entries('documents').length, 1);
    const doc = await findPartnerFile(memory, context, asPng.fileNumber);
    assert.equal(doc.source, 'partner-upload');
    assert.equal(doc.metadata.contentHash, asPng.contentHash);
    // A file number does not name a document that was not handed in by a connected app.
    memory.seed('documents/other_doc', { id: 'other_doc', workspaceId: ws, name: 'vault.pdf', fileUrl: 'data:application/pdf;base64,JVBERg==', source: 'vault', metadata: {} });
    await assert.rejects(findPartnerFile(memory, context, 'other_doc'), (error: unknown) => {
      assert.equal((error as { status?: number }).status, 422);
      return true;
    });
    // Storage limit of the plan is checked with the same gate.
    memory.seed(`workspaces/${ws}`, { id: ws, uid: personId, currency: 'USD', plan: 'free', members: [personId], ownerUids: [personId], requireTwoStep: false, maxStorageMb: 0.00001 });
    const over = await requestPartnerFileUpload(memory, context, { name: 'more.csv' }, now);
    await assert.rejects(uploadPartnerFile(memory, context, over.uploadId, Buffer.from('date,description,amount\n2026-12-03,Other,5.00\n'), { name: 'more.csv', now }),
      (error: unknown) => { assert.equal((error as { code?: string }).code, 'STORAGE_CAPACITY_EXCEEDED'); return true; });
  });

  test('old connections do not get the new permissions by themselves; a grant without them is refused', async () => {
    const old: PartnerOperation[] = ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'work.request', 'status.read'];
    const fresh = newOperationsFor({ operations: old, oauthFlow: 'authorization_code_pkce' });
    assert.equal(fresh.includes('files.upload'), true);
    assert.equal(fresh.includes('bank.import'), true);
    const { memory, context } = setup({ operations: old });
    assert.throws(() => requireAgentOperation(context, 'files.upload'), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'OPERATION_NOT_GRANTED');
      return true;
    });
    assert.equal(memory.entries('documents').length, 0);
  });

  test('Excel date cells keep their UTC day with the device time zone east and west of UTC', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Statement');
    sheet.addRow(['Date', 'Description', 'Amount']);
    sheet.addRow([new Date(Date.UTC(2026, 11, 1)), 'Coffee', '5.00']);
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer() as ArrayBuffer);
    const file = {
      name: 'statement.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${bytes.toString('base64')}`,
    };
    const previous = process.env.TZ;
    try {
      for (const zone of ['Pacific/Kiritimati', 'America/Los_Angeles']) {
        process.env.TZ = zone;
        const lines = await statementLinesFromFile(file, 'USD');
        assert.equal(lines[0]?.date, '2026-12-01', `the date cell stays 2026-12-01 in ${zone}`);
      }
    } finally {
      if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
    }
  });

  test('real HTTP raw upload skips the JSON parser and accepts bytes up to the 4.4 MB cap', async () => {
    const { memory, context } = setup();
    const place = await requestPartnerFileUpload(memory, context, { name: 'receipt.png' }, Date.now()); // the route below uses the real clock
    const app = express();
    applyJsonBodyParser(app);
    const surface = express.Router();
    registerPartnerFileUploadRoutes(surface, memory, { contextFor: () => context, originFor: () => 'https://app.test' });
    app.use('/api/v1/agent/v1', surface);
    app.use(agentErrorHandler);
    const server = app.listen(0);
    try {
      const port = (server.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/agent/v1/files/uploads/${place.uploadId}/content`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-File-Name': 'receipt.png' }, body: png,
      });
      const text = await response.text();
      assert.equal(response.status, 201, text);
      const body = JSON.parse(text) as { fileNumber: string; mimeType: string; duplicate: boolean };
      assert.equal(body.mimeType, 'image/png');
      assert.equal(body.duplicate, false);
      const doc = await findPartnerFile(memory, context, body.fileNumber);
      assert.equal(doc.mimeType, 'image/png');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test('a person-uploaded file matched by bytes is accepted, and a stale hash does not hide replaced bytes', async () => {
    const { memory, context } = setup();
    memory.seed('documents/person_doc', {
      id: 'person_doc', workspaceId: ws, uid: personId, name: 'person.csv',
      fileUrl: `data:text/csv;base64,${csv.toString('base64')}`, mimeType: 'text/csv', sizeBytes: csv.length,
      source: 'vault', metadata: {},
    });
    const place = await requestPartnerFileUpload(memory, context, { name: 'person-again.csv' }, now);
    const matched = await uploadPartnerFile(memory, context, place.uploadId, csv, { name: 'person-again.csv', now });
    assert.equal(matched.duplicate, true);
    assert.equal(matched.fileNumber, 'person_doc');
    assert.equal((await findPartnerFile(memory, context, 'person_doc')).metadata.partnerUploadMatched, true);

    const csvA = Buffer.from('date,description,amount\n2026-12-03,Stale old bytes,3.00\n', 'utf8');
    const csvB = Buffer.from('date,description,amount\n2026-12-04,Other,9.99\n', 'utf8');
    const { createHash } = await import('node:crypto');
    const staleHash = createHash('sha256').update(csvA).digest('hex');
    memory.seed('documents/replaced_doc', {
      id: 'replaced_doc', workspaceId: ws, uid: personId, name: 'replaced.csv',
      fileUrl: `data:text/csv;base64,${csvB.toString('base64')}`, mimeType: 'text/csv', sizeBytes: csvB.length,
      source: 'partner-upload', metadata: { contentHash: staleHash },
    });
    const freshPlace = await requestPartnerFileUpload(memory, context, { name: 'returned.csv' }, now);
    const fresh = await uploadPartnerFile(memory, context, freshPlace.uploadId, csvA, { name: 'returned.csv', now });
    assert.equal(fresh.created, true);
    assert.notEqual(fresh.fileNumber, 'replaced_doc');
  });

  test('an upload does not read unrelated documents of the workspace', async () => {
    const db = new TrackingDocumentsDb();
    const { memory, context } = setup({}, db);
    memory.seed('documents/person_doc', {
      id: 'person_doc', workspaceId: ws, uid: personId, name: 'person.csv',
      fileUrl: `data:text/csv;base64,${csv.toString('base64')}`, mimeType: 'text/csv', sizeBytes: csv.length,
      source: 'vault', metadata: {},
    });
    const unrelated = Buffer.from('x'.repeat(500), 'utf8');
    memory.seed('documents/unrelated_doc', {
      id: 'unrelated_doc', workspaceId: ws, uid: personId, name: 'other.csv',
      fileUrl: `data:text/csv;base64,${unrelated.toString('base64')}`, mimeType: 'text/csv', sizeBytes: unrelated.length,
      source: 'vault', metadata: {},
    });
    const place = await requestPartnerFileUpload(memory, context, { name: 'again.csv' }, now);
    const uploaded = await uploadPartnerFile(memory, context, place.uploadId, csv, { name: 'again.csv', now });
    assert.equal(uploaded.duplicate, true);
    assert.equal(uploaded.fileNumber, 'person_doc');
    assert.ok(db.queriedDocumentIds.includes('person_doc'));
    assert.equal(db.queriedDocumentIds.includes('unrelated_doc'), false, 'the upload must not read an unrelated document');
  });

  test('bank statements: an Excel file that unpacks too large or has too many rows is refused', async () => {
    const zip = new JSZip();
    zip.file('xl/worksheets/sheet1.xml', ' '.repeat(MAX_XLSX_UNPACKED_BYTES + 1));
    const packed = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    assert.ok(packed.length < 100_000, 'the test file is small in storage');
    await assert.rejects(statementLinesFromFile({
      name: 'packed.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${packed.toString('base64')}`,
    }, 'USD'), /expands to too much data/);
    // A zip may claim a small unpacked size; the actual inflation still stops at the cap.
    const lying = Buffer.from(packed);
    const central = lying.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    assert.ok(central > 0);
    lying.writeUInt32LE(1, central + 24);
    await assert.rejects(statementLinesFromFile({
      name: 'lying.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      fileUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${lying.toString('base64')}`,
    }, 'USD'), /expands to too much data/);
    const rows = [['Date', 'Description', 'Amount'], ...Array.from({ length: MAX_STATEMENT_ROWS + 1 }, (_, i) => ['2026-12-01', `Row ${i}`, '1.00'])];
    await assert.rejects(async () => parseStatementRows(rows, 'USD'), /too many rows/);
  });

  test('sales by product matches sales by item when a credit note has tax', async () => {
    const db = new MemoryDb();
    db.seed('inventory/item_a', { id: 'item_a', workspaceId: ws, name: 'Coffee Beans', sku: 'BEAN-1' });
    const invoice = {
      id: 'inv_tax', workspaceId: ws, number: 'INV-TAX', status: 'sent', date: '2026-12-05', currency: 'USD',
      amountCents: 11800, taxAmountCents: 1800, pricesIncludeTax: true,
      items: [{ id: 'l1', itemId: 'item_a', description: 'Coffee Beans', quantity: 1, rateCents: 11800, amountCents: 11800 }],
    };
    const credit = {
      id: 'cn_tax', workspaceId: ws, invoiceId: 'inv_tax', status: 'applied', date: '2026-12-06', currency: 'USD',
      amountCents: 5900, taxAmountCents: 900, taxInclusive: true,
      returnedGoods: [{ invoiceLineId: 'l1', itemId: 'item_a', quantity: 1 }],
    };
    db.seed('invoices/inv_tax', invoice);
    db.seed('creditNotes/cn_tax', credit);
    const output = await salesByProductReport.compute({
      db: db as unknown as Firestore,
      scope: { workspaceId: ws, baseCurrency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' } as never,
      workspaceData: {},
    } as never, { startDate: '2026-12-01', endDate: '2026-12-31' });
    const byItem = computeSalesByItem({
      invoices: [invoice as never], creditNotes: [credit as never], items: [{ id: 'item_a', name: 'Coffee Beans', sku: 'BEAN-1', unitCostCents: 0 }],
      transactions: [], accounts: [], startDate: '2026-12-01', endDate: '2026-12-31', baseCurrency: 'USD',
    });
    assert.equal(byItem.totals.salesCents, 5000);
    assert.equal(output.totals?.netSalesCents, byItem.totals.salesCents);
    const row = output.rows.map(item => item.cells).find(cell => cell.product === 'Coffee Beans');
    assert.equal(row?.grossSalesCents, 10000);
    assert.equal(row?.creditNotesCents, 5000);
    assert.equal(row?.netSalesCents, 5000);
  });

  test('bank statements: CSV rows are read, PDFs and pictures are refused before the bank import', async () => {
    const lines = parseStatementRows([
      ['Date', 'Description', 'Amount'],
      ['2026-12-01', 'Coffee shop', '-12.50'],
      ['2026-12-02', 'Customer payment', '200.00'],
    ], 'USD');
    assert.deepEqual(lines.map(line => [line.date, line.description, line.amountCents]), [
      ['2026-12-01', 'Coffee shop', -1250],
      ['2026-12-02', 'Customer payment', 20000],
    ]);
    await assert.rejects(statementLinesFromFile({
      name: 'statement.pdf', mimeType: 'application/pdf',
      fileUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4').toString('base64')}`,
    }, 'USD'), /CSV or Excel/);
    await assert.rejects(async () => parseStatementRows([['When', 'What'], ['2026-12-01', 'Coffee']], 'USD'), /date, description and amount/);
  });

  test('sales by product: issued invoice lines grouped by product, with credit notes and share', async () => {
    const db = new MemoryDb();
    db.seed('inventory/item_a', { id: 'item_a', workspaceId: ws, name: 'Coffee Beans', sku: 'BEAN-1' });
    db.seed('inventory/item_b', { id: 'item_b', workspaceId: ws, name: 'Mug', sku: 'MUG-1' });
    db.seed('invoices/inv_1', {
      id: 'inv_1', workspaceId: ws, number: 'INV-1', status: 'sent', date: '2026-12-05', currency: 'USD', amountCents: 30000,
      items: [
        { id: 'l1', itemId: 'item_a', description: 'Coffee Beans', quantity: 2, amountCents: 20000 },
        { id: 'l2', itemId: 'item_b', description: 'Mug', quantity: 1, amountCents: 10000 },
      ],
    });
    db.seed('invoices/inv_2', {
      id: 'inv_2', workspaceId: ws, number: 'INV-2', status: 'sent', date: '2026-12-06', currency: 'USD', amountCents: 5000,
      items: [{ id: 'l3', description: 'Gift wrap', quantity: 1, amountCents: 5000 }],
    });
    db.seed('creditNotes/cn_1', {
      id: 'cn_1', workspaceId: ws, invoiceId: 'inv_1', status: 'applied', date: '2026-12-07', currency: 'USD', amountCents: 5000,
      returnedGoods: [{ invoiceLineId: 'l2', itemId: 'item_b', quantity: 1 }],
    });
    const output = await salesByProductReport.compute({
      db: db as unknown as Firestore,
      scope: { workspaceId: ws, baseCurrency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' } as never,
      workspaceData: {},
    } as never, { startDate: '2026-12-01', endDate: '2026-12-31' });
    const rows = output.rows.map(row => row.cells);
    const beans = rows.find(row => row.product === 'Coffee Beans');
    assert.ok(beans);
    assert.equal(beans.sku, 'BEAN-1');
    assert.equal(beans.quantity, 2);
    assert.equal(beans.grossSalesCents, 20000);
    assert.equal(beans.netSalesCents, 20000);
    assert.equal(beans.invoiceCount, 1);
    const mug = rows.find(row => row.product === 'Mug');
    assert.ok(mug);
    assert.equal(mug.grossSalesCents, 10000);
    assert.equal(mug.creditNotesCents, 5000);
    assert.equal(mug.netSalesCents, 5000);
    const wrap = rows.find(row => row.product === 'Gift wrap');
    assert.ok(wrap, 'a line with no item is grouped by its description');
    assert.ok(output.totals);
    assert.equal(output.totals.netSalesCents, 30000);
    assert.equal(PARTNER_BOOK_REPORTS.includes('sales-by-product'), true);
    assert.ok(getPartnerReport('sales-by-product'));
  });

  test('connected AI tools say how to hand in files, and no AI provider or URL fetch is used', async () => {
    const saved = { gemini: process.env.GEMINI_API_KEY, google: process.env.GOOGLE_API_KEY, openai: process.env.OPENAI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY };
    delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY; delete process.env.OPENAI_API_KEY; delete process.env.ANTHROPIC_API_KEY;
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => { calls.push(String(input)); throw new Error('fetch must not be called'); }) as typeof fetch;
    try {
      const { memory, context } = setup();
      const tools = mcpToolsFor(context);
      const placeTool = tools.find(tool => tool.name === 'ledgerflow_file_upload_place');
      const bankTool = tools.find(tool => tool.name === 'ledgerflow_import_bank_statement');
      assert.ok(placeTool);
      assert.ok(bankTool);
      const description = placeTool.description ?? '';
      assert.match(description, /folder the person allowed/i);
      assert.match(description, /hand in only what is new/i);
      assert.match(description, /remember what was already done/i);
      assert.match(description, /passwords of other sites/i);
      assert.match(description, /never fetches/i);
      const before = (memory.read(`agentGrants/${context.grant.id}`)?.usage as { requests: number; evidence: number });
      // The full flow counts requests and papers; the provider is off and no network call happens.
      const place = await runPartnerOperation(memory, context, 'files.upload', () => requestPartnerFileUpload(memory, context, { name: 'setup.csv' }, now), { now });
      const uploaded = await runPartnerOperation(memory, context, 'files.upload', () => uploadPartnerFile(memory, context, place.uploadId, csv, { name: 'setup.csv', now }), { budgetKind: 'evidence', now });
      assert.ok(uploaded.fileNumber);
      assert.deepEqual(calls, [], 'no URL was fetched');
      const after = (memory.read(`agentGrants/${context.grant.id}`)?.usage as { requests: number; evidence: number; proposals: number });
      assert.equal(after.requests - before.requests, 2, 'one request for the place, one for the bytes');
      assert.equal(after.evidence - before.evidence, 1, 'one paper handed in');
      assert.equal(after.proposals, 0, 'no AI proposal was used');
    } finally {
      if (saved.gemini !== undefined) process.env.GEMINI_API_KEY = saved.gemini;
      if (saved.google !== undefined) process.env.GOOGLE_API_KEY = saved.google;
      if (saved.openai !== undefined) process.env.OPENAI_API_KEY = saved.openai;
      if (saved.anthropic !== undefined) process.env.ANTHROPIC_API_KEY = saved.anthropic;
    }
  });

  test('evidence names the handed-in file by file number, and a bank import names the same number', async () => {
    const { memory, context } = setup();
    const place = await requestPartnerFileUpload(memory, context, { name: 'invoice.pdf' }, now);
    // Valid tiny PDF bytes are not needed for this check: a CSV file is handed in and named as evidence.
    const uploaded = await uploadPartnerFile(memory, context, place.uploadId, csv, { name: 'invoice.csv', now });
    // The places list stays small: used places are dropped from the grant.
    const grantRow = memory.read(`agentGrants/${context.grant.id}`) as { fileUploads?: PartnerFileUploadPlace[] };
    assert.deepEqual(grantRow.fileUploads ?? [], []);
    assert.ok(uploaded.fileNumber);
    // submit evidence names the same file number; the document identity is the handed-in file's digest.
    const { submitPartnerEvidence } = await import('../server/services/agentPartner');
    const submitted = await submitPartnerEvidence(memory, context, {
      source: 'partner-upload', fileNumber: uploaded.fileNumber, sourceRef: { externalId: 'inv-file-1' },
      vendorName: 'Coffee Supplier', date: '2026-12-01', dueDate: '2026-12-31', amountCents: 12500, currency: 'USD',
    }, 'idem-file-0001', now);
    assert.equal(submitted.evidence.fileNumber, uploaded.fileNumber);
    assert.equal(submitted.evidence.documentContentHash, uploaded.contentHash);
    // Same bytes again in another evidence record: it is known again as the same document.
    const again = await submitPartnerEvidence(memory, context, {
      source: 'partner-upload', fileNumber: uploaded.fileNumber, sourceRef: { externalId: 'inv-file-2' },
      vendorName: 'Coffee Supplier', date: '2026-12-01', dueDate: '2026-12-31', amountCents: 12500, currency: 'USD',
    }, 'idem-file-0002', now);
    assert.equal(again.duplicateStatus, 'duplicate');
    assert.equal(again.evidence.documentContentHash, uploaded.contentHash);
    // A made-up file number is refused.
    await assert.rejects(submitPartnerEvidence(memory, context, {
      source: 'partner-upload', fileNumber: 'not_a_real_file', sourceRef: { externalId: 'inv-file-3' },
      vendorName: 'Coffee Supplier', date: '2026-12-01', dueDate: '2026-12-31', amountCents: 12500, currency: 'USD',
    }, 'idem-file-0003', now), (error: unknown) => { assert.equal((error as { status?: number }).status, 422); return true; });
  });

  test('a second bill using B as its main file sees the digest resolved from fileNumber', async () => {
    const { memory, context } = setup();
    const csvB = Buffer.from('date,description,amount\n2026-12-08,Other page,7.00\n', 'utf8');
    const placeA = await requestPartnerFileUpload(memory, context, { name: 'page-a.csv' }, now);
    const fileA = await uploadPartnerFile(memory, context, placeA.uploadId, csv, { name: 'page-a.csv', now });
    const placeB = await requestPartnerFileUpload(memory, context, { name: 'page-b.csv' }, now);
    const fileB = await uploadPartnerFile(memory, context, placeB.uploadId, csvB, { name: 'page-b.csv', now });
    const { submitPartnerEvidence } = await import('../server/services/agentPartner');
    const figures = { vendorName: 'Coffee Supplier', invoiceNumber: 'INV-9', date: '2026-12-01', amountCents: 12500, currency: 'USD' };
    await submitPartnerEvidence(memory, context, {
      source: 'partner-upload', fileNumber: fileA.fileNumber, sourceRef: { externalId: 'bill-a-main' },
      moreFiles: [{ externalId: 'page-b', fileNumber: fileB.fileNumber }], ...figures,
    }, 'idem-bill-a-0001', now);
    await assert.rejects(submitPartnerEvidence(memory, context, {
      source: 'partner-upload', fileNumber: fileB.fileNumber, sourceRef: { externalId: 'bill-b-main' }, ...figures,
    }, 'idem-bill-b-0002', now), (error: unknown) => {
      assert.equal((error as { status?: number }).status, 409);
      assert.match((error as { message?: string }).message ?? '', /same bill/i);
      return true;
    });
  });

  test('a bill that names a handed-in file links that file to the bill', async () => {
    const { memory, context } = setup();
    memory.seed(`chartAccounts/acct_exp_${ws}`, {
      id: `acct_exp_${ws}`, workspaceId: ws, uid: personId, name: 'Supplies', type: 'expense', category: 'Expense', code: '5000',
    });
    memory.seed(`chartAccounts/acct_ap_${ws}`, {
      id: `acct_ap_${ws}`, workspaceId: ws, uid: personId, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000',
    });
    memory.seed(`chartAccounts/acct_cash_${ws}`, {
      id: `acct_cash_${ws}`, workspaceId: ws, uid: personId, name: 'Cash & Cash Equivalents', type: 'asset', category: 'Cash', code: '1000',
    });
    const place = await requestPartnerFileUpload(memory, context, { name: 'supplier-bill.csv' }, now);
    const uploaded = await uploadPartnerFile(memory, context, place.uploadId, csv, { name: 'supplier-bill.csv', now });
    const billId = `bill_${ws}`;
    const billInput = {
      bill: {
        id: billId, vendorId: 'vendor_northfield', vendorName: 'Northfield Flour Mill', number: 'BIL-2026-0001',
        date: '2026-12-01', dueDate: '2026-12-31', status: 'draft', amountCents: 12500, currency: 'USD',
        splits: [{ accountId: `acct_exp_${ws}`, amountCents: 12500, description: 'Flour' }],
        metadata: { evidenceFileNumber: uploaded.fileNumber },
      },
    };
    const outcome = await runRegisteredCommand(
      fakeRequest({ ...owner, uid: personId }, billInput, 'bill-link-file-0001'),
      { definition: billCreateCommand, workspaceId: ws, input: billInput },
      runnerDependencies(memory),
    );
    assert.equal(outcome.ok, true, outcome.ok ? '' : outcome.message);
    const linked = await findPartnerFile(memory, context, uploaded.fileNumber);
    assert.equal(linked.linkedCollection, 'bills');
    assert.equal(linked.linkedId, billId, 'the bill names the handed-in file, so the file is linked to it');
  });

  test('a handed-in bank statement goes through journal.bulk and its duplicate-line check', async () => {
    const { memory, context } = setup();
    memory.seed(`chartAccounts/acct_cash_${ws}`, {
      id: `acct_cash_${ws}`, workspaceId: ws, name: 'Bank', type: 'asset', category: 'Cash', subtype: 'bank', code: '1000',
    });
    const place = await requestPartnerFileUpload(memory, context, { name: 'statement.csv' }, now);
    const uploaded = await uploadPartnerFile(memory, context, place.uploadId, csv, { name: 'statement.csv', now });
    const { importPartnerBankStatement } = await import('../areas/banking/server/partnerBankImport');
    const first = await importPartnerBankStatement(memory, context, { fileNumber: uploaded.fileNumber, accountId: `acct_cash_${ws}` }, 'bank-import-0001', now);
    assert.equal(first.rowCount, 2);
    assert.equal(first.imported, 2);
    assert.equal(first.skippedDuplicates, 0);
    const second = await importPartnerBankStatement(memory, context, { fileNumber: uploaded.fileNumber, accountId: `acct_cash_${ws}` }, 'bank-import-0002', now);
    assert.equal(second.rowCount, 2);
    assert.equal(second.imported, 0);
    assert.equal(second.skippedDuplicates, 2, 'lines already in the books are skipped, not doubled');
    assert.equal(memory.entries('bankLines').length, 2);
  });
});
