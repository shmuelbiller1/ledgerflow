/**
 * Expense claims (K-22) in a random order against the real program: four people (owner, accountant, bookkeeper, viewer)
 * hand in claims, decide on them, try to decide on what they may not, change, delete, pay and take payments back, in
 * books of four currencies, sometimes with a limit above which a bill needs a second person.
 *
 * The test keeps its own list of what each claim is, from the rule alone: owners and accountants decide, nobody on their
 * own claim except the owner, and a claim is in the books once somebody approved it and not before. After every step the
 * claims, the entries, the costs by category and what is owed to each person must be what that list says.
 * A failure prints the seed and the steps: LF_PLAY_SEED=7 plays only that one, LF_PLAY_STORY=1 prints a play that passes.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { claimBill, claimDecision, claimOf, mileageLine, perDiemLine, receiptClaimDraft, type ClaimLine } from '../lib/expenseClaims';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';
import { dice, playsOf } from './helpers/dice';

const BOOKS = [
  { currency: 'USD', perUnit: 100 }, { currency: 'JPY', perUnit: 1 }, { currency: 'KWD', perUnit: 1000 }, { currency: 'EUR', perUnit: 100 },
];
const STEPS = Number(process.env.LF_PLAY_STEPS) || 35;
type Role = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';
interface Claim { id: string; state: 'draft' | 'submitted' | 'approved' | 'rejected'; by: Role; payee: string; lines: ClaimLine[]; paid: number; raisedBy?: Role; payments: Array<{ id: string; cents: number }> }
const total = (lines: readonly ClaimLine[]) => lines.reduce((sum, l) => sum + l.amountCents, 0);

describe('expense claims in a random order', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('claims-play'); });
  afterEach(async () => { await app?.stop(); });

  for (const seed of playsOf([1, 2, 3, 4, 5, 6])) test(`play ${seed}`, { timeout: 240_000 }, async () => {
    const { next, upTo, pick } = dice(seed);
    const { currency, perUnit } = BOOKS[seed % BOOKS.length];
    const c = await app.company({ name: `Alder & Finch ${seed}`, kinds: ['software_agency'], currency, timezone: 'Europe/Dublin', labels: { project: { values: ['Autumn fair'] } } });
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
    const people = { owner: { uid: app.owner, token: app.token } } as Record<Role, { uid: string; token: string }>;
    for (const role of ['accountant', 'bookkeeper', 'viewer'] as const) {
      people[role] = await c.colleague(role);
      await c.run('workspace.updaterole', { targetUid: people[role].uid, role });
    }
    await c.addAccount('6910', 'Travel', 'expense', 'Expense');
    await c.addAccount('6920', 'Meals away', 'expense', 'Expense');
    const costs = [c.account('6910'), c.account('6920')], payable = c.codeOf('Payables');
    await c.importRows('vendors', [{ name: 'Dana' }, { name: 'Milo' }]);
    const payees = { Dana: await c.idOf('vendors', 'Dana'), Milo: await c.idOf('vendors', 'Milo') } as Record<string, string>;
    // every third play has a limit above which a bill needs a second person; the claim's own rule asks for one already
    const limit = seed % 3 === 0 ? 150 * perUnit : 0, ownLimit = limit || 500_000;
    if (limit) await c.run('workspace.settings', { invoiceApproval: { billThresholdCents: limit } });
    // the owner's choice in every second play: an approved claim that goes up asks for a new approval
    const raisedWait = seed % 2 === 0;
    if (!raisedWait) await c.run('workspace.settings', { invoiceApproval: { raisedClaimsWait: false } });

    const claims: Claim[] = [], steps: string[] = [];
    let number = 0;
    const story = () => `seed ${seed}, ${currency}${limit ? `, limit ${limit}` : ''}${raisedWait ? ', raised claims wait' : ''}:\n  ${steps.join('\n  ')}`;
    const count: Record<string, number> = {};
    const ask = async (what: string, who: Role, name: string, input: Row): Promise<Row | null> => {
      const answer = await c.refused(name, input, people[who].token), ok = answer.status < 300;
      steps.push(`${who}: ${what}: ${ok ? 'done' : `${answer.status} ${String(answer.body?.message ?? answer.body?.error ?? '')}`}`);
      assert.ok(answer.status < 500, `a step failed\n${story()}`);
      const key = `${what.split(' ')[0]} ${ok ? 'done' : 'refused'}`;
      count[key] = (count[key] ?? 0) + 1;
      return ok ? (answer.body.data ?? answer.body) as Row : null;
    };
    const stored = async (id: string) => (await c.rows('bills')).find(b => b.id === id)!;
    const change = (what: string, who: Role, claim: Claim, data: Row) => ask(what, who, 'document.post', { action: 'update', collection: 'bills', docId: claim.id, data });
    const day = () => `2026-0${upTo(6)}-${String(upTo(28)).padStart(2, '0')}`;
    /** One line: an amount, a drive at so much a kilometre, or days away; the amount worked out here, not by the program. */
    const line = (): ClaimLine => {
      const accountId = pick(costs), kind = upTo(3);
      if (kind === 1) return { description: 'Taxi', accountId, amountCents: upTo(120 * perUnit) };
      if (kind === 2) {
        const km = 10 * upTo(30), tenths = upTo(9);
        const made = mileageLine({ purpose: 'Visit', distance: km, unit: 'km', rateThousandths: tenths * 100, accountId, currency });
        assert.equal(made.amountCents, (km / 10) * tenths * perUnit, `${km} km at 0.${tenths} in ${currency}`);
        return made;
      }
      const days = upTo(4), rate = upTo(60) * perUnit;
      const made = perDiemLine({ purpose: 'Fair', days, dailyRateCents: rate, accountId, currency });
      assert.equal(made.amountCents, days * rate);
      return made;
    };
    const claimed = (who: Role, payee: string, lines: ClaimLine[]) => claimBill({ payee: { id: payees[payee], name: payee }, date: day(), lines, submittedBy: people[who].uid, submittedByName: who, now: new Date().toISOString(), currency });
    const mayDecide = (who: Role, claim: Claim) => who === 'owner' || (who === 'accountant' && claim.by !== 'accountant');

    const moves: Record<string, () => Promise<unknown>> = {
      submit: async () => {
        const who = pick(['owner', 'accountant', 'bookkeeper', 'bookkeeper', 'viewer'] as const), payee = pick(Object.keys(payees));
        const lines = Array.from({ length: upTo(3) }, line), id = `${c.id}_c${++number}`;
        const done = await ask(`submit ${id.replace(`${c.id}_`, '')} ${payee} ${total(lines)}`, who, 'document.post', { action: 'create', collection: 'bills', docId: id, data: claimed(who, payee, lines) });
        assert.equal(Boolean(done), who !== 'viewer', `who may write may claim\n${story()}`);
        if (done) claims.push({ id, state: 'submitted', by: who, payee, lines, paid: 0, payments: [] });
      },
      snap: async () => {
        const who = pick(['accountant', 'bookkeeper'] as const), amountCents = upTo(90 * perUnit), id = `${c.id}_c${++number}`;
        const done = await ask(`snap ${id.replace(`${c.id}_`, '')} ${amountCents}`, who, 'document.post', { action: 'create', collection: 'bills', docId: id, data: receiptClaimDraft({ amountCents, date: day(), currency, receiptDocId: `photo${number}`, createdBy: people[who].uid, now: new Date().toISOString() }) });
        assert.ok(done, story());
        claims.push({ id, state: 'draft', by: who, payee: '', lines: [{ description: 'Receipt', accountId: '', amountCents }], paid: 0, payments: [] });
      },
      sayWhoPaid: async () => {
        const claim = pick(claims.filter(x => x.state === 'draft'));
        if (!claim) return;
        const who = pick(['accountant', 'bookkeeper'] as const), payee = pick(Object.keys(payees)), lines = [line()], was = await stored(claim.id);
        const { vendorId, vendorName, date, dueDate, status, amountCents, splits, metadata } = claimed(who, payee, lines);
        if (await change(`sayWhoPaid ${claim.id.replace(`${c.id}_`, '')} ${payee} ${amountCents}`, who, claim, { vendorId, vendorName, date, dueDate, status, amountCents, splits, metadata: { ...was.metadata, ...metadata, receiptDocId: was.metadata.receiptDocId } })) Object.assign(claim, { state: 'submitted', by: who, payee, lines });
      },
      decide: async () => {
        const claim = pick(claims.filter(x => x.state === 'submitted'));
        if (!claim) return;
        const who = pick(['owner', 'accountant', 'accountant', 'bookkeeper', 'viewer'] as const), yes = next() < 0.7;
        const done = await change(`${yes ? 'approve' : 'reject'} ${claim.id.replace(`${c.id}_`, '')} of the ${claim.by}`, who, claim, claimDecision(await stored(claim.id), yes, people[who].uid, new Date().toISOString(), yes ? undefined : 'No receipt'));
        // above the limit an owner may not approve what they handed in themselves while somebody else can
        const second = yes && total(claim.lines) > ownLimit && who === claim.by;
        assert.equal(Boolean(done), mayDecide(who, claim) && !second, `who may decide\n${story()}`);
        if (done) claim.state = yes ? 'approved' : 'rejected';
      },
      decideTogether: async () => {
        const claim = pick(claims.filter(x => x.state === 'submitted' && x.by === 'bookkeeper'));
        if (!claim) return;
        const was = await stored(claim.id), now = new Date().toISOString();
        const [yes, no] = await Promise.all([
          change(`approve ${claim.id.replace(`${c.id}_`, '')} at the same moment`, 'owner', claim, claimDecision(was, true, people.owner.uid, now)),
          change(`reject ${claim.id.replace(`${c.id}_`, '')} at the same moment`, 'accountant', claim, claimDecision(was, false, people.accountant.uid, now)),
        ]);
        assert.equal([yes, no].filter(Boolean).length, 1, `one decision counts\n${story()}`);
        claim.state = yes ? 'approved' : 'rejected';
      },
      // what no screen offers but a request can ask for: past the decision, or around it
      sneak: async () => {
        const claim = pick(claims.filter(x => x.state !== 'approved'));
        if (!claim) return;
        const was = await stored(claim.id), status = pick(['approved', 'unpaid', 'pending', 'paid'] as const);
        const data = pick<Row>([
          { status }, { status, vendorId: payees.Milo, vendorName: 'Milo', splits: [{ accountId: costs[0], amountCents: was.amountCents, description: 'x' }] },
          { status, metadata: { ...was.metadata, expenseClaim: { ...was.metadata.expenseClaim, state: 'approved' } } },
          { status, metadata: { expenseClaim: null } }, { status, metadata: null }, { status, metadata: {} },
        ]);
        // an accountant who sends the approval of somebody else's claim decides it, as the button does
        const decides = status === 'approved' && data.metadata?.expenseClaim?.state === 'approved';
        const who = decides ? 'bookkeeper' as const : pick(['accountant', 'bookkeeper'] as const);
        const what = `sneak ${claim.id.replace(`${c.id}_`, '')} (${claim.state}) ${JSON.stringify(data).slice(0, 90)}`;
        const done = await pick([
          () => change(what, who, claim, data),
          () => ask(`${what} as a bill`, who, 'bill.update', { id: claim.id, data }),
          () => ask(`${what} with an entry`, who, 'journal.bulk', { entityMutation: { action: 'update', collection: 'bills', docId: claim.id, data } }),
        ])();
        assert.equal(done, null, `only a decision puts a claim in the books\n${story()}`);
      },
      // an ordinary edit of an approved claim nobody has paid yet: more money, or less
      raise: async () => {
        const claim = pick(claims.filter(x => x.state === 'approved' && x.paid === 0 && !x.raisedBy));
        if (!claim) return;
        const was = await stored(claim.id), before = total(claim.lines), who = pick(['owner', 'accountant', 'bookkeeper'] as const);
        const factor = pick([0.5, 2, 3]), first = Math.max(1, Math.round(claim.lines[0].amountCents * factor));
        const lines = [{ ...claim.lines[0], amountCents: first }, ...claim.lines.slice(1)];
        const splits = (was.splits as Row[]).map((split, i) => (i === 0 ? { ...split, amountCents: first } : split));
        const done = await change(`raise ${claim.id.replace(`${c.id}_`, '')} from ${before} to ${total(lines)}`, who, claim, { splits, amountCents: total(lines) });
        assert.ok(done, `an approved claim can be edited\n${story()}`);
        claim.lines = lines;
        if (total(lines) > before && (raisedWait || total(lines) > ownLimit)) claim.raisedBy = who;
      },
      again: async () => {
        const claim = pick(claims.filter(x => x.raisedBy));
        if (!claim) return;
        const who = pick(['owner', 'accountant', 'bookkeeper', 'viewer'] as const), was = await stored(claim.id);
        const done = await change(`again ${claim.id.replace(`${c.id}_`, '')}, raised by the ${claim.raisedBy}`, who, claim, { status: 'approved' });
        assert.equal(Boolean(done), ['owner', 'accountant'].includes(who) && who !== claim.raisedBy, `a second person approves what went up (${JSON.stringify(was.metadata.approval)})\n${story()}`);
        if (done) delete claim.raisedBy;
      },
      delete: async () => {
        const claim = pick(claims.filter(x => x.state !== 'approved'));
        if (!claim) return;
        const who = pick(['owner', 'accountant', 'bookkeeper', 'viewer'] as const);
        const done = await ask(`delete ${claim.id.replace(`${c.id}_`, '')} (${claim.state}) of the ${claim.by}`, who, 'document.post', { action: 'delete', collection: 'bills', docId: claim.id, data: {} });
        if (who === 'viewer') assert.equal(done, null, story());
        if (done) claims.splice(claims.indexOf(claim), 1);
      },
      pay: async () => {
        const claim = pick(claims.filter(x => total(x.lines) > x.paid));
        if (!claim) return;
        const left = total(claim.lines) - claim.paid, cents = next() < 0.5 ? left : upTo(left);
        const done = await ask(`pay ${claim.id.replace(`${c.id}_`, '')} (${claim.state}) ${cents}`, 'accountant', 'payment.receive', { vendorId: payees[claim.payee] ?? payees.Dana, amountCents: cents, paymentDate: '2026-07-10', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId: claim.id, documentType: 'bill', amountCents: cents }] });
        assert.equal(Boolean(done), claim.state === 'approved' && !claim.raisedBy, `an approved claim is paid, no other\n${story()}`);
        if (done) { claim.paid += cents; claim.payments.push({ id: String(done.paymentId ?? done.payment?.id ?? done.id), cents }); }
      },
      takeBack: async () => {
        const claim = pick(claims.filter(x => x.payments.length));
        if (!claim) return;
        const payment = pick(claim.payments);
        if (await ask(`takeBack ${payment.cents} of ${claim.id.replace(`${c.id}_`, '')}`, 'owner', 'payment.void', { paymentId: payment.id, reason: 'Bounced' })) { claim.paid -= payment.cents; claim.payments.splice(claim.payments.indexOf(payment), 1); }
      },
    };
    const order = ['submit', 'submit', 'submit', 'snap', 'sayWhoPaid', 'decide', 'decide', 'decide', 'decideTogether', 'sneak', 'sneak', 'delete', 'pay', 'pay', 'takeBack', 'raise', 'raise', 'again', 'again', 'again', 'again'];

    const check = async () => {
      const bills = await c.rows('bills');
      assert.deepEqual(bills.map(b => b.id).sort((a, b) => a.localeCompare(b)), claims.map(x => x.id).sort((a, b) => a.localeCompare(b)), `the claims that are there\n${story()}`);
      for (const claim of claims) {
        const bill = bills.find(b => b.id === claim.id)!;
        const status = claim.raisedBy ? ['pending'] : claim.state === 'approved' ? (claim.paid === 0 ? ['approved', 'unpaid', 'overdue'] : [claim.paid === total(claim.lines) ? 'paid' : 'partially_paid']) : [claim.state === 'rejected' ? 'rejected' : 'draft'];
        assert.ok(status.includes(bill.status), `${claim.id.replace(`${c.id}_`, '')} is ${bill.status}, not ${status.join(' or ')}\n${story()}`);
        assert.deepEqual([claimOf(bill)?.state, bill.amountCents, bill.amountPaidCents || 0], [claim.state, total(claim.lines), claim.paid], `${claim.id.replace(`${c.id}_`, '')}\n${story()}`);
      }
      const approved = claims.filter(x => x.state === 'approved'), tb = await c.trialBalance('2026-12-31');
      const cost = (accountId: string) => approved.flatMap(x => x.lines).filter(l => l.accountId === accountId).reduce((sum, l) => sum + l.amountCents, 0);
      const paid = approved.reduce((sum, x) => sum + x.paid, 0), all = approved.reduce((sum, x) => sum + total(x.lines), 0);
      const expected = Object.fromEntries(([['6910', cost(costs[0])], ['6920', cost(costs[1])], [payable, paid - all], ['1010', 0 - paid]] as Array<[string, number]>).filter(([, cents]) => cents !== 0));
      assert.deepEqual(tb, Object.fromEntries(Object.entries(expected).sort(([a], [b]) => a.localeCompare(b))), `the books hold the approved claims and their payments\n${story()}`);
    };
    for (let i = 0; i < STEPS; i++) {
      await moves[i < 4 ? 'submit' : pick(order)]();
      await check();
    }
    await c.booksAgree('2026-01-01', '2026-12-31', 'project', ['Autumn fair']).catch((err: Error) => { throw new Error(`${err.message}\n${story()}`); });
    if (process.env.LF_PLAY_STORY) console.log(story(), JSON.stringify(count));
  });
});
