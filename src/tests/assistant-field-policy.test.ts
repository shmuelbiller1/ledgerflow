/**
 * #1029 / #1319 Phase 4: the person/party field policies (src/server/services/assistantFieldPolicy.ts) classify every
 * field of the model types, read with the TypeScript checker, so inherited properties, nested objects, arrays of
 * objects and open index signatures are all seen, and the runtime projection drops whatever the policy does not
 * read.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import ts from 'typescript';
import type { Firestore } from '../server/db/firestore';
import { PERSON_PARTY_POLICIES, applyFieldPolicy, isReadablePath, type FieldPolicy } from '../server/services/assistantFieldPolicy';
import { partnerPolicyOf } from '../server/services/partnerRecordView';
import { READ_COLLECTIONS, getRecord, listRecords, searchRecords } from '../server/services/sandboxTools';

const MODEL_OF: Record<keyof typeof PERSON_PARTY_POLICIES, { file: string; name: string }> = {
  employees: { file: 'src/model/operations.ts', name: 'Employee' },
  vendors: { file: 'src/model/documents.ts', name: 'Vendor' },
  customers: { file: 'src/model/documents.ts', name: 'Customer' },
};

const program = ts.createProgram([...new Set(Object.values(MODEL_OF).map(m => path.resolve(m.file)))], {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true, noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true, jsx: ts.JsxEmit.ReactJSX,
});
const checker = program.getTypeChecker();

function interfaceType(file: string, name: string): ts.Type {
  const source = program.getSourceFile(path.resolve(file));
  assert.ok(source, `${file} is in the program`);
  const decl = source.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === name);
  assert.ok(decl, `interface ${name} in ${file}`);
  return checker.getTypeAtLocation(decl.name);
}

/** The object type a property holds (arrays unwrapped, null/undefined removed), or null for scalars and unions of them. */
function objectShape(checker: ts.TypeChecker, type: ts.Type): ts.Type | null {
  const nonNull = checker.getNonNullableType(type);
  const element = checker.isArrayType(nonNull) ? checker.getTypeArguments(nonNull as ts.TypeReference)[0] : nonNull;
  const parts = element.isUnion() ? element.types : [element];
  const objects = parts.filter(t => (t.flags & ts.TypeFlags.Object) !== 0 && !checker.isArrayType(t));
  if (objects.length === 0) return null;
  assert.equal(objects.length, 1, `a union of several object shapes needs its own review: ${checker.typeToString(element)}`);
  return objects[0];
}

/** Every problem with how `policy` classifies the properties of `type`. */
function classificationProblems(checker: ts.TypeChecker, type: ts.Type, policy: FieldPolicy, where: string): string[] {
  const problems: string[] = [];
  if (checker.getIndexInfosOfType(type).length > 0) {
    problems.push(`${where} has an open index signature (any key at all); it can only be hidden, never read`);
  }
  for (const prop of checker.getPropertiesOfType(type)) {
    const name = prop.getName();
    const at = `${where}.${name}`;
    if (!Object.hasOwn(policy, name)) { problems.push(`${at} is not classified: add 'read', 'hide' or a nested policy`); continue; }
    const rule = policy[name];
    if (rule === 'hide') continue;
    const propType = checker.getTypeOfSymbol(prop);
    const shape = objectShape(checker, propType);
    if (rule === 'read') {
      if (shape) problems.push(`${at} holds an object (${checker.typeToString(propType)}); give it a nested policy or hide it`);
      continue;
    }
    if (!shape) { problems.push(`${at} has a nested policy but holds no object`); continue; }
    problems.push(...classificationProblems(checker, shape, rule.read, at));
  }
  // a decision for a property the type does not have was reviewed against nothing: keep the policy and type in step
  const typed = new Set(checker.getPropertiesOfType(type).map(prop => prop.getName()));
  for (const name of Object.keys(policy)) if (!typed.has(name)) problems.push(`${where}.${name} is in the policy but not in the type`);
  return problems;
}

describe('#1029 person/party field policies', () => {
  test('every field of Employee, Vendor and Customer (nested and inherited too) has an explicit decision', () => {
    const problems: string[] = [];
    for (const [collection, { file, name }] of Object.entries(MODEL_OF)) {
      const type = interfaceType(file, name);
      assert.ok(checker.getPropertiesOfType(type).length > 10, `${name} properties were read`);
      problems.push(...classificationProblems(checker, type, PERSON_PARTY_POLICIES[collection as keyof typeof MODEL_OF], name));
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  test('the checker sees what a hand parser missed: open metadata and nested objects', () => {
    // a self-test of the classifier, so a later edit cannot quietly make it pass everything
    const vendor = interfaceType('src/model/documents.ts', 'Vendor');
    const relaxed: FieldPolicy = { ...PERSON_PARTY_POLICIES.vendors, metadata: 'read', bankDetails: 'read', contacts: { read: { name: 'read' } } };
    const problems = classificationProblems(checker, vendor, relaxed, 'Vendor').join('\n');
    assert.match(problems, /Vendor\.metadata holds an object/);
    assert.match(problems, /Vendor\.bankDetails holds an object/);
    assert.match(problems, /Vendor\.contacts\.email is not classified/);
  });

  test('inherited properties, nested interfaces and open index signatures are all checked', () => {
    // a self-contained program, so the classifier is shown to see `extends` and referenced interfaces
    const source = [
      'interface Secretive { [key: string]: unknown }',
      'interface Inner { label: string; pin: string }',
      'interface Base { id: string; recoveryPin: string }',
      'export interface Party extends Base { name: string; inner: Inner; list: Inner[]; extra?: Secretive }',
    ].join('\n');
    const file = path.resolve('virtual-party.ts');
    const host = ts.createCompilerHost({ strict: true, noEmit: true });
    const readFile = host.readFile.bind(host);
    const getSourceFile = host.getSourceFile.bind(host);
    host.readFile = name => (path.resolve(name) === file ? source : readFile(name));
    host.fileExists = name => path.resolve(name) === file || ts.sys.fileExists(name);
    host.getSourceFile = (name, version, ...rest) => (path.resolve(name) === file ? ts.createSourceFile(name, source, version) : getSourceFile(name, version, ...rest));
    const virtual = ts.createProgram([file], { strict: true, noEmit: true }, host);
    const vChecker = virtual.getTypeChecker();
    const decl = virtual.getSourceFile(file)!.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === 'Party')!;
    const problems = classificationProblems(vChecker, vChecker.getTypeAtLocation(decl.name), {
      id: 'read', name: 'read', inner: { read: { label: 'read' } }, list: { read: { label: 'read', pin: 'hide' } }, extra: { read: {} }, stale: 'hide',
    }, 'Party');
    assert.deepEqual(problems.sort(), [
      'Party.extra has an open index signature (any key at all); it can only be hidden, never read',
      'Party.inner.pin is not classified: add \'read\', \'hide\' or a nested policy',
      'Party.recoveryPin is not classified: add \'read\', \'hide\' or a nested policy',
      'Party.stale is in the policy but not in the type',
    ]);
  });

  test('pay, banking, tax identity, portal links and open metadata are hidden by policy', () => {
    const mustHide: Record<keyof typeof MODEL_OF, string[]> = {
      employees: ['salaryCents', 'hourlyRateCents', 'preTaxDeductionsCents', 'deductions', 'bankRouting', 'bankAccount', 'filingStatus', 'allowances', 'localTaxCode'],
      vendors: ['bankDetails', 'taxId', 'taxNumber', 'metadata'],
      customers: ['portalToken', 'portalTokenAt', 'metadata'],
    };
    for (const [collection, fields] of Object.entries(mustHide)) {
      const policy = PERSON_PARTY_POLICIES[collection as keyof typeof MODEL_OF] as FieldPolicy;
      for (const field of fields) assert.equal(policy[field], 'hide', `${collection}.${field}`);
      assert.ok((READ_COLLECTIONS as readonly string[]).includes(collection), `${collection} is a read collection`);
    }
  });

  test('the runtime projection keeps only what the policy reads, at every depth', () => {
    const record = {
      id: 'v1', name: 'Acme', email: 'ap@acme.test', newBankThing: 'NEW-SECRET', taxId: '12-3456789',
      bankDetails: { accountNumber: '000123' }, metadata: { importedIban: 'IL-SECRET' },
      contacts: [{ name: 'Dana', email: 'dana@acme.test', ssnLast4: '1120' }, 'not-an-object'],
      noteLog: [{ id: 'n1', text: 'called', at: '2026-12-01', secretNote: 'x' }],
      tags: ['a', 'b'], address: { street: 'object where a string was reviewed' },
    };
    assert.deepEqual(applyFieldPolicy(record, PERSON_PARTY_POLICIES.vendors), {
      id: 'v1', name: 'Acme', email: 'ap@acme.test',
      contacts: [{ name: 'Dana', email: 'dana@acme.test' }],
      noteLog: [{ id: 'n1', at: '2026-12-01' }],
      tags: ['a', 'b'],
    });
    const employee = applyFieldPolicy({ name: 'Lee', ptoTaken: [{ date: '2026-11-03', hours: 8, note: 'surgery' }], salaryCents: 9 }, PERSON_PARTY_POLICIES.employees);
    assert.deepEqual(employee, { name: 'Lee', ptoTaken: [{ date: '2026-11-03', hours: 8 }] });
  });

  test('a time entry keeps its own rate when read, while person, pay run and workspace rates stay hidden', async () => {
    const policy = partnerPolicyOf('timeEntries');
    assert.ok(policy);
    const row = { id: 't1', workspaceId: 'w', kind: 'timeEntry', date: '2026-12-01', minutes: 60, description: 'Work', billable: true, rateCents: 12500, person: 'u1', paidRunId: 'run-1', workspaceRates: { people: 1 } };
    assert.deepEqual(applyFieldPolicy(row, policy), { id: 't1', date: '2026-12-01', minutes: 60, description: 'Work', billable: true, rateCents: 12500 });
    const listed = await listRecords(fakeDb([row]).db, 'w', { collection: 'timeEntries' }, 'partner');
    assert.equal(listed.records[0].rateCents, 12500, 'the connected assistant reads the entry rate again');
    for (const hidden of ['person', 'paidRunId', 'workspaceRates']) assert.equal(hidden in listed.records[0], false, hidden);
  });

  test('readable paths: only scalar read fields, through nested policies', () => {
    const p = PERSON_PARTY_POLICIES.vendors;
    assert.equal(isReadablePath('name', p), true);
    assert.equal(isReadablePath('contacts.email', p), true);
    for (const hidden of ['taxId', 'bankDetails', 'bankDetails.accountNumber', 'metadata.memo', 'notes', 'is1099', 'contacts', 'contacts.ssnLast4', 'noteLog.text', 'noteLog.text.x', 'newBankThing']) {
      assert.equal(isReadablePath(hidden, p), false, hidden);
    }
  });
});

// A fake data layer: records the filters it was asked for and returns the given rows.
function fakeDb(rows: Array<Record<string, unknown>>) {
  const calls: string[] = [];
  const query = {
    where: (field: string) => { calls.push(`where:${field}`); return query; },
    orderBy: (field: unknown) => { calls.push(`orderBy:${String(field)}`); return query; },
    limit: () => query, startAfter: () => query,
    count: () => ({ get: async () => ({ data: () => ({ count: rows.length }) }) }),
    get: async () => ({ docs: rows.map(({ id, ...data }) => ({ id: String(id), data: () => data })) }),
  };
  const doc = (id: string) => ({ get: async () => {
    const row = rows.find(r => r.id === id);
    return { exists: Boolean(row), id, data: () => (row ? (({ id: _drop, ...data }) => data)(row) : undefined) };
  } });
  return { db: { collection: () => ({ ...query, doc }) } as unknown as Firestore, calls };
}

describe('#1029 the sandbox read tools apply the policy', () => {
  const vendorRow = {
    id: 'v1', workspaceId: 'w', name: 'Acme', newBankThing: 'NEW-SECRET', taxId: 'TAX-SECRET',
    metadata: { importedIban: 'IBAN-SECRET' }, contacts: [{ name: 'Dana', ssnLast4: 'SSN-SECRET' }],
  };

  test('list, get and search return no unreviewed field', async () => {
    const { db } = fakeDb([vendorRow]);
    const outputs = [
      await listRecords(db, 'w', { collection: 'vendors' }),
      await getRecord(db, 'w', { collection: 'vendors', id: 'v1' }),
      await searchRecords(db, 'w', { text: 'acme', collections: ['vendors'] }),
    ];
    for (const out of outputs) {
      const text = JSON.stringify(out);
      assert.match(text, /"Acme"/);
      for (const secret of ['NEW-SECRET', 'TAX-SECRET', 'IBAN-SECRET', 'SSN-SECRET']) assert.ok(!text.includes(secret), `${secret} in ${text}`);
    }
  });

  test('a field outside the policy cannot be filtered, sorted, selected or searched', async () => {
    const { db, calls } = fakeDb([vendorRow]);
    for (const attempt of [
      { collection: 'vendors', where: [{ field: 'newBankThing', op: '>=', value: 'N' }], count: true },
      { collection: 'vendors', where: [{ field: 'metadata.importedIban', op: '==', value: 'x' }] },
      { collection: 'vendors', orderBy: { field: 'contacts' } },
      { collection: 'employees', fields: ['ptoTaken.note'] },
      { collection: 'customers', orderBy: { field: 'metadata' } },
    ]) {
      await assert.rejects(listRecords(db, 'w', attempt), /not readable/, JSON.stringify(attempt));
    }
    assert.deepEqual(calls, [], 'a refused field never reached the data layer');
    // search does not match inside a hidden field: the text only appears in metadata
    const found = await searchRecords(db, 'w', { text: 'IBAN-SECRET', collections: ['vendors'] });
    assert.deepEqual(found.matches, []);
  });

  test('both modes refuse to page by a nested value (the cursor would carry it to the model)', async () => {
    // `number` is readable in both modes; here a record holds an object under it, with sensitive data inside
    const nested = () => fakeDb([
      { id: 'a', workspaceId: 'w', number: { supplierIban: 'IBAN-IN-CURSOR', bankDetails: { accountNumber: '000123' } } },
      { id: 'b', workspaceId: 'w', number: 'INV-2' },
    ]).db;
    for (const policy of [undefined, 'live-assistant'] as const) {
      await assert.rejects(listRecords(nested(), 'w', { collection: 'invoices', orderBy: { field: 'number' }, limit: 1 }, policy), /non-scalar/, String(policy));
    }
    // a writer/sandbox sort on a name the denylist does not know (`items`) is stopped by the same rule
    const items = fakeDb([{ id: 'a', workspaceId: 'w', items: [{ supplierIban: 'IBAN-IN-CURSOR' }] }, { id: 'b', workspaceId: 'w', items: [] }]).db;
    await assert.rejects(listRecords(items, 'w', { collection: 'invoices', orderBy: { field: 'items' }, limit: 1 }), /non-scalar/);
    // on a person/party collection a parent object is refused before any read: it is not a readable path
    for (const field of ['bankDetails', 'contacts', 'metadata']) {
      await assert.rejects(listRecords(items, 'w', { collection: 'vendors', orderBy: { field }, limit: 1 }), /not readable/, field);
    }
    await assert.rejects(listRecords(items, 'w', { collection: 'employees', orderBy: { field: 'deductions' }, limit: 1 }), /not readable/);
    // a scalar sort still pages, in both modes, and the cursor holds only that scalar and the id
    for (const policy of [undefined, 'live-assistant'] as const) {
      const { db } = fakeDb([{ id: 'a', workspaceId: 'w', number: 'INV-1' }, { id: 'b', workspaceId: 'w', number: 'INV-2' }]);
      const page = await listRecords(db, 'w', { collection: 'invoices', orderBy: { field: 'number' }, limit: 1 }, policy);
      assert.ok(page.nextCursor, String(policy));
      assert.deepEqual(JSON.parse(Buffer.from(page.nextCursor, 'base64url').toString('utf8')), ['INV-1', 'a']);
    }
  });
});
