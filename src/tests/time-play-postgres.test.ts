/**
 * Time and what it is billed at (V-01 to V-06) in a random order against the real program: four people log, submit,
 * withdraw and correct time, an owner and an accountant approve it or send it back and change the rates, owner, accountant
 * and bookkeeper make draft invoices from what they see, the step that marks the time sometimes fails or comes late, two
 * people bill the same time, the drafts are sent, lose a line, are deleted, voided and made live again, in books with two
 * decimals, none and three. The test keeps its own list and works every amount out itself.
 *
 *   after every step  no time is on two invoices a customer has; time that says "invoiced" is on that invoice and on no
 *                     other; every invoice line made from time is its minutes at the rate of the moment it was made, also when
 *                     a bookkeeper made it; the customers owe the invoices sent and nothing else
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 plays only that one, LF_PLAY_STORY=1 prints a play that passes.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { invoiceLinesFromTime, type TimeEntry, type TimeRates } from '../areas/work/domain/timeEntries';
import { listTime } from '../server/services/timeService';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';

const BOOKS = [{ currency: 'EUR', unit: 100 }, { currency: 'JPY', unit: 1 }, { currency: 'KWD', unit: 1000 }];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 60;
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
type Role = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';
interface Bill { id: string; number: string; status: 'draft' | 'sent' | 'void'; lines: Row[]; data: Row }

describe('time and its invoices in a random order', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('time-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of playsOf([1, 2, 3, 4, 5, 6])) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const { currency, unit } = BOOKS[seed % BOOKS.length];
    const c = await app.company({ name: `Larch & Finch ${seed}`, kinds: ['software_agency'], currency, timezone: 'Europe/Dublin', labels: { project: { values: ['Autumn fair'] } } });
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
    const people = { owner: { uid: app.owner, token: undefined as string | undefined } } as Record<Role, { uid: string; token: string | undefined }>;
    for (const role of ['accountant', 'bookkeeper', 'viewer'] as const) {
      const made = await c.colleague(role);
      people[role] = made;
      await c.run('workspace.updaterole', { targetUid: made.uid, role });
    }
    await c.importRows('customers', [{ name: 'Acme' }, { name: 'Brill' }]);
    const customers = [await c.idOf('customers', 'Acme'), await c.idOf('customers', 'Brill')], nameOf = (id: string) => (id === customers[0] ? 'Acme' : 'Brill');
    await c.run('workspace.settings', { defaultAccountMappings: { revenue: c.account('4000') } });

    const steps: string[] = [], count: Record<string, number> = {}, bills: Bill[] = [];
    let rates: TimeRates = {}, number = 0;
    const story = () => `seed ${seed}, ${currency}:\n  ${steps.join('\n  ')}`;
    const ask = async (what: string, who: Role, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input, people[who].token), ok = answer.status < 300;
      steps.push(`${who}: ${what}: ${ok ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      const key = `${what.split(' ')[0]} ${ok ? 'done' : 'refused'}`;
      count[key] = (count[key] ?? 0) + 1;
      return ok ? (answer.body.data ?? answer.body) as Row : null;
    };
    const hours = async () => (await c.rows('documents')).filter(d => d.kind === 'timeEntry') as unknown as TimeEntry[];
    const short = (id: string) => id.slice(0, 4);
    const roles = ['owner', 'accountant', 'bookkeeper', 'viewer'] as const, billers = ['owner', 'accountant', 'bookkeeper'] as const;
    const post = (what: string, bill: Bill, action: string, data: Row) => ask(what, 'owner', 'document.post', { action, collection: 'invoices', docId: bill.id, data });

    /** What the Time screen does for this person: the approved time they are shown, the lines, a draft. */
    const draft = async (who: Role): Promise<{ bill: Bill; ids: string[] } | undefined> => {
      const seen = await listTime(app.db, { workspaceId: c.id, uid: people[who].uid });
      const open = (seen.entries as TimeEntry[]).filter(e => e.billable && e.status === 'approved' && !e.invoiceId);
      const customerId = pick(open)?.customerId;
      if (!customerId) return undefined;
      const mine = open.filter(e => e.customerId === customerId), items = invoiceLinesFromTime(mine, seen.rates) as Row[];
      for (const entry of mine) {
        const cents: number = entry.rateCents ?? rates.projects?.[entry.projectId ?? ''] ?? rates.customers?.[customerId] ?? rates.people?.[entry.person] ?? 0;
        assert.equal(items.find(i => i.metadata.timeEntryId === entry.id)?.amountCents, Math.round(entry.minutes * cents / 60), `${entry.minutes} minutes at ${cents}, billed by the ${who}\n${story()}`);
      }
      const n = ++number, bill: Bill = { id: `${c.id}_inv${n}`, number: `INV-${n}`, status: 'draft', lines: items, data: {} };
      bill.data = { number: bill.number, customerId, customerName: nameOf(customerId), date: '2026-06-10', dueDate: '2026-07-10', status: 'draft', currency, amountCents: sum(items.map(i => i.amountCents)), items, metadata: { fromTime: true } };
      if (!await ask(`draft ${bill.number} of ${items.length} for ${nameOf(customerId)}, ${bill.data.amountCents}`, who, 'document.post', { action: 'create', collection: 'invoices', docId: bill.id, data: bill.data })) return undefined;
      bills.push(bill);
      return { bill, ids: mine.map(e => e.id) };
    };
    const mark = (who: Role, made: { bill: Bill; ids: string[] }) => ask(`mark ${made.bill.number}`, who, 'time.invoice', { entryIds: made.ids, invoiceId: made.bill.id });
    const late: Array<{ bill: Bill; ids: string[] }> = [];

    const moves: Record<string, () => Promise<unknown>> = {
      log: async () => {
        const who = pick(roles), billable = next() < 0.85, minutes = pick([5, 20, 50, 60, 80, 95, 240]);
        await ask(`log ${minutes} min`, who, 'time.log', { entry: { date: `2026-05-${String(upTo(28)).padStart(2, '0')}`, minutes, description: `Work ${steps.length}`, billable, customerId: pick(customers), ...(next() < 0.2 ? { rateCents: upTo(90) * unit } : {}) } });
      },
      submit: async () => {
        const who = pick(roles), mine = (await hours()).filter(e => e.person === people[who].uid && e.status === 'open');
        if (mine.length) assert.ok(await ask(`submit ${mine.length}`, who, 'time.move', { entryIds: mine.map(e => e.id), to: 'submitted' }), story());
      },
      approve: async () => {
        const waiting = (await hours()).filter(e => e.status === 'submitted');
        if (!waiting.length) return;
        const who = pick(roles), done = await ask(`approve ${waiting.length}`, who, 'time.move', { entryIds: waiting.map(e => e.id), to: 'approved' });
        assert.equal(Boolean(done), who === 'owner' || who === 'accountant', story());
      },
      sendBack: async () => { const e = pick((await hours()).filter(x => x.status === 'approved')); if (e) await ask(`sendBack ${short(e.id)}`, 'accountant', 'time.move', { entryIds: [e.id], to: 'open', note: 'Which job?' }); },
      correct: async () => {
        const e = pick(await hours());
        if (!e) return;
        const minutes = pick([15, 45, 130]), done = await ask(`correct ${short(e.id)} (${e.status}) from ${e.minutes} to ${minutes}`, 'accountant', 'time.update', { entryId: e.id, entry: { minutes } });
        assert.equal(Boolean(done), e.status !== 'invoiced', story());
      },
      remove: async () => {
        const e = pick(await hours());
        if (e) assert.equal(Boolean(await ask(`remove ${short(e.id)} (${e.status})`, 'owner', 'time.remove', { entryId: e.id })), e.status !== 'invoiced', story());
      },
      rates: async () => {
        const wanted: TimeRates = { customers: next() < 0.7 ? { [pick(customers)]: upTo(150) * unit } : {}, people: { [people[pick(roles)].uid]: upTo(120) * unit } };
        if (await ask(`rates ${Object.values(wanted.customers!).join()} ${Object.values(wanted.people!).join()}`, 'owner', 'time.rates', { rates: wanted })) rates = wanted;
      },
      bill: async () => {
        const who = pick(billers), made = await draft(who);
        if (!made) return;
        if (next() < 0.25) { late.push(made); return; }
        assert.ok(await mark(who, made), `what was just read is marked\n${story()}`);
      },
      billTogether: async () => {
        const [one, two] = [await draft('owner'), await draft('accountant')];
        if (one && two) await Promise.all([mark('owner', one), mark('accountant', two)]);
      },
      markLate: async () => { const made = late.pop(); if (made) await mark('owner', made); },
      send: async () => {
        const bill = pick(bills.filter(b => b.status === 'draft'));
        if (bill && await post(`send ${bill.number}`, bill, 'update', { ...bill.data, status: 'sent' })) bill.status = 'sent';
      },
      void: async () => {
        const bill = pick(bills.filter(b => b.status === 'sent'));
        if (bill && await post(`void ${bill.number}`, bill, 'update', { ...bill.data, status: 'void' })) bill.status = 'void';
      },
      revive: async () => {
        const bill = pick(bills.filter(b => b.status === 'void'));
        if (bill && await post(`revive ${bill.number}`, bill, 'update', { ...bill.data, status: 'sent' })) bill.status = 'sent';
      },
      takeOff: async () => {
        const bill = pick(bills.filter(b => b.status !== 'void' && b.lines.length > 1));
        if (!bill) return;
        const items = bill.lines.slice(1), data = { ...bill.data, status: bill.status, items, amountCents: sum(items.map(i => i.amountCents)) };
        if (await post(`takeOff the first line of ${bill.number}`, bill, 'update', data)) { bill.lines = items; bill.data = data; }
      },
      delete: async () => {
        const bill = pick(bills.filter(b => b.status === 'draft'));
        if (bill && await post(`delete ${bill.number}`, bill, 'delete', {})) bills.splice(bills.indexOf(bill), 1);
      },
    };
    const often = ['log', 'log', 'log', 'submit', 'submit', 'approve', 'approve', 'approve', 'sendBack', 'correct', 'correct', 'remove', 'rates', 'bill', 'bill', 'bill', 'bill', 'billTogether', 'markLate', 'markLate', 'send', 'send', 'send', 'void', 'revive', 'takeOff', 'delete'];

    const check = async () => {
      const all = await hours(), stored = await c.rows('invoices');
      assert.deepEqual(stored.map(i => [i.id, i.status, i.amountCents]).sort(), bills.map(b => [b.id, b.status, b.data.amountCents]).sort(), `the invoices\n${story()}`);
      const has = (bill: Bill, id: string) => bill.lines.some(l => l.metadata.timeEntryId === id);
      for (const e of all) {
        const sent = bills.filter(b => b.status === 'sent' && has(b, e.id));
        assert.ok(sent.length <= 1, `${short(e.id)} is billed on ${sent.map(b => b.number).join(' and ')}\n${story()}`);
        if (sent.length) assert.deepEqual([e.status, e.invoiceId], ['invoiced', sent[0].id], `${short(e.id)} is billed\n${story()}`);
        if (sent.length) assert.equal(sent[0].lines.find(l => l.metadata.timeEntryId === e.id)!.metadata.minutes, e.minutes, `${short(e.id)} is billed for as long as it was\n${story()}`);
        assert.equal(e.status === 'invoiced', Boolean(e.invoiceId), story());
        if (e.invoiceId) assert.ok(bills.some(b => b.id === e.invoiceId && b.status !== 'void' && has(b, e.id)), `${short(e.id)} is on the invoice it names\n${story()}`);
      }
      const tb = await c.trialBalance('2026-12-31'), owed = sum(bills.filter(b => b.status === 'sent').map(b => b.data.amountCents));
      assert.deepEqual([tb[c.codeOf('Receivables')] ?? 0, tb['4000'] ?? 0], [owed, 0 - owed], `what customers owe, and the income\n${story()}`);
    };
    await moves.rates();
    for (let i = 0; i < STEPS; i++) {
      await moves[i < 6 ? 'log' : pick(often)]();
      await check();
    }
    if (process.env.LF_PLAY_STORY) console.log(story(), JSON.stringify(count));
  });
});
