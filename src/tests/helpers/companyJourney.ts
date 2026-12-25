/**
 * #1319 ANY-4: one fictional company taken through the real program: the real server over HTTP, its own commands, a real
 * PostgreSQL database. The steps are the ones the screens take (setup, import, invoice, bill, bank match, month close,
 * reports). Nothing here calculates a figure the test then expects: the expected ones are worked out by hand in each test.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { callApi, closeServer, liveApiEnv, listenOnRandomPort, restoreEnv } from './liveApiServer';
import { reportsAgree } from './reportsAgree';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { setSigningKeysForTests } from '../../server/auth/supabaseAuth';
import { quoteIdent } from '../../server/db/pg/sql';
import { addMissingLabels, suggestedLabels } from '../../lib/businessPresets';
import { withLabelRole } from '../../lib/labelRoles';
import { modulesForBusiness } from '../../lib/modules';
import type { ChartAccount, DimensionDefinition } from '../../types';

export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Labels = Record<string, string>;
/** One line of an entry: account code, amount (debit positive, smallest unit of the books' currency), labels. */
export type EntryLine = [code: string, amount: number, labels?: Labels];
/** One line of a document: the same, and what more the form saves on it (an item and its quantity). */
export type DocumentLine = [...EntryLine, more?: Row] | EntryLine;

export interface CompanySetup {
  name: string;
  /** kinds of business as the setup screen offers them */
  kinds: string[];
  currency: string;
  timezone: string;
  /** names for a label, and whether the person ticked "its own balance sheet" */
  labels: Record<string, { values: string[]; ownBalance?: boolean }>;
  /** labels the person adds to the suggested ones */
  extraLabels?: DimensionDefinition[];
}

const ROWS = ['bankLines', 'reconciliations', 'payments', 'transactions', 'journalEntries', 'invoices', 'bills', 'creditNotes', 'vendorCredits', 'estimates', 'purchaseOrders',
  'inventory', 'stockMoves', 'customers', 'vendors', 'budgets', 'projects', 'documents', 'dimensionNodes', 'taxRates', 'periods', 'notifications', 'outboxEvents', 'idempotencyKeys', 'auditLogs', 'chartAccounts'];

/** Sign-in tokens, signed as Supabase signs them now (a public key, not the shared secret). */
async function signInDesk(kid: string) {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  setSigningKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }] }));
  return (uid: string, email: string): Promise<string> => new SignJWT({ email, email_verified: true, aal: 'aal2', role: 'authenticated', user_metadata: { email_verified: true } })
    .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
    .setSubject(uid).setAudience('authenticated').setIssuer(`${process.env.SUPABASE_URL}/auth/v1`).setIssuedAt().setExpirationTime('1h').sign(privateKey);
}

/** The server, one signed-in owner, and that owner's companies. */
export async function startCompanies(label: string) {
  const env = liveApiEnv(label);
  const owner = randomUUID();
  const email = `${owner}@example.test`;
  const [{ getDb }, { createApp }, { checkLedgerHealth }] = await Promise.all([import('../../server/db/firestore'), import('../../../server'), import('../../server/services/ledgerHealthService')]);
  const db = getDb();
  const people = [owner];
  const signIn = await signInDesk(`any4-${owner}`);
  const open = async (uid: string, address: string) => {
    await db.pool.query("insert into auth.users (id,email,email_confirmed_at,raw_app_meta_data) values ($1::uuid,$2,now(),'{}'::jsonb)", [uid, address]);
    return signIn(uid, address);
  };
  const token = await open(owner, email);
  const { server, base } = await listenOnRandomPort(await createApp());
  const made: string[] = [];

  /** A command that may be refused: the status and the answer. */
  const send = async (workspaceId: string, name: string, input: Row, as = token) => {
    const answer = await callApi(base, 'POST', `/api/v1/commands/${name}`, { token: as, body: { workspaceId, input }, headers: { 'Idempotency-Key': randomUUID() } });
    return { status: answer.status, body: answer.json as Row };
  };

  async function company(setup: CompanySetup) {
    const opened = await send('', 'workspace.create', { name: setup.name, businessType: setup.kinds[0], currency: setup.currency });
    assert.ok(opened.status < 300, `workspace.create: ${JSON.stringify(opened.body)}`);
    const id = String(opened.body.data?.workspace?.id ?? '');
    assert.ok(id, `workspace.create says which books it opened: ${JSON.stringify(opened.body)}`);
    made.push(id);
    const run = async (name: string, input: Row, as?: string): Promise<Row> => {
      const answer = await send(id, name, input, as);
      assert.ok(answer.status < 300, `${name} answered ${answer.status}: ${JSON.stringify(answer.body)}`);
      return (answer.body.data ?? answer.body) as Row;
    };
    const refused = (name: string, input: Row, as?: string) => send(id, name, input, as);
    /** Someone with an account of their own, added to these books by their email. */
    const colleague = async (name: string) => {
      const uid = randomUUID();
      people.push(uid);
      const address = `${name}-${uid}@example.test`;
      const key = await open(uid, address);
      await run('workspace.addmember', { email: address });
      return { uid, token: key };
    };
    // a long play asks for more reports than one address may in a minute
    let asked = 0;
    const get = async (path: string, params: Record<string, string> = {}): Promise<Row> => {
      const answer = await callApi(base, 'GET', `${path}?${new URLSearchParams({ workspaceId: id, ...params })}`, { token, headers: { 'X-Forwarded-For': `10.1.${asked >> 8 & 255}.${asked++ & 255}` } });
      assert.equal(answer.status, 200, `${path} ${JSON.stringify(params)}: ${JSON.stringify(answer.json)}`);
      return answer.json as Row;
    };
    const rows = async (table: string): Promise<Row[]> => (await db.collection(table).where('workspaceId', '==', id).get()).docs.map(d => ({ ...d.data(), id: d.id }));

    // the setup screen's own order: labels and their names, the business, its modules, the ready-made accounts, done
    let labels = addMissingLabels(suggestedLabels(setup.kinds), setup.extraLabels ?? []);
    for (const [axis, choice] of Object.entries(setup.labels)) {
      assert.ok(labels.some(d => d.id === axis), `${axis} is one of the labels on offer`);
      if (choice.ownBalance) labels = withLabelRole(labels, axis, 'self-balancing');
    }
    await run('workspace.dimensionaxes', { dimensions: labels });
    const nodes = Object.entries(setup.labels).flatMap(([dimensionId, { values }]) => values.map(value => ({ id: value, dimensionId, description: value })));
    if (nodes.length) await run('workspace.dimensionnodes', { nodes });
    await run('workspace.settings', { businessType: setup.kinds[0], businessTypes: setup.kinds, name: setup.name, currency: setup.currency, timezone: setup.timezone, fiscalYearStartMonth: 1, fiscalYearStartDay: 1 });
    await run('workspace.modules', { modules: modulesForBusiness(setup.kinds) });
    await run('workspace.applytemplate', setup.kinds.length === 1 ? { templateId: setup.kinds[0] } : { templateIds: setup.kinds });
    await run('workspace.setupcomplete', {});

    let chart = new Map<string, ChartAccount>();
    const readChart = async () => { chart = new Map((await rows('chartAccounts')).map(a => [String(a.code), a as ChartAccount])); };
    await readChart();
    const account = (code: string) => {
      const found = chart.get(code);
      assert.ok(found, `account ${code} is in the chart: ${[...chart.keys()].join(', ')}`);
      return found.id;
    };
    /** The code of the one account of a category (the ready-made charts number them differently). */
    const codeOf = (category: string) => {
      const found = [...chart.values()].filter(a => a.category === category);
      assert.equal(found.length, 1, `one ${category} account: ${found.map(a => a.name).join(', ')}`);
      return String(found[0].code);
    };
    const addAccount = async (code: string, name: string, type: string, category: string) => { await run('chartaccount.create', { code, name, type, category }); await readChart(); };

    const importRows = (kind: string, list: Array<Record<string, string>>, more: Row = {}) => run('workspace.importrecords', { kind, rows: list, ...more });
    const idOf = async (table: string, name: string) => {
      const row = (await rows(table)).find(r => r.name === name);
      assert.ok(row, `${name} is in ${table}`);
      return row.id as string;
    };

    const entry = (date: string, description: string, lines: EntryLine[]) => run('journal.create', { transaction: {
      workspaceId: id, date, description, currency: setup.currency, status: 'completed', type: 'actual',
      lines: lines.map(([code, amountCents, dimensions]) => ({ accountId: account(code), amountCents, ...(dimensions ? { dimensions } : {}) })),
    } });

    /** An invoice as the form saves it. Each line: income account, amount before tax, labels. */
    const invoice = async (number: string, customer: string, date: string, dueDate: string, lines: DocumentLine[], more: Row = {}) => {
      const customerId = await idOf('customers', customer);
      const net = lines.reduce((sum, [, amount]) => sum + amount, 0);
      await run('document.post', { action: 'create', collection: 'invoices', docId: `${id}_${number}`, data: {
        number, customerId, customerName: customer, date, dueDate, status: 'sent', currency: setup.currency, amountCents: net + (Number(more.taxAmountCents) || 0),
        items: lines.map(([code, amount, dimensions, line], i) => ({ id: `l${i + 1}`, description: `Line ${i + 1}`, quantity: 1, rateCents: amount, amountCents: amount, accountId: account(code), ...(dimensions ? { dimensions } : {}), ...line })),
        ...more,
      } });
      return `${id}_${number}`;
    };
    /** A bill as the form saves it. */
    const bill = async (number: string, vendor: string, date: string, dueDate: string, lines: DocumentLine[], more: Row = {}) => {
      const vendorId = await idOf('vendors', vendor);
      const net = lines.reduce((sum, [, amount]) => sum + amount, 0);
      await run('document.post', { action: 'create', collection: 'bills', docId: `${id}_${number}`, data: {
        number, vendorId, vendorName: vendor, date, dueDate, status: 'approved', currency: setup.currency, amountCents: net + (Number(more.taxAmountCents) || 0),
        splits: lines.map(([code, amount, dimensions, line]) => ({ accountId: account(code), amountCents: amount, description: 'Line', ...(dimensions ? { dimensions } : {}), ...line })),
        ...more,
      } });
      return `${id}_${number}`;
    };

    /** The bank's file, read by the program's own reader and kept as waiting bank lines, as the import screen does it. */
    const importStatement = async (csv: string) => {
      const form = new FormData();
      form.append('workspaceId', id);
      form.append('file', new Blob([csv], { type: 'text/csv' }), 'statement.csv');
      const res = await fetch(`${base}/api/upload-bank-csv`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-LedgerFlow-Request': '1' }, body: form });
      const read = await res.json() as Array<{ date: string; description: string; amountCents: number }>;
      assert.equal(res.status, 200, JSON.stringify(read));
      await run('journal.bulk', { bankLines: read.map((line, i) => ({ id: `${id}_bank_${i + 1}`, date: line.date, description: line.description, amountCents: line.amountCents, status: 'pending', importFile: 'statement.csv', importRow: i + 2 })) });
      return read;
    };
    const bankLine = async (description: string) => {
      const line = (await rows('bankLines')).find(l => String(l.description).includes(description));
      assert.ok(line, `a bank line says ${description}`);
      return line;
    };
    /** Pay documents from a waiting bank line. */
    const payFromLine = async (description: string, documents: Array<[id: string, amount: number]>, bank = '1010') => run('reconciliations.banklinepay', {
      id: (await bankLine(description)).id, bankAccountId: account(bank), allocations: documents.map(([documentId, amountCents]) => ({ documentId, amountCents })),
    });
    const matches = () => get('/api/v1/transactions/bank-lines/matches');

    const report = (path: string, params: Record<string, string>) => get(`/api/v1/reports/${path}`, params);
    /** The same, each from an address of its own: one address may ask a hundred times a minute. */
    let asked = 0;
    const manyReports = async (path: string, params: Record<string, string>): Promise<Row> => {
      const { status, json } = await callApi(base, 'GET', `/api/v1/reports/${path}?${new URLSearchParams({ workspaceId: id, ...params })}`, { token, headers: { 'X-Forwarded-For': `198.51.101.${1 + ++asked % 250}` } });
      assert.equal(status, 200, `${path}: ${JSON.stringify(json)}`);
      return json as Row;
    };
    /** Balances by account code, in each account's usual direction, without the zero ones. */
    const byCode = (accounts: Row[], pick: (a: Row) => number): Record<string, number> => Object.fromEntries(accounts.map(a => [a.code, pick(a)] as const).filter(([, amount]) => amount !== 0).sort(([a], [b]) => String(a).localeCompare(String(b))));
    const trialBalance = async (asOfDate: string) => {
      const tb = await report('trial-balance', { asOfDate });
      assert.equal(tb.isBalanced, true, 'the trial balance balances');
      assert.equal(tb.totalDebit, tb.totalCredit);
      assert.deepEqual(tb.orphanedLines, []);
      return byCode(tb.accounts, a => a.debit - a.credit);
    };

    /**
     * What must hold in any company's books, whatever it does: the statements balance, the label columns add up to the
     * whole, each value's own balance sheet balances, cash moved is cash held, open documents are the control accounts.
     */
    const booksAgree = async (start: string, end: string, axis: string, values: string[], opts: { ownBalance?: boolean } = {}) => {
      const tb = await trialBalance(end);
      const balances = await report('balance-sheet', { endDate: end });
      assert.equal(balances.isBalanced, true, 'the balance sheet balances');
      const profit = await report('profit-and-loss', { startDate: start, endDate: end });
      const profitSince = await report('profit-and-loss', { startDate: '1970-01-01', endDate: end });
      assert.equal(balances.netIncome, profitSince.netIncome, 'the balance sheet carries the profit and loss');
      assert.equal(Object.values(tb).reduce((sum, amount) => sum + amount, 0), 0);

      const columns = await report('by-label', { dimensionId: axis, startDate: start, endDate: end });
      for (const figure of ['income', 'cogs', 'expense', 'netIncome'] as const) {
        assert.equal(columns.columns.reduce((sum: number, c: Row) => sum + c[figure], 0), figure === 'netIncome' ? profit.netIncome : profit[figure].total, `the ${axis} columns add up to the ${figure}`);
      }
      const sheets: Record<string, Row> = {};
      for (const value of values) {
        const own = await report('balance-sheet-by-label', { dimensionId: axis, value, endDate: end });
        sheets[value] = own.sheet;
        if (opts.ownBalance) assert.equal(own.sheet.isBalanced, true, `${value} has a balance sheet that balances: ${JSON.stringify(own.sheet)}`);
        sheets.notLabelled = own.notLabelled.sheet;
        const filtered = await report('balance-sheet', { endDate: end, labelDimension: axis, labelValue: value });
        assert.deepEqual([filtered.totalAssets, filtered.totalLiabilities, filtered.netIncome], [own.sheet.totalAssets, own.sheet.totalLiabilities, own.sheet.netIncome], `both ways to ask for ${value} answer the same`);
      }
      assert.equal(Object.values(sheets).reduce((sum, s) => sum + s.totalAssets, 0), balances.totalAssets, `the ${axis} balance sheets add up to the whole`);
      assert.equal(Object.values(sheets).reduce((sum, s) => sum + s.totalClaims, 0), balances.totalClaims);

      const flow = await report('cash-flow', { startDate: '1970-01-01', endDate: end });
      const cash = [...chart.values()].filter(a => a.category === 'Cash').reduce((sum, a) => sum + (balances.assets[a.id] || 0), 0);
      assert.equal(flow.netChange, cash, 'the cash flow is the change in cash');
      await reportsAgree({ report: manyReports, books: setup.currency, from: start, to: end, dimension: axis, story: () => setup.name });
      return { tb, balances, profit, columns, sheets, flow };
    };

    /** The nightly check of the books, run as of a day: what it found, as Data Health shows it. */
    const healthProblems = async (today: string): Promise<Row[]> => {
      const done = await checkLedgerHealth(db, id, new Date(`${today}T12:00:00Z`));
      assert.ok(done, 'the nightly check ran');
      const { ledgerHealth } = (await db.collection('workspaces').doc(id).get()).data() as Row;
      return done.problems === 0 ? [] : [ledgerHealth];
    };

    /** Reconcile an account to its statement with every entry up to that day ticked. */
    const reconcile = async (code: string, statementDate: string, statementBalanceCents: number) => {
      const accountId = account(code);
      const ticked = (await rows('transactions')).filter(t => String(t.date).slice(0, 10) <= statementDate && t.lines.some((l: Row) => l.accountId === accountId));
      await run('reconciliations.complete', { accountId, statementDate, statementBalanceCents, reconciledTransactionIds: ticked.map(t => t.id) });
    };
    const refusedAsClosed = async (date: string, lines: EntryLine[]) => {
      const late = await refused('journal.create', { transaction: { workspaceId: id, date, description: 'Too late', currency: setup.currency, lines: lines.map(([code, amountCents, dimensions]) => ({ accountId: account(code), amountCents, dimensions })) } });
      assert.ok(late.status >= 400 && /lock|closed/i.test(JSON.stringify(late.body)), `an entry in a closed month is refused: ${late.status} ${JSON.stringify(late.body)}`);
    };
    const closeMonth = (month: string) => run('period.close', { mode: 'hard', month });
    return { id, run, refused, colleague, get, rows, account, codeOf, addAccount, readChart, importRows, idOf, entry, invoice, bill, importStatement, bankLine, payFromLine, matches, report, trialBalance, booksAgree, byCode, healthProblems, reconcile, refusedAsClosed, closeMonth };
  }

  /** A group of books belongs to the person, not to one of its companies. */
  const groupSummary = async (params: Record<string, string>): Promise<Row> => {
    const answer = await callApi(base, 'GET', `/api/v1/reports/group-summary?${new URLSearchParams(params)}`, { token });
    assert.equal(answer.status, 200, `group summary: ${JSON.stringify(answer.json)}`);
    return answer.json as Row;
  };

  const stop = async () => {
    await closeServer(server);
    for (const table of ROWS) await db.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = any($1)`, [made]).catch(() => undefined);
    await db.pool.query(`delete from public."workspaceGroups" where data->>'ownerUid' = $1`, [owner]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.pool.query('delete from public.users where id = any($1)', [people]);
    await db.pool.query('delete from auth.users where id = any($1::uuid[])', [people]);
    setSigningKeysForTests(null);
    restoreEnv(env);
  };
  return { db, owner, base, token, company, groupSummary, stop };
}
export type Companies = Awaited<ReturnType<typeof startCompanies>>;
export type Company = Awaited<ReturnType<Companies['company']>>;
