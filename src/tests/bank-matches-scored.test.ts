/**
 * PLAN §20 step 3: what would have been recorded without asking, on made-up books where the right answer is known. Each book
 * mixes ordinary payments with the ones that go wrong in real life: names that look alike, two invoices of one amount, part
 * payments, one transfer for two invoices, money entered by hand, own transfers and card refunds. One wrong record is one
 * too many; asking too often is only a nuisance, so that has a floor and not a zero.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchBankLines, type MatchParty, type OpenDocument, type RecordedMovement, type WaitingBankLine } from '../areas/banking/domain/bankLineMatches';

const CUSTOMERS = ['Blue Heron Catering LLC', 'Blue Heron Events', 'Kestrel Bicycle Workshop', 'Kestrel Coffee', 'Northgate Dental Studio', 'Northgate Dance School', 'Orchid Print Shop', 'Quarry Lane Pottery',
  'Tidewater Boat Repair', 'Tidewater Boats', 'Marlowe & Finch Architects', 'Finch Music', 'Sunflower Preschool', 'Copper Kettle Bakery', 'Copper Kettle Bakery North', 'מאפיית השקד', 'Ace', 'The Repair Company'];
const VENDORS = ['Alder Paper Supply', 'Alder Freight', 'Bright Harbor Electric', 'Cobalt Software Inc', 'Delta Uniforms', 'Evergreen Cleaning', 'Evergreen Clean Energy', 'Foxglove Flowers', 'Gable Roofing', 'Harbor Water'];

/** The same numbers every run, so a failure can be looked at again. */
function dice(seed: number) {
  let state = seed;
  const next = () => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state / 2_147_483_648; };
  return { next, below: (n: number) => Math.floor(next() * n), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
}
const day = (n: number) => new Date(Date.UTC(2026, 9, 1 + n)).toISOString().slice(0, 10);

function book(home: string, seed: number) {
  const { next, below, pick } = dice(seed);
  const parties: MatchParty[] = [...CUSTOMERS.map((name, i) => ({ id: `c${i}`, kind: 'customer' as const, name })), ...VENDORS.map((name, i) => ({ id: `v${i}`, kind: 'vendor' as const, name }))];
  const documents: OpenDocument[] = []; const lines: WaitingBankLine[] = []; const movements: RecordedMovement[] = [];
  /** bank line → the one document it pays; a line that is not here must never be clear */
  const right = new Map<string, string>();
  // round prices, so that equal amounts really happen
  const price = () => (1 + below(60)) * 2_500 + (next() < 0.5 ? below(2_500) : 0);
  const bank = (cents: number, date: string, description: string, over: Partial<WaitingBankLine> = {}) => { const id = `l${lines.length}`; lines.push({ id, date, description, amountCents: cents, currency: home, accountId: 'bank', ...over }); return id; };
  for (let i = 0; i < 160; i++) {
    const kind = next() < 0.6 ? 'invoice' as const : 'bill' as const;
    const party = pick(parties.filter(row => row.kind === (kind === 'invoice' ? 'customer' : 'vendor')));
    const dueCents = price(); const issued = 5 + below(65); const sign = kind === 'invoice' ? 1 : -1;
    const doc: OpenDocument = { id: `d${i}`, kind, number: `${kind === 'invoice' ? 'INV' : 'B'}-${3000 + i}`, partyId: party.id, partyName: party.name, currency: home, dueCents, date: day(issued) };
    documents.push(doc);
    const paid = day(issued + 1 + below(25));
    const says = pick([`ACH ${party.name!.toUpperCase()}`, `WIRE ${party.name} ${doc.number}`, `PMT ${doc.number}`, `${party.name!.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase()} 88213`]);
    const what = next();
    if (what < 0.45) right.set(bank(sign * dueCents, paid, says), doc.id);
    else if (what < 0.52) bank(sign * dueCents, paid, 'ONLINE TRANSFER 7731'); // it is this one, but nothing says so
    else if (what < 0.60) bank(sign * Math.max(1, Math.floor(dueCents / 2)), paid, says); // a part
    else if (what < 0.66) { // entered by hand already, and the bank line still waits
      bank(sign * dueCents, paid, says); movements.push({ entryId: `e${i}`, date: paid, accountId: 'bank', amountCents: sign * dueCents });
    } else if (what < 0.72) bank(sign * dueCents, paid, `${pick(parties.filter(row => row.kind === party.kind && row.id !== party.id)).name}`); // somebody else, same amount
    else if (what < 0.76) bank(sign * dueCents, day(issued - 5), says); // before the document existed
    else if (what < 0.80) bank(sign * dueCents, paid, says, { currency: home === 'USD' ? 'EUR' : 'USD' });
    else if (what < 0.84) bank(-sign * dueCents, paid, says); // a refund
    // the rest is simply not paid yet
  }
  // one transfer for two invoices of one party, and transfers between own accounts
  for (const doc of documents.filter((_, i) => i % 5 === 0)) {
    const other = documents.find(row => row !== doc && row.partyId === doc.partyId);
    if (other) bank((doc.kind === 'invoice' ? 1 : -1) * (doc.dueCents + other.dueCents), day(81), `ACH ${doc.partyName}`);
  }
  for (let i = 0; i < 6; i++) bank(pick(documents).dueCents, day(60 + i), 'TRANSFER FROM SAVINGS');
  return { input: { home, lines, documents, movements, parties }, right };
}

for (const home of ['USD', 'JPY', 'KWD']) test(`${home}: over 120 made-up books, not one wrong record, and most plain payments need no person`, () => {
  let clear = 0; let plain = 0; const wrong: string[] = [];
  for (let seed = 1; seed <= 120; seed++) {
    const { input, right } = book(home, seed * 7_919);
    plain += right.size;
    for (const match of matchBankLines(input)) {
      if (match.verdict !== 'clear') continue;
      clear++;
      if (right.get(match.line.id) !== match.documents[0].id) wrong.push(`book ${seed}: ${match.line.description} ${match.line.amountCents} → ${match.documents[0].number} ${match.documents[0].partyName}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(clear > plain * 0.5, `${clear} of ${plain} plain payments were clear`);
  console.log(`# ${home}: ${clear} of ${plain} plain payments clear, 0 wrong`);
});
