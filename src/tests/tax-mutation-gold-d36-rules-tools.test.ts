/**
 * D-36 (rules-tools): the facts save check and stamping (`factSourcesSave.ts`), worked case by case: every
 * refusal text, every boundary (200 characters, 200 facts, 500 label values, 120-character IDs, real calendar
 * days), and which stamps a re-saved fact keeps or drops.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FACT_ATTRIBUTES,
  MAX_FACT_LABELS,
  MAX_FACTS_PER_HOLDER,
  factSourcesProblem,
  stampFactSources,
} from '../lib/rules/factSourcesSave';
import type { FactSources } from '../lib/rules/facts';

const fact = (fields: Record<string, unknown> = {}) => ({ attribute: 'country', value: 'IL', ...fields });
const books = (...facts: unknown[]) => ({ books: facts });

test('D-36 rules-tools: the attribute list and the limits', () => {
  assert.deepEqual([...FACT_ATTRIBUTES], [
    'legalForm', 'taxTreatment', 'exemptStatus', 'country', 'state', 'county', 'city', 'district', 'activity',
    'productCategory', 'accountingMethod', 'channel', 'paymentType', 'payeeResidence', 'buyerCountry',
    'buyerVatStatus', 'supplyKind', 'taxCollectedBySeller', 'schemeCategory', 'registration',
  ]);
  assert.equal(MAX_FACTS_PER_HOLDER, 200);
  assert.equal(MAX_FACT_LABELS, 500);
});

test('D-36 rules-tools: every facts refusal, word for word', () => {
  const cases: Array<[unknown, string | null]> = [
    [null, 'Send the facts as { books, labels }'],
    [[], 'Send the facts as { books, labels }'],
    ['x', 'Send the facts as { books, labels }'],
    [{ books: [], extra: 1, more: 2 }, 'Unknown part of the facts: extra, more'],
    [{}, null],
    [{ books: null, labels: null }, null],
    [{ labels: [] }, 'labels is an object keyed dimension:value'],
    [{ labels: 'x' }, 'labels is an object keyed dimension:value'],
    [{ labels: { region: [] } }, '"region" is not a label value key (dimension:value)'],
    [{ labels: { ':north': [] } }, '":north" is not a label value key (dimension:value)'],
    [{ labels: { 'region:': [] } }, '"region:" is not a label value key (dimension:value)'],
    [{ labels: { 'reg/ion:north': [] } }, '"reg/ion:north" is not a label value key (dimension:value)'],
    [{ labels: { 'region: north': [] } }, '"region: north" is not a label value key (dimension:value)'],
    [{ labels: { 'region:no\u0007rth': [] } }, '"region:no\u0007rth" is not a label value key (dimension:value)'],
    [{ labels: { [`${'d'.repeat(121)}:n`]: [] } }, `"${'d'.repeat(121)}:n" is not a label value key (dimension:value)`],
    [{ labels: { [`${'d'.repeat(120)}:${'n'.repeat(120)}`]: [] } }, null],
    [{ labels: { 'אזור:צפון': [fact()] } }, null],
    [{ labels: { 'region:north': 'x' } }, 'region:north: the facts are a list'],
    [{ books: {} }, 'the books: the facts are a list'],
    [books('x'), 'the books: each fact is an object'],
    [books([]), 'the books: each fact is an object'],
    [books(fact({ attribute: 'colour' })), 'the books: unknown attribute "colour"'],
    [books(fact({ attribute: 7 })), 'the books: unknown attribute "7"'],
    [books(fact({ value: '  ' })), 'the books: country needs a value (200 characters at most)'],
    [books(fact({ value: 5 })), 'the books: country needs a value (200 characters at most)'],
    [books(fact({ value: 'v'.repeat(201) })), 'the books: country needs a value (200 characters at most)'],
    [books(fact({ value: 'v'.repeat(200) })), null],
    [books(fact({ validFrom: '2026-02-31' })), 'the books: validFrom is a date (YYYY-MM-DD)'],
    [books(fact({ validTo: '2026-13-01' })), 'the books: validTo is a date (YYYY-MM-DD)'],
    [books(fact({ validTo: 20260101 })), 'the books: validTo is a date (YYYY-MM-DD)'],
    [books(fact({ validFrom: 'x2026-01-01' })), 'the books: validFrom is a date (YYYY-MM-DD)'],
    [books(fact({ validFrom: '2026-01-01x' })), 'the books: validFrom is a date (YYYY-MM-DD)'],
    [books(fact({ validFrom: null, validTo: null, evidence: null })), null],
    [books(fact({ validFrom: '2026-03-02', validTo: '2026-03-01' })), 'the books: validFrom is after validTo'],
    [books(fact({ validFrom: '2026-03-01', validTo: '2026-03-01' })), null],
    [books(fact({ evidence: 'document' })), 'the books: evidence is declared, a document, a registration or an authority'],
    [books(fact({ evidence: { kind: 'rumour' } })), 'the books: evidence is declared, a document, a registration or an authority'],
    [books(fact({ evidence: { kind: 5 } })), 'the books: evidence is declared, a document, a registration or an authority'],
    [books(fact({ evidence: { kind: 'document', ref: ' ' } })), 'the books: the evidence reference is text (200 characters at most)'],
    [books(fact({ evidence: { kind: 'document', ref: 'r'.repeat(201) } })), 'the books: the evidence reference is text (200 characters at most)'],
    [books(fact({ evidence: { kind: 'document', ref: null } })), null],
    [books(fact({ evidence: { kind: 'declared', verify: true } })), 'the books: a declared fact cannot be verified; add the document, registration or authority that shows it'],
    [books(fact({ evidence: { kind: 'declared', verify: 'yes' } })), null],
    [books(...['registration', 'authority', 'document', 'declared'].map(kind => fact({ evidence: { kind, ref: 'r'.repeat(200) } }))), null],
    [{ books: Array.from({ length: 200 }, () => fact()) }, null],
    [{ books: Array.from({ length: 201 }, () => fact()) }, 'the books: 200 facts at most'],
    [{ books: [fact(), fact({ attribute: 'nope' })] }, 'the books: unknown attribute "nope"'],
  ];
  for (const [value, expected] of cases) assert.equal(factSourcesProblem(value), expected, JSON.stringify(value).slice(0, 120));
  const many = (count: number) => ({ labels: Object.fromEntries(Array.from({ length: count }, (_, index) => [`d:${index}`, []])) });
  assert.equal(factSourcesProblem(many(500)), null);
  assert.equal(factSourcesProblem(many(501)), '500 label values at most');
});

test('D-36 rules-tools: stamping keeps, drops and adds verifications exactly', () => {
  const stored: FactSources = {
    books: [
      { attribute: 'country', value: 'IL', evidence: { kind: 'registration', ref: 'R-1', verifiedBy: 'ana', verifiedAt: '2026-01-02' } },
      { attribute: 'state', value: 'NY', validFrom: '2026-01-01', evidence: { kind: 'document', verifiedBy: 'ana', verifiedAt: '2026-01-03' } },
      { attribute: 'city', value: 'Haifa', evidence: { kind: 'document', verifiedBy: 'ana' } },
    ],
    labels: { 'region:north': [{ attribute: 'district', value: 'North', evidence: { kind: 'authority', verifiedBy: 'ben', verifiedAt: '2026-02-01' } }] },
  } as FactSources;
  const sent = {
    books: [
      // unchanged apart from spaces: keeps ana's stamp, the browser's own stamp ignored
      { attribute: 'country', value: ' IL ', evidence: { kind: 'registration', ref: ' R-1 ', verifiedBy: 'mallory', verifiedAt: '1999-01-01' } },
      // its validTo changed: the stamp is dropped
      { attribute: 'state', value: 'NY', validFrom: '2026-01-01', validTo: '2026-12-31', evidence: { kind: 'document' } },
      // a stored stamp without a day was never a stamp
      { attribute: 'city', value: 'Haifa', evidence: { kind: 'document' } },
      // asks to be verified now
      { attribute: 'activity', value: 'consulting', evidence: { kind: 'authority', ref: '  ', verify: true } },
      // declared facts are never stamped
      { attribute: 'channel', value: 'online', evidence: { kind: 'declared', verifiedBy: 'mallory', verifiedAt: '1999-01-01' } },
      { attribute: 'legalForm', value: 'ltd' },
    ],
    labels: {
      'region:north': [{ attribute: 'district', value: 'North', evidence: { kind: 'authority' } }],
      // the same fact under another holder does not inherit the stamp
      'region:south': [{ attribute: 'district', value: 'North', evidence: { kind: 'authority' } }],
      'region:empty': [],
    },
  } as unknown as FactSources;
  const { facts, verified } = stampFactSources(sent, stored, 'carol', '2026-12-04');
  assert.deepEqual(facts, {
    books: [
      { attribute: 'country', value: 'IL', evidence: { kind: 'registration', ref: 'R-1', verifiedBy: 'ana', verifiedAt: '2026-01-02' } },
      { attribute: 'state', value: 'NY', validFrom: '2026-01-01', validTo: '2026-12-31', evidence: { kind: 'document' } },
      { attribute: 'city', value: 'Haifa', evidence: { kind: 'document' } },
      { attribute: 'activity', value: 'consulting', evidence: { kind: 'authority', verifiedBy: 'carol', verifiedAt: '2026-12-04' } },
      { attribute: 'channel', value: 'online', evidence: { kind: 'declared' } },
      { attribute: 'legalForm', value: 'ltd' },
    ],
    labels: {
      'region:north': [{ attribute: 'district', value: 'North', evidence: { kind: 'authority', verifiedBy: 'ben', verifiedAt: '2026-02-01' } }],
      'region:south': [{ attribute: 'district', value: 'North', evidence: { kind: 'authority' } }],
    },
  });
  assert.equal(verified, 3);
  // a re-verification replaces an old stamp with today's
  const again = stampFactSources(books({ attribute: 'country', value: 'IL', evidence: { kind: 'registration', ref: 'R-1', verify: true } }) as unknown as FactSources, stored, 'carol', '2026-12-04');
  assert.deepEqual(again.facts.books?.[0].evidence, { kind: 'registration', ref: 'R-1', verifiedBy: 'carol', verifiedAt: '2026-12-04' });
  // the evidence kind is part of what was vouched for
  const kind = stampFactSources(books({ attribute: 'country', value: 'IL', evidence: { kind: 'document', ref: 'R-1' } }) as unknown as FactSources, stored, 'carol', '2026-12-04');
  assert.deepEqual(kind, { facts: { books: [{ attribute: 'country', value: 'IL', evidence: { kind: 'document', ref: 'R-1' } }] }, verified: 0 });
  // nothing sent, nothing stored
  assert.deepEqual(stampFactSources({} as FactSources, null, 'carol', '2026-12-04'), { facts: {}, verified: 0 });
  assert.deepEqual(stampFactSources({ labels: { 'a:b': [] } } as unknown as FactSources, undefined, 'carol', '2026-12-04'), { facts: {}, verified: 0 });
});
