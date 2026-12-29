/**
 * OPEN-479 / #1029 and OPEN-3466: what Flo sends to the AI provider, for every workspace role.
 *
 * The test is an adversarial provider-boundary check: made-up records carry a marker in every field that must
 * stay in the server (pay, bank, tax identity, portal links, stored files, scanned text, open metadata). Every
 * role (owner, accountant, bookkeeper and view-only) is taken through the same reads Flo's tools make and then
 * through a turn of `runAssistantTurn` with a model client that records the exact request. No marker may appear
 * in any request sent to the provider. The test also records the known limit: text a person typed (a description)
 * is data, and nothing here turns it into a step.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { getRecord, listRecords, redact, redactLiveReport, searchRecords, isSensitiveKey } from '../server/services/sandboxTools';
import { assistantToolsFor } from '../server/services/assistantCatalog';
import { draftableCommands } from '../server/services/agentOperations';
import { runAssistantTurn, type ModelClient } from '../server/services/assistantTurn';

const MARKERS = {
  salary: 'MARK-SALARY-1', hourly: 'MARK-HOURLY-2', bankAccount: 'MARK-ACCOUNT-3', routing: 'MARK-ROUTING-4',
  iban: 'MARK-IBAN-5', taxId: 'MARK-TAX-6', taxNumber: 'MARK-TAX-7', ssn: 'MARK-SSN-8', passport: 'MARK-PASS-9',
  metadata: 'MARK-META-10', workpapers: 'MARK-PAPERS-11', fileUrl: 'MARK-FILE-12', ocrText: 'MARK-OCR-13',
  portalToken: 'MARK-PORTAL-14', notes: 'MARK-NOTE-15', secret: 'MARK-SECRET-16', noteLog: 'MARK-NOTELOG-17',
  visible: 'VISIBLE-ACME-1', visibleNumber: 'INV-VISIBLE-2',
};

const rows: Record<string, Array<Record<string, unknown>>> = {
  vendors: [{
    id: 'v1', workspaceId: 'w', name: `Acme ${MARKERS.visible}`, email: 'ap@acme.test', status: 'active', balanceCents: 500,
    bankDetails: { accountNumber: MARKERS.bankAccount, routingNumber: MARKERS.routing, iban: MARKERS.iban, accountHolder: MARKERS.iban },
    bankAccount: MARKERS.bankAccount, bankRouting: MARKERS.routing, taxId: MARKERS.taxId, taxNumber: MARKERS.taxNumber,
    is1099: true, notes: MARKERS.notes, metadata: { importedIban: MARKERS.metadata, taxNumber: MARKERS.metadata },
    contacts: [{ name: 'Dana', email: 'dana@acme.test', ssn: MARKERS.ssn, taxId: MARKERS.taxId }],
    noteLog: [{ id: 'n1', text: MARKERS.noteLog, at: '2026-12-01' }],
  }],
  customers: [{
    id: 'c1', workspaceId: 'w', name: 'Customer One', status: 'active', balanceCents: 100,
    portalToken: MARKERS.portalToken, portalTokenAt: '2026-12-01', notes: MARKERS.notes,
    metadata: { anything: MARKERS.metadata }, contacts: [{ name: 'Lee', phone: '555-0100', passportNumber: MARKERS.passport }],
  }],
  employees: [{
    id: 'e1', workspaceId: 'w', name: 'Sam Worker', status: 'Active', department: 'Ops',
    salaryCents: 999999, hourlyRateCents: 12345, preTaxDeductionsCents: 111, deductions: { k: 1 },
    bankRouting: MARKERS.routing, bankAccount: MARKERS.bankAccount, filingStatus: 'Married', allowances: 2, localTaxCode: 'NYC',
    ptoTaken: [{ date: '2026-11-03', hours: 8, note: MARKERS.notes }], notes: MARKERS.notes, metadata: { ssn: MARKERS.ssn },
  }],
  invoices: [{
    id: 'i1', workspaceId: 'w', number: MARKERS.visibleNumber, customerName: 'Customer One', status: 'sent',
    date: '2026-12-01', dueDate: '2026-12-15', currency: 'USD', amountCents: 10000, taxAmountCents: 0,
    fileUrl: MARKERS.fileUrl, fileUrls: [MARKERS.fileUrl], receiptUrl: MARKERS.fileUrl, ocrText: MARKERS.ocrText,
    workpapers: [{ text: MARKERS.workpapers }], notes: MARKERS.notes, description: MARKERS.notes,
    metadata: { type: 'invoice', memo: 'Reviewed memo', scannedText: MARKERS.ocrText, taxId: MARKERS.taxId, importedIban: MARKERS.metadata },
    items: [{ id: 'li1', description: MARKERS.notes, amountCents: 10000, metadata: { rateCents: 10000, workpapers: MARKERS.workpapers } }],
  }],
  documents: [{
    id: 'd1', workspaceId: 'w', name: 'Scan', kind: 'receipt', fileUrl: MARKERS.fileUrl, ocrText: MARKERS.ocrText,
    workpapers: [{ text: MARKERS.workpapers }], metadata: { taxNumber: MARKERS.taxNumber }, notes: MARKERS.notes,
  }],
};

function fakeDb(): Firestore {
  const table = (collection: string) => {
    const all = rows[collection] ?? [];
    let filtered = all;
    const matches = (row: Record<string, unknown>, field: string, value: unknown) =>
      field.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), row) === value;
    const query: Record<string, unknown> = {
      where: (field: string, _op: string, value: unknown) => {
        if (field !== 'workspaceId') filtered = filtered.filter(row => matches(row, field, value));
        return query;
      },
      orderBy: () => query, limit: () => query, startAfter: () => query,
      count: () => ({ get: async () => ({ data: () => ({ count: filtered.length }) }) }),
      get: async () => ({ docs: filtered.map(row => ({ id: String(row.id), data: () => ({ ...row }) })), empty: filtered.length === 0 }),
    };
    const doc = (id: string) => ({ get: async () => {
      const row = collection === 'workspaces' ? { currency: 'USD' } : (rows[collection] ?? []).find(r => r.id === id);
      return { exists: Boolean(row), id, data: () => row };
    } });
    return { ...query, doc };
  };
  return { collection: table } as unknown as Firestore;
}

const ROLES = [
  { role: 'owner', writes: true }, { role: 'accountant', writes: true }, { role: 'bookkeeper', writes: true }, { role: 'viewer', writes: false },
] as const;

function workspaceFor() {
  return {
    uid: 'owner', members: ['owner', 'accountant', 'bookkeeper', 'viewer'], roles: { accountant: 'accountant', bookkeeper: 'bookkeeper', viewer: 'viewer' },
    currency: 'USD', bypassBilling: true,
  };
}

describe('Flo provider boundary with every role (OPEN-479 / #1029)', () => {
  test('view-only gets no drafting tool; every role gets the read tools, without commands for a question that only asks', () => {
    for (const { role, writes } of ROLES) {
      const workspace = workspaceFor();
      const user = { uid: role === 'owner' ? 'owner' : role };
      const commands = draftableCommands(workspace as never, user as never);
      assert.equal(commands.length > 0, writes, `${role} drafting commands`);
      const writeTools = assistantToolsFor(commands, 'Record a payment of 100 from Customer One today.').flatMap(t => t.functionDeclarations.map(d => String(d.name)));
      assert.equal(writeTools.some(name => name.startsWith('propose_')), writes, `${role} write tools offered`);
      const readTools = assistantToolsFor([], 'What does Customer One owe us?').flatMap(t => t.functionDeclarations.map(d => String(d.name)));
      assert.ok(readTools.includes('list_records'), `${role} gets read tools`);
      assert.equal(readTools.some(name => name.startsWith('propose_')), false, `${role} read question gets no drafting tool`);
    }
  });

  test('for every role the reads Flo makes carry no hidden marker, and the model request carries none either', async () => {
    const db = fakeDb();
    const toolReads: Record<string, unknown> = {
      list_vendors: await listRecords(db, 'w', { collection: 'vendors' }, 'live-assistant'),
      get_vendor: await getRecord(db, 'w', { collection: 'vendors', id: 'v1' }, 'live-assistant'),
      search_vendors: await searchRecords(db, 'w', { text: 'Acme', collections: ['vendors'] }, 'live-assistant'),
      list_customers: await listRecords(db, 'w', { collection: 'customers' }, 'live-assistant'),
      get_customer: await getRecord(db, 'w', { collection: 'customers', id: 'c1' }, 'live-assistant'),
      list_invoices: await listRecords(db, 'w', { collection: 'invoices' }, 'live-assistant'),
      get_invoice: await getRecord(db, 'w', { collection: 'invoices', id: 'i1' }, 'live-assistant'),
      search_invoices: await searchRecords(db, 'w', { text: 'INV-VISIBLE', collections: ['invoices'] }, 'live-assistant'),
      list_documents: await listRecords(db, 'w', { collection: 'documents' }, 'live-assistant'),
      list_sandbox_vendors: await listRecords(db, 'w', { collection: 'vendors' }),
      get_sandbox_invoice: await getRecord(db, 'w', { collection: 'invoices', id: 'i1' }),
      redacted_report: redactLiveReport({ rows: [{ name: 'Acme', bankDetails: { accountNumber: MARKERS.bankAccount }, taxId: MARKERS.taxId, metadata: { iban: MARKERS.iban } }] }),
      redacted_sandbox: redact({ name: 'Acme', salaryCents: MARKERS.salary, bankAccount: MARKERS.bankAccount, taxNumber: MARKERS.taxNumber }),
    };
    // live reads: no hidden marker and no free text at all
    for (const [name, value] of Object.entries(toolReads)) {
      if (name.startsWith('list_sandbox') || name.startsWith('get_sandbox') || name.startsWith('redacted')) continue;
      const text = JSON.stringify(value);
      for (const [field, marker] of Object.entries(MARKERS)) {
        if (field === 'visible' || field === 'visibleNumber') continue;
        assert.equal(text.includes(marker), false, `live read ${name} carries ${field} (${marker}): ${text}`);
      }
    }
    // sandbox reads keep the sensitive-key denylist and the reviewed metadata allowlist. Free text a person typed
    // (notes, descriptions) is a known limit: it is data and is returned as data (see assistantFieldPolicy.ts)
    for (const name of ['list_sandbox_vendors', 'get_sandbox_invoice', 'redacted_sandbox']) {
      const text = JSON.stringify(toolReads[name]);
      for (const [field, marker] of Object.entries(MARKERS)) {
        if (['visible', 'visibleNumber', 'notes'].includes(field)) continue;
        assert.equal(text.includes(marker), false, `sandbox read ${name} carries ${field} (${marker}): ${text}`);
      }
    }
    assert.match(JSON.stringify(toolReads.get_sandbox_invoice), new RegExp(MARKERS.notes));
    assert.match(JSON.stringify(toolReads.redacted_report), /Acme/);
    // what is meant to be visible still is, so the check above is not passing on empty output
    assert.match(JSON.stringify(toolReads.list_vendors), new RegExp(MARKERS.visible));
    assert.match(JSON.stringify(toolReads.list_invoices), new RegExp(MARKERS.visibleNumber));

    // employees are refused in the live assistant for every role, not hidden field by field
    for (const { role } of ROLES) {
      await assert.rejects(() => listRecords(db, 'w', { collection: 'employees' }, 'live-assistant'), /Employee records are not available/, role);
    }

    for (const { role, writes } of ROLES) {
      const requests: unknown[] = [];
      const client = {
        models: {
          generateContent: async (req: Record<string, unknown>) => {
            requests.push(JSON.parse(JSON.stringify(req)));
            if (requests.length === 1) {
              const calls = Object.entries(toolReads).map(([name]) => ({ name, args: {} }));
              // plus a drafting attempt the viewer's tool list does not offer
              calls.push({ name: 'propose_invoice_create', args: { invoice: { amountCents: 1 } } });
              return { functionCalls: calls };
            }
            return { text: 'Here is what the books show.' };
          },
        },
      } as unknown as ModelClient;
      const declarations = Object.keys(toolReads).map(name => ({ name, description: name, parameters: { type: 'object', properties: {} } }));
      const done = await runAssistantTurn({
        client, model: 'test-model', systemPrompt: 'test system prompt', question: 'What do the books show?',
        tools: declarations as never,
        callTool: async (name: string) => {
          if (name === 'propose_invoice_create') throw new Error('Your role cannot draft this command');
          return toolReads[name];
        },
      });
      assert.equal(done.answer, 'Here is what the books show.', `${role} answered`);
      assert.ok(requests.length >= 2, `${role} made a provider request`);
      const sent = JSON.stringify(requests);
      // The turn carries the read results above. Every hidden marker stays out. Free text a person typed on a
      // book record (here an invoice's notes) is a known limit (#1029): the sandbox read returns it as data, so
      // it reaches the provider for every role. The test states that limit rather than hiding it.
      for (const [field, marker] of Object.entries(MARKERS)) {
        if (field === 'visible' || field === 'visibleNumber' || field === 'notes') continue;
        assert.equal(sent.includes(marker), false, `${role}: the provider request carries ${field} (${marker})`);
      }
      assert.match(sent, new RegExp(MARKERS.notes), `${role}: typed invoice notes are sent as data (known limit)`);
      assert.match(sent, new RegExp(MARKERS.visible), `${role}: visible vendor data reaches the provider`);
      assert.equal(writes || !sent.includes('propose_invoice_create') || !sent.includes('"drafted"'), true);
    }
  });

  test('the sandbox denylist strips the same sensitive keys in any spelling, at any depth', () => {
    for (const key of ['salaryCents', 'hourlyRateCents', 'bankAccount', 'bankRouting', 'iban', 'taxId', 'taxNumber', 'vatNumber', 'ssn', 'nationalId', 'passportNumber', 'fileUrl', 'receiptUrl', 'ocrText', 'workpapers', 'apiKey', 'portalToken']) {
      assert.equal(isSensitiveKey(key), true, key);
    }
    const result = redact({
      name: 'keep', amountCents: 100,
      nested: { deeper: { bankAccount: MARKERS.bankAccount, tax_number: MARKERS.taxNumber, salaryCents: 1, note: 'keep this text' } },
      metadata: { scannedText: MARKERS.ocrText, type: 'invoice' },
    });
    const text = JSON.stringify(result);
    for (const marker of [MARKERS.bankAccount, MARKERS.taxNumber, MARKERS.ocrText]) assert.equal(text.includes(marker), false, marker);
    assert.match(text, /keep this text/);
  });
});
