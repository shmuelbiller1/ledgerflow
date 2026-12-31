/**
 * The rules of closing, and a play of them: books for three companies and three people, a second calculation of who may do
 * what on which day and what every account holds, and the check after every step. closing-play-postgres.test.ts tells what
 * is played; backup-play-postgres.test.ts plays the same with backups made and restored on the way.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Companies, Row } from './companyJourney';
import { callApi } from './liveApiServer';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { dice } from './dice';
import { RESTORE_COLLECTIONS } from '../../server/services/workspaceRestoreService';

const MONTHS = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03'];
const YEAR_END = '2025-12-31';
const BOOKS = ['USD', 'EUR', 'JPY', 'KWD'];
const FIRMS = ['HARBOR', 'QUARRY', 'PIER'];
const BRANCH: Record<string, string> = { HARBOR: 'PIER' }; // Pier belongs to Harbor; closed with it only when asked
const CODES = ['1010', '1200', '2000', '4000', '5000'];
const PROFIT = ['4000', '5000'];

const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const max = (...days: string[]) => days.reduce((a, b) => (a > b ? a : b), '');

/** How far something is closed: for everybody, for the bookkeeper, and the days that are open again. */
interface Lock { all: string; books: string; open?: [from: string, to: string] }
interface Entry { id: string; date: string; firm: string; amounts: Record<string, number>; draft: boolean; undone: boolean; invoice?: boolean; said?: string; back?: boolean }
/** An invoice that was sent, and what is still to be paid on it. */
interface Sold { id: string; number: string; date: string; firm: string; left: number }
interface Who { name: 'Owner' | 'Ada' | 'Bo'; token: string }

export async function playClosing(app: Companies, seed: number, play: { steps: number; backups?: boolean }) {
  const { next, upTo, pick } = dice(seed);
  const books = BOOKS[(seed - 1) % BOOKS.length];
  /** New books with their owner; the free plan is for one person and two companies. */
  const open = async (name: string) => {
    const made = await app.company({ name, currency: books, timezone: 'UTC', labels: {}, kinds: ['holding_company'] } as never);
    await app.db.collection('workspaces').doc(made.id).update({ plan: 'growth' });
    return made;
  };
  let c = await open(`Tern & Alder ${seed}`);
  await c.run('workspace.dimensionnodes', { nodes: FIRMS.map(id => ({ id, dimensionId: 'world', description: `${id} Ltd`, ...(id === 'PIER' ? { parentId: 'HARBOR' } : {}) })) });
  const [owner, accountant, bookkeeper]: Who[] = [{ name: 'Owner', token: app.token }, { name: 'Ada', token: '' }, { name: 'Bo', token: '' }];
  let accountId: Record<string, string> = {}, codeOf: Record<string, string> = {};
  /** An accountant and a bookkeeper join the books that are open now, and its accounts are read. */
  const people = async () => {
    for (const [who, role] of [[accountant, 'accountant'], [bookkeeper, 'bookkeeper']] as const) {
      const { uid, token } = await c.colleague(who.name.toLowerCase());
      await c.run('workspace.updaterole', { targetUid: uid, role });
      who.token = token;
    }
    accountId = Object.fromEntries((await c.rows('chartAccounts')).map(a => [String(a.code), String(a.id)]));
    codeOf = Object.fromEntries(Object.entries(accountId).map(([code, id]) => [id, code]));
  };
  await people();
  let customerId = '';
  if (play.backups) { await c.run('customer.create', { customer: { name: 'Ivy Lane Books' } }); customerId = await c.idOf('customers', 'Ivy Lane Books'); }

  const steps: string[] = [];
  const story = () => `seed ${seed} (${books}):\n  ${steps.join('\n  ')}`;
  let entries: Entry[] = [], sold: Sold[] = [];
  const none = (): Lock => ({ all: '', books: '' });
  let locks: Record<string, Lock> = { '': none(), ...Object.fromEntries(FIRMS.map(f => [f, none()])) };
  /** What each account held on the last day of a month when the whole books were closed for it. */
  let atClose = new Map<string, Record<string, number>>();
  /** Backups made so far: the file, every record as it was, and this calculation as it stood. */
  type Then = { entries: Entry[]; sold: Sold[]; locks: Record<string, Lock>; atClose: Map<string, Record<string, number>>; yearOnFile: number | null; versions: number };
  const kept: Array<{ file: Row; records: Record<string, Row[]>; was: Then }> = [];
  const TABLES = [...new Set(RESTORE_COLLECTIONS.map(t => t.coll))].sort(byCodeUnit);
  const records = async () => Object.fromEntries(await Promise.all(TABLES.map(async table => [table, (await app.db.collection(table).where('workspaceId', '==', c.id).get()).docs.map(d => { const { id = d.id, ...data } = d.data() as Row; return { row: d.id, says: id, ...data } as Row; }).sort((a, b) => (a.row < b.row ? -1 : 1))] as const))) as Record<string, Row[]>;
  let yearOnFile: number | null = null, versions = 0, pressed = 0, numbers = 0;

  const someDay = (from = MONTHS[0]) => { const m = pick(MONTHS.filter(x => x >= from))!; return `${m}-${String(upTo(Number(lastDay(m).slice(8)))).padStart(2, '0')}`; };
  const mayClose = (who: Who) => who !== bookkeeper;
  const shutBy = (lock: Lock, day: string, who: Who) => !(lock.open && day >= lock.open[0] && day <= lock.open[1]) && (day <= lock.all || (!mayClose(who) && day <= lock.books));
  const shut = (day: string, firm: string, who: Who) => shutBy(locks[''], day, who) || (firm !== '' && shutBy(locks[firm], day, who));
  /** A draft without a company could be any company's, so it keeps every company from closing (periodCloseService). */
  const drafts = (firm: string, within: (day: string) => boolean) => entries.some(e => e.draft && (!firm || !e.firm || e.firm === firm) && within(e.date) && !(firm && shutBy(locks[''], e.date, owner)));
  /** A day that is open for a while and closes when that ends, the books being closed `through` then. */
  const openAgain = (lock: Lock, day: string, through = '') => Boolean(lock.open && day >= lock.open[0] && day <= lock.open[1] && day <= max(lock.all, lock.books, through));
  const held = (upToDay: string, firm?: string, from = '') => {
    const sums: Record<string, number> = {};
    for (const e of entries) if (!e.draft && e.date <= upToDay && e.date >= from && (firm === undefined || e.firm === firm)) for (const [code, cents] of Object.entries(e.amounts)) sums[code] = (sums[code] ?? 0) + cents;
    return Object.fromEntries(Object.entries(sums).filter(([, cents]) => cents !== 0));
  };
  /** What every closed month holds, by account and company. */
  const closedFigures = (list: Entry[]) => {
    const sums: Record<string, number> = {};
    for (const e of list) if (!e.draft && shut(e.date, e.firm, owner)) for (const [code, cents] of Object.entries(e.amounts)) { const key = `${e.date.slice(0, 7)} ${code} ${e.firm}`; sums[key] = (sums[key] ?? 0) + cents; }
    return JSON.stringify(Object.entries(sums).filter(([, cents]) => cents !== 0).sort(([a], [b]) => byCodeUnit(a, b)));
  };
  const profitOf = (from: string, to: string, firm?: string) => 0 - PROFIT.reduce((sum, code) => sum + (held(to, firm, from)[code] ?? 0), 0);

  /** Everybody has an address of their own: a hundred requests a minute is what one address may ask. */
  const address = () => ({ 'X-Forwarded-For': `198.51.100.${1 + ++pressed % 250}` });
  const ask = async (path: string, params: Record<string, string> = {}) => {
    const { status, json } = await callApi(app.base, 'GET', `${path}?${new URLSearchParams({ workspaceId: c.id, ...params })}`, { token: app.token, headers: address() });
    assert.equal(status, 200, `${path} ${JSON.stringify(json)}\n${story()}`);
    return json as Row;
  };
  const report = (name: string, params: Record<string, string>) => ask(`/api/v1/reports/${name}`, params);
  /** One press; it must be accepted exactly when the rules say so. */
  const press = async (who: Who, said: string, name: string, input: Row, allowed: boolean): Promise<Row | null> => {
    const { status, json } = await callApi(app.base, 'POST', `/api/v1/commands/${name}`, { token: who.token, body: { workspaceId: c.id, input }, headers: { 'Idempotency-Key': randomUUID(), ...address() } });
    const answer = json as Row, ok = status < 300;
    steps.push(`${who.name}: ${said}: ${ok ? 'done' : `${status} ${answer?.message ?? answer?.error}`}`);
    assert.ok(status < 500 && status !== 429, `a press failed (${status}) ${JSON.stringify(answer)}\n${story()}`);
    assert.equal(ok, allowed, `${said} by ${who.name} should be ${allowed ? 'accepted' : 'refused'}\n${story()}`);
    return ok ? (answer.data ?? answer) as Row : null;
  };
  const someone = () => pick([owner, owner, accountant, bookkeeper, bookkeeper])!;
  const amountsOf = (): Record<string, number> => {
    const [a, b] = [pick(CODES)!, pick(CODES)!], cents = upTo(90_000);
    return a === b ? { 1010: cents, 4000: -cents } : { [a]: cents, [b]: -cents };
  };
  const linesOf = (amounts: Record<string, number>, firm: string) => Object.entries(amounts).map(([code, amountCents]) => ({ accountId: accountId[code], amountCents, ...(firm ? { dimensions: { world: firm } } : {}) }));
  const idIn = (told: Row) => String((told.transaction ?? told).id ?? told.transactionId);
  const say = (e: { date: string; firm: string }) => `${e.date}${e.firm ? ` of ${e.firm}` : ''}`;

  const scenes: Record<string, () => Promise<unknown>> = {
    post: async () => {
      const who = someone(), e = { date: someDay(), firm: pick(['', ...FIRMS])!, amounts: amountsOf(), draft: next() < 0.12, undone: false }, said = `Work ${++numbers}`;
      const told = await press(who, `${e.draft ? 'a draft' : 'an entry'} on ${say(e)}`, 'journal.create', { transaction: { workspaceId: c.id, date: e.date, description: said, currency: books, status: e.draft ? 'draft' : 'completed', type: 'actual', lines: linesOf(e.amounts, e.firm) } }, !shut(e.date, e.firm, who));
      if (told) entries.push({ ...e, id: idIn(told), said });
    },
    draftInvoice: async () => {
      const who = someone(), e = { date: someDay(), firm: pick(['', ...FIRMS])!, amounts: {}, draft: true, undone: false, invoice: true }, cents = upTo(90_000), number = `D-${++numbers}`, id = `${c.id}_${number}`;
      const told = await press(who, `a draft invoice on ${say(e)}`, 'document.post', { action: 'create', collection: 'invoices', docId: id, data: {
        number, customerName: 'Ivy Lane Books', date: e.date, dueDate: '2026-06-30', status: 'draft', currency: books, amountCents: cents,
        items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: cents, amountCents: cents, accountId: accountId['4000'], ...(e.firm ? { dimensions: { world: e.firm } } : {}) }],
      } }, !shut(e.date, e.firm, who));
      if (told) entries.push({ ...e, id });
    },
    undo: async () => {
      const e = pick(entries.filter(x => !x.draft && !x.undone));
      if (!e) return;
      const who = someone(), date = next() < 0.5 ? e.date : someDay(e.date.slice(0, 7)), again = next() < 0.4;
      if (date < e.date) return;
      const amounts = amountsOf(), said = `Work ${++numbers}`;
      const told = await press(who, `${again ? 'corrects' : 'reverses'} the entry of ${say(e)} on ${date}`, 'journal.reverse', { id: e.id, reversalDate: date, reason: 'Wrong amount', ...(again ? { replacement: { date, description: said, lines: linesOf(amounts, e.firm) } } : {}) }, !shut(date, e.firm, who));
      if (!told) return;
      e.undone = true;
      entries.push({ id: String(told.reversal?.id), date, firm: e.firm, amounts: Object.fromEntries(Object.entries(e.amounts).map(([k, v]) => [k, -v])), draft: false, undone: true });
      if (again) entries.push({ id: String(told.replacement?.id), date, firm: e.firm, amounts, draft: false, undone: false, said });
    },
    dropDraft: async () => {
      const e = pick(entries.filter(x => x.draft));
      if (!e) return;
      const who = someone(); // an invoice that was never sent is nobody's figure: it may always go
      if (await press(who, `removes the draft ${e.invoice ? 'invoice ' : ''}of ${say(e)}`, e.invoice ? 'invoice.delete' : 'journal.delete', { id: e.id }, Boolean(e.invoice) || !shut(e.date, e.firm, who))) entries.splice(entries.indexOf(e), 1);
    },
    close: async () => {
      const who = someone(), firm = next() < 0.5 ? pick(FIRMS)! : '', month = pick(MONTHS)!, end = lastDay(month), all = next() < 0.55, beneath = Boolean(BRANCH[firm]) && next() < 0.5;
      const book = locks[''];
      const through = (lock: Lock) => (all ? max(book.all, lock.all) : max(book.all, book.books, lock.all, lock.books));
      // what is closed that far already stays as it is
      const closing = (beneath ? [firm, BRANCH[firm]] : [firm]).filter(one => through(locks[one]) < end);
      const waiting = closing.some(one => drafts(one, day => (day <= end && day > through(locks[one])) || Boolean(locks[one].open && locks[one].open![0] <= end && openAgain(locks[one], day, end))));
      const ok = await press(who, `closes ${month}${all ? '' : ' for the bookkeeper'}${firm ? ` of ${firm}` : ''}${beneath ? ' and its branch' : ''}`, 'period.close', { month, mode: all ? 'hard' : 'soft', ...(firm ? { world: firm } : {}), ...(beneath ? { beneath } : {}) }, mayClose(who) && closing.length > 0 && !waiting);
      if (!ok) return;
      for (const one of closing) { const lock = locks[one]; locks[one] = { all: all ? end : lock.all, books: max(lock.books, end), open: lock.open && lock.open[0] <= end ? undefined : lock.open }; }
      if (!firm) atClose.set(month, held(end));
    },
    reopen: async () => {
      const who = pick([owner, accountant])!, firm = next() < 0.5 ? pick(FIRMS)! : '', month = pick(MONTHS)!, end = lastDay(month), before = dayBefore(`${month}-01`), beneath = Boolean(BRANCH[firm]) && next() < 0.5;
      const lock = locks[firm], book = locks[''], branch = beneath && max(locks[BRANCH[firm]].all, locks[BRANCH[firm]].books) > before ? BRANCH[firm] : '';
      // a company's month that is closed only because the whole books are has nothing of its own to open
      const all = max(lock.all, book.all) >= end || Boolean(branch && locks[branch].all > before);
      const closed = Boolean(branch) || (max(lock.all, lock.books, book.all, book.books) >= end && max(lock.all, lock.books) > before);
      const ok = await press(who, `opens ${month}${firm ? ` of ${firm}` : ''}${beneath ? ' and its branch' : ''} again`, 'period.reopen', { month, reason: 'A bill came late', ...(firm ? { world: firm } : {}), ...(beneath ? { beneath } : {}) }, closed && (!all || who === owner));
      if (!ok) return;
      for (const one of branch ? [firm, branch] : [firm]) locks[one] = { ...locks[one], all: locks[one].all > before ? before : locks[one].all, books: locks[one].books > before ? before : locks[one].books };
      if (!firm && YEAR_END > locks[''].all) yearOnFile = null;
    },
    openSomeDays: async () => {
      const who = someone(), firm = next() < 0.45 ? pick(FIRMS)! : '', lock = locks[firm], through = max(lock.all, lock.books);
      const from = someDay(), to = [from, `${from.slice(0, 8)}28`, lastDay(from.slice(0, 7))][upTo(3) - 1];
      if (to < from) return;
      const until = to > through ? through : to; // one stretch at a time: the days open until now close again
      const stuck = drafts(firm, day => openAgain(lock, day) && !(day >= from && day <= until));
      const ok = await press(who, `opens ${from} to ${to}${firm ? ` of ${firm}` : ''} for a while`, 'period.unlock', { fromDate: from, toDate: to, reason: 'A bill came late', ...(firm ? { world: firm } : {}) }, mayClose(who) && Boolean(through) && from <= through && (!(lock.all && from <= lock.all) || who === owner) && !stuck);
      if (ok) lock.open = [from, until];
    },
    shutThoseDays: async () => {
      const who = someone(), firm = pick(['', ...FIRMS])!;
      if (await press(who, `closes the days that were open${firm ? ` of ${firm}` : ''}`, 'period.relock', firm ? { world: firm } : {}, mayClose(who) && Boolean(locks[firm].open) && !drafts(firm, day => openAgain(locks[firm], day)))) locks[firm].open = undefined;
    },
    closeYear: async () => {
      const who = pick([owner, owner, owner, accountant])!, lock = locks[''];
      const waiting = drafts('', day => (day <= YEAR_END && day > lock.all) || (lock.open !== undefined && lock.open[0] <= YEAR_END && openAgain(lock, day, YEAR_END)));
      const told = await press(who, 'closes the year 2025', 'period.yearclose', { closingDate: YEAR_END, lockPeriod: true }, who === owner && lock.all < YEAR_END && !waiting);
      if (!told) return;
      assert.equal(told.year.netIncome, profitOf('2025-01-01', YEAR_END), `the profit of the year\n${story()}`);
      // a year that is closed is closed: days opened before it do not stay open
      locks[''] = { ...lock, all: YEAR_END, open: lock.open && lock.open[0] <= YEAR_END ? undefined : lock.open };
      yearOnFile = told.year.netIncome; versions += 1;
    },
  };
  const BACKUP_SCENES: typeof scenes = {
    sell: async () => {
      const who = someone(), date = someDay(), firm = pick(['', ...FIRMS])!, cents = upTo(90_000), number = `S-${++numbers}`, id = `${c.id}_${number}`;
      if (!await press(who, `sells for ${cents} on ${say({ date, firm })}`, 'document.post', { action: 'create', collection: 'invoices', docId: id, data: {
        number, customerId, customerName: 'Ivy Lane Books', date, dueDate: '2026-06-30', status: 'sent', currency: books, amountCents: cents,
        items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: cents, amountCents: cents, accountId: accountId['4000'], ...(firm ? { dimensions: { world: firm } } : {}) }],
      } }, !shut(date, firm, who))) return;
      sold.push({ id, number, date, firm, left: cents });
      entries.push({ id: '', date, firm, amounts: { 1190: cents, 4000: -cents }, draft: false, undone: true });
    },
    collect: async () => {
      const s = pick(sold.filter(x => x.left > 0));
      if (!s) return;
      const who = someone(), date = someDay(s.date.slice(0, 7)), cents = next() < 0.4 ? s.left : upTo(s.left);
      if (date < s.date) return;
      if (!await press(who, `is paid ${cents} of ${s.left} on ${s.number} on ${say({ date, firm: s.firm })}`, 'payment.receive', {
        amountCents: cents, paymentDate: date, cashAccountId: accountId['1010'], customerId, entityName: 'Ivy Lane Books', allocations: [{ documentId: s.id, documentType: 'invoice', amountCents: cents }],
      }, !shut(date, s.firm, who))) return;
      s.left -= cents;
      entries.push({ id: '', date, firm: s.firm, amounts: { 1010: cents, 1190: -cents }, draft: false, undone: true });
    },
    backup: async () => {
      const file = await ask(`/api/v1/workspaces/${c.id}/export`, { format: 'json' });
      steps.push(`Owner: makes backup ${kept.push({ file, records: await records(), was: structuredClone({ entries, sold, locks, atClose, yearOnFile, versions }) })}`);
    },
    restore: async () => {
      const from = pick(kept);
      if (!from) return;
      const { was } = from, now = max(locks[''].all, locks[''].books);
      const files = next() < 0.12 ? { ...from.file, transactions: [] } : from.file; // now and then somebody changed the file
      const whole = files === from.file && now <= max(was.locks[''].all, was.locks[''].books) && closedFigures(entries) === closedFigures(was.entries);
      if (!await press(owner, `restores backup ${kept.indexOf(from) + 1}${files === from.file ? '' : ', which was changed'}`, 'workspace.restorebackup', { backup: files }, whole)) return;
      assert.deepEqual(await records(), from.records, `every record is as it was in the backup\n${story()}`);
      const open = locks;
      ({ entries, sold, locks, atClose, yearOnFile, versions } = structuredClone(was));
      // months close again as far as either had them, and days open for a while are those of the books, not of the backup
      for (const [firm, lock] of Object.entries(open)) locks[firm] = { all: max(lock.all, locks[firm].all), books: max(lock.books, locks[firm].books), open: lock.open };
      for (const e of entries) e.back = true;
    },
    newBooks: async () => {
      const { status, json } = await callApi(app.base, 'GET', '/api/v1/account/archive', { token: app.token, headers: address() });
      assert.equal(status, 200, JSON.stringify(json).slice(0, 300));
      const old = c.id, archive = { ...json as Row, workspaces: (json as Row).workspaces.filter((w: Row) => w.id === old) };
      c = await open(`${old} again`);
      await press(owner, 'goes on in new books, from the archive', 'account.importarchive', { archive, from: old }, true);
      await people();
      const byName = async (table: string, name: string) => new Map((await c.rows(table)).map(row => [String(row[name]), String(row.id)]));
      const [bySaid, byNumber] = [await byName('transactions', 'description'), await byName('invoices', 'number')];
      customerId = (await byName('customers', 'name')).get('Ivy Lane Books')!;
      for (const s of sold) s.id = byNumber.get(s.number)!;
      for (const e of entries) { e.id = (e.invoice ? byNumber.get(e.id.split('_').at(-1)!) : bySaid.get(e.said ?? '')) ?? ''; e.back = true; assert.ok(e.id || e.undone, `${say(e)} came along\n${story()}`); }
      for (const lock of Object.values(locks)) lock.open = undefined;
      kept.length = 0;
    },
  };
  if (play.backups) Object.assign(scenes, BACKUP_SCENES);
  const often = ['post', 'post', 'post', 'post', 'post', 'post', 'undo', 'undo', 'undo', 'draftInvoice', 'dropDraft', 'dropDraft', 'dropDraft', 'close', 'close', 'close', 'reopen', 'openSomeDays', 'openSomeDays', 'shutThoseDays', 'closeYear', ...(play.backups ? ['sell', 'sell', 'sell', 'collect', 'collect', 'backup', 'backup', 'restore', 'restore', 'restore', 'newBooks'] : [])];

  const holds = async () => {
    for (const e of entries) if (e.draft && !e.back) assert.ok(!shut(e.date, e.firm, owner), `the draft of ${say(e)} is stuck\n${story()}`);
    const day = pick([someDay(), YEAR_END, lastDay(pick(MONTHS)!)])!, from = someDay(), to = someDay(from.slice(0, 7)), firm = pick([undefined, ...FIRMS]);
    const label: Record<string, string> = firm ? { labelDimension: 'world', labelValue: firm } : {};
    const tb = await report('trial-balance', { asOfDate: day, ...label });
    assert.deepEqual(c.byCode(tb.accounts, a => a.debit - a.credit), held(day, firm), `the trial balance on ${day}${firm ? ` of ${firm}` : ''}\n${story()}`);
    if (from <= to) assert.equal((await report('profit-and-loss', { startDate: from, endDate: to, ...label })).netIncome, profitOf(from, to, firm), `the profit from ${from} to ${to}${firm ? ` of ${firm}` : ''}\n${story()}`);
    const sheet = await report('balance-sheet', { endDate: day, ...label });
    assert.equal(sheet.netIncome, profitOf('', day, firm), `the profit carried on the balance sheet of ${day}\n${story()}`);
    const month = pick([...atClose.keys()]);
    if (month) {
      const then = atClose.get(month)!, now = held(lastDay(month)), check = await ask(`/api/v1/workspaces/${c.id}/periods/${month}/balance-check`);
      const changed = [...CODES, '1190'].map(code => [code, (now[code] ?? 0) - (then[code] ?? 0)] as const).filter(([, by]) => by !== 0);
      assert.deepEqual((check.changes as Row[]).map(x => [codeOf[x.accountId], x.differenceCents] as const).sort(([a], [b]) => byCodeUnit(a, b)), changed.map(x => [...x] as const).sort(([a], [b]) => byCodeUnit(a, b)), `what changed in ${month} since it was closed\n${story()}`);
    }
    const { closings } = await ask('/api/v1/transactions/period-closings') as { closings: Row[] };
    assert.equal(closings.length, versions, `each closing of the year is kept\n${story()}`);
    const current = closings.filter(x => x.status === 'current');
    assert.deepEqual(current.map(x => x.profitAndLoss.netIncome), yearOnFile === null ? [] : [yearOnFile], `the year on file\n${story()}`);
  };

  for (let i = 0; i < 8; i += 1) await scenes.post();
  await holds();
  if (play.backups) await scenes.backup();
  for (let i = 0; i < play.steps; i += 1) { await scenes[pick(often)!](); await holds(); }
  if (process.env.LF_PLAY_STORY) console.log(story());
}
