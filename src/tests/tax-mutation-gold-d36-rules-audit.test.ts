/**
 * D-36 (rules-tools): the rule-pack audit tools read in full on small hand-made rules — the source checker
 * (unique URLs, the request it makes, timeouts, the report lines, summary and markdown), the linter (every
 * problem's exact words), coverage (places, kinds, dates, gaps and the CSV), the pack diff report and the
 * facts a tax profile gives the rule graph, and which saved facts keep the stamp of whoever verified them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Rule } from '../lib/rules/rules';
import type { TaxEffect, TaxRulePack } from '../lib/rules/packs/shared';
import {
  checkRuleSources, ruleSourceIndex, sourceReportLines, sourceReportMarkdown, sourceReportSummary, type SourceReport,
} from '../lib/rules/sourceCheck';
import { lintRule, lintRules, ruleLintLines, ruleLintSummary } from '../lib/rules/lint';
import { coverageKindOf, coveragePlacesOf, ruleCoverage, ruleCoverageCsvRows, RULE_COVERAGE_CSV_HEADERS } from '../lib/rules/coverage';
import { diffRuleSnapshots, packDiffMarkdown, snapshotRule } from '../lib/rules/packDiff';
import { factSources, profileFacts } from '../lib/rules/fromTaxProfiles';
import { factSourcesProblem, stampFactSources } from '../lib/rules/factSourcesSave';
import type { Fact, FactSources } from '../lib/rules/facts';

type R = Rule<TaxEffect>;
const rule = (id: string, extra: Partial<R> = {}): R => ({
  id, name: id, scope: 'line', when: [{ attribute: 'country', op: 'in', values: ['US'] }], combine: 'accumulate',
  effect: { kind: 'rate', level: 'state', name: id, rate: 0.05 }, validFrom: '2026-01-01',
  source: { authority: 'Auth A', url: 'https://a.example/' }, status: 'calculation', ...extra,
}) as R;

test('D-36 rules-tools: the source index keeps each URL once, every authority once and the retrieved range', () => {
  const rules = [
    rule('r1', { source: { authority: 'Auth A', url: 'https://a.example/', retrieved: '2026-03-01' } }),
    rule('r2', { source: { authority: 'Auth B', url: 'https://a.example/', retrieved: '2026-01-15' } }),
    rule('r3', { source: { authority: 'Auth A', url: 'https://a.example/', retrieved: '2026-05-20' } }),
    rule('r4', { source: { authority: 'Auth A', url: 'https://a.example/', retrieved: '2026-02-01' } }),
    rule('r5', { source: { authority: 'Auth C', url: 'https://c.example/' } }),
    rule('r6', { source: { authority: 'Auth D', url: '' } }),
    rule('r7', { source: undefined as unknown as R['source'] }),
  ];
  assert.deepEqual(ruleSourceIndex(rules), [
    { url: 'https://a.example/', authorities: ['Auth A', 'Auth B'], ruleIds: ['r1', 'r2', 'r3', 'r4'], ruleCount: 4, retrievedFrom: '2026-01-15', retrievedTo: '2026-05-20' },
    { url: 'https://c.example/', authorities: ['Auth C'], ruleIds: ['r5'], ruleCount: 1 },
  ]);
});

const URLS = ['https://a.example/', 'https://b.example/', 'https://c.example/', 'https://d.example/', 'https://e.example/'];
const SOURCE_RULES = URLS.map((url, i) => rule(`s${i}`, { source: { authority: `Auth ${i}`, url } }));

test('D-36 rules-tools: the checker asks each URL once with a GET that follows redirects and names itself', async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push([String(input), init]);
    const url = String(input);
    if (url === URLS[0]) return new Response('', { status: 200 });
    if (url === URLS[1]) { const r = new Response('', { status: 200 }); Object.defineProperty(r, 'url', { value: URLS[1] }); return r; }
    if (url === URLS[2]) { const r = new Response('', { status: 301 }); Object.defineProperty(r, 'url', { value: 'https://moved.example/' }); return r; }
    if (url === URLS[3]) throw 'socket hang up';
    throw new Error('ENOTFOUND');
  }) as typeof fetch;
  const report = await checkRuleSources([...SOURCE_RULES, SOURCE_RULES[0]], '2026-12-04', { fetchImpl });
  assert.deepEqual(calls.map(([url, init]) => [url, init?.method, init?.redirect, (init?.headers as Record<string, string>)['user-agent'], init?.signal instanceof AbortSignal]),
    URLS.map(url => [url, 'GET', 'follow', 'ledgerflow-rule-source-check/1.0 (+by hand; not a crawler)', true]));
  assert.deepEqual(report.entries.map(e => e.result), [
    { url: URLS[0], status: 'answered', httpStatus: 200, detail: 'answered' },
    { url: URLS[1], status: 'answered', httpStatus: 200, detail: 'answered' },
    { url: URLS[2], status: 'http-error', httpStatus: 301, finalUrl: 'https://moved.example/', detail: 'the authority answered 301' },
    { url: URLS[3], status: 'unreachable', detail: 'socket hang up' },
    { url: URLS[4], status: 'unreachable', detail: 'ENOTFOUND' },
  ]);
  assert.deepEqual(report.totals, { answered: 2, 'http-error': 1, unreachable: 2, skipped: 0 });
  assert.equal(report.urlCount, 5);
  assert.equal(report.checkedAt, '2026-12-04');
  assert.equal(report.entries[0].ruleCount, 2);
});

test('D-36 rules-tools: a request is cut off at its timeout; the default waits ten seconds; no fetcher is an error', async () => {
  // the stub answers after 60 ms unless the request is aborted first
  const slow = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(new Response('', { status: 200 })), 60);
    init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); });
  })) as typeof fetch;
  const cut = await checkRuleSources(SOURCE_RULES.slice(0, 1), 'd', { fetchImpl: slow, timeoutMs: 5 });
  assert.deepEqual(cut.entries[0].result, { url: URLS[0], status: 'unreachable', detail: 'no answer within 5 ms' });
  const waited = await checkRuleSources(SOURCE_RULES.slice(0, 1), 'd', { fetchImpl: slow });
  assert.equal(waited.entries[0].result.status, 'answered');
  await assert.rejects(checkRuleSources(SOURCE_RULES.slice(0, 1), 'd'), { message: 'checkRuleSources needs a fetch implementation or dryRun' });
  const dry = await checkRuleSources(SOURCE_RULES, 'd', { dryRun: true, urls: [URLS[4], URLS[2]] });
  assert.deepEqual(dry.entries.map(e => [e.url, e.result.status, e.result.detail]), [
    [URLS[2], 'skipped', 'dry run: no request made'], [URLS[4], 'skipped', 'dry run: no request made'],
  ]);
});

const REPORT: SourceReport = {
  checkedAt: '2026-12-04',
  urlCount: 5,
  totals: { answered: 2, 'http-error': 1, unreachable: 1, skipped: 1 },
  entries: [
    { url: 'https://z.example/', authorities: ['Z'], ruleIds: ['a'], ruleCount: 1, result: { url: 'https://z.example/', status: 'answered', httpStatus: 200, detail: 'answered' } },
    { url: 'https://a.example/', authorities: ['A', 'B'], ruleIds: ['b', 'c'], ruleCount: 2, result: { url: 'https://a.example/', status: 'answered', httpStatus: 200, detail: 'answered' } },
    { url: 'https://s.example/', authorities: ['S'], ruleIds: ['d'], ruleCount: 1, result: { url: 'https://s.example/', status: 'skipped', detail: 'dry run: no request made' } },
    { url: 'https://h.example/', authorities: ['H'], ruleIds: ['e', 'f', 'g'], ruleCount: 3, result: { url: 'https://h.example/', status: 'http-error', httpStatus: 404, detail: 'the authority answered 404' } },
    { url: 'https://u.example/', authorities: ['U'], ruleIds: ['h'], ruleCount: 1, result: { url: 'https://u.example/', status: 'unreachable', detail: 'ENOTFOUND' } },
  ],
};

test('D-36 rules-tools: report lines and markdown put failures first, then errors, skipped, answered by URL', () => {
  assert.deepEqual(sourceReportLines(REPORT), [
    'unreachable\thttps://u.example/\t1 rule\tENOTFOUND',
    'http-error (404)\thttps://h.example/\t3 rules\tthe authority answered 404',
    'skipped\thttps://s.example/\t1 rule\tdry run: no request made',
    'answered (200)\thttps://a.example/\t2 rules\tanswered',
    'answered (200)\thttps://z.example/\t1 rule\tanswered',
  ]);
  assert.equal(sourceReportSummary(REPORT),
    '2 of 5 source URLs answered, 1 answered with an error status, 1 could not be reached, 1 were not checked. A URL answering 200 shows the page exists today, not that the row still matches it.');
  assert.equal(sourceReportSummary({ ...REPORT, totals: { answered: 5, 'http-error': 0, unreachable: 0, skipped: 0 } }),
    '5 of 5 source URLs answered. A URL answering 200 shows the page exists today, not that the row still matches it.');
  assert.equal(sourceReportMarkdown(REPORT), [
    '# Rule pack source check — 2026-12-04',
    '',
    sourceReportSummary(REPORT),
    '',
    'Every rule of every pack carries an official source. This run read each **unique** source URL once',
    '(many rules share one page). It checks that the page answers; it does not read the page, so it is not',
    'a review of the rule. A person still confirms each row against the source before a filing position.',
    '',
    '| status | URL | rules | detail |',
    '| --- | --- | --- | --- |',
    '| unreachable | https://u.example/ | 1 | U — ENOTFOUND |',
    '| http-error (404) | https://h.example/ | 3 | H — the authority answered 404 |',
    '| skipped | https://s.example/ | 1 | S — dry run: no request made |',
    '| answered (200) | https://a.example/ | 2 | A; B — answered |',
    '| answered (200) | https://z.example/ | 1 | Z — answered |',
    '',
  ].join('\n'));
});

test('D-36 rules-tools: the linter names each problem in its own words, on its pack and rule', () => {
  const bad = {
    id: ' ', name: '', scope: 'world', when: [], validFrom: '2026-1-1', validTo: '26-12-31',
    source: { authority: ' ', url: 'http://x.example/', retrieved: 'yesterday' }, status: 'approved', combine: 'replace',
  } as unknown as R;
  // an id of spaces is not an id, but it is still quoted (as the blank it is) on each problem
  assert.deepEqual(ruleLintLines(lintRule(bad, { pack: 'p' })), [
    'p:  : id: the rule needs an id',
    'p:  : name: the rule needs a name',
    'p:  : scope: scope is world, not line, document or entity-period',
    'p:  : when: a rule without conditions would apply to everything',
    'p:  : validFrom: the rule needs a validFrom date (YYYY-MM-DD)',
    'p:  : validTo: validTo must be a date (YYYY-MM-DD)',
    'p:  : source: the source needs an authority',
    'p:  : source: the source needs an https url',
    'p:  : source: retrieved must be a date (YYYY-MM-DD)',
    'p:  : status: status is approved; it must be one of calculation, reviewed, filing-ready',
    'p:  : shape: combine is replace, not accumulate, override or exclude',
    'p:  : shape: the rule needs an effect',
  ]);
  const odd = { id: 7, name: 'n', scope: 'line', when: ['x'], validFrom: '2026-02-01x', source: null, status: 'reviewed', combine: 'override', targets: [], effect: null } as unknown as R;
  assert.deepEqual(lintRule(odd), [
    { field: 'id', problem: 'the rule needs an id' },
    { field: 'validFrom', problem: 'the rule needs a validFrom date (YYYY-MM-DD)' },
    { field: 'source', problem: 'the rule needs a source (authority and url)' },
    { field: 'status', problem: "status is reviewed, this lane writes 'calculation'" },
    { field: 'targets', problem: 'a rule that overrides must name what it replaces' },
    { field: 'shape', problem: 'the rule needs an effect' },
  ]);
  assert.deepEqual(lintRule({ ...rule('ok'), status: 'filing-ready' } as R, { requireCalculationStatus: false }), []);
  assert.deepEqual(ruleLintLines(lintRule({ ...rule('ex'), combine: 'exclude', validFrom: '2026-02-01', validTo: '2026-01-31', source: { authority: 'A', url: 5 } } as unknown as R)), [
    'ex: validTo: validTo is before validFrom',
    'ex: source: the source needs an https url',
    'ex: targets: a rule that excludes must name what it switches off',
  ]);
  // a rule may end the day it starts
  assert.deepEqual(lintRule(rule('day', { validTo: '2026-01-01' })), []);
});

test('D-36 rules-tools: lintRules adds repeated ids and targets no rule defines; the summary counts both', () => {
  const rules = [
    rule('a'),
    rule('b', { combine: 'override', targets: ['a', 'ghost'] }),
    rule('a', { name: 'again' }),
    { ...rule('x'), id: '  ' } as R,
    { ...rule('y'), id: undefined } as unknown as R,
  ];
  const problems = lintRules(rules, { pack: 'pk' });
  assert.deepEqual(ruleLintLines(problems), [
    'pk: a: duplicate-id: duplicate rule id',
    'pk:   : id: the rule needs an id',
    'pk: id: the rule needs an id',
    'pk: b: targets: targets ghost, which no rule defines',
  ]);
  assert.deepEqual(problems[0], { pack: 'pk', rule: 'a', field: 'duplicate-id', problem: 'duplicate rule id' });
  assert.deepEqual(lintRules([rule('t', { combine: 'exclude', targets: ['none'] })]), [{ rule: 't', field: 'targets', problem: 'targets none, which no rule defines' }]);
  assert.equal(ruleLintSummary(rules, problems), '5 rule(s) checked, 4 problem(s)');
});

const c = (attribute: string, values?: string[]) => ({ attribute, op: values ? 'in' : 'exists', ...(values ? { values } : {}) }) as R['when'][number];
const COVERAGE_PACKS: TaxRulePack[] = [
  { id: 'p1', name: 'P1', unmapped: [], rules: [
    rule('tx-exempt', { when: [c('country', ['US']), c('state', ['TX'])], combine: 'override', targets: ['tx-rate'], validFrom: '2024-05-01', source: { authority: 'B', url: 'https://b.example/' } }),
    rule('tx-rate', { when: [c('country', ['US']), c('state', ['TX', 'TX'])], validFrom: '2020-01-01' }),
    rule('us-nexus', { effect: { kind: 'nexus' } as never, validFrom: '2019-06-01' }),
    rule('old', { when: [c('country', ['US']), c('state', ['CA'])], validFrom: '2010-01-01', validTo: '2025-12-31' }),
    rule('ends-today', { when: [c('country', ['US']), c('state', ['NY'])], validFrom: '2026-01-01', validTo: '2026-06-30' }),
  ] },
  { id: 'p2', name: 'P2', unmapped: [], rules: [
    rule('tx-filing', { when: [c('country', ['US']), c('state', ['TX'])], effect: { kind: 'filing' } as never, validFrom: '2026-06-30' }),
    rule('future', { when: [c('country', ['US']), c('state', ['WA'])], validFrom: '2026-07-01' }),
    rule('eu-rc', { when: [c('buyerCountry', ['DE', 'FR'])], effect: { kind: 'reverse-charge' } as never }),
    rule('region-only', { when: [c('state', ['ON'])], effect: { kind: 'registration-threshold' } as never }),
    rule('none', { when: [c('activity', ['retail']), c('country')], effect: { kind: 'use-tax' } as never }),
    rule('tx-again', { when: [c('country', ['US']), c('state', ['TX'])], combine: 'exclude', targets: ['x'], validFrom: '2022-01-01' }),
  ] },
];
const row = (place: string, country: string, region: string | undefined, kinds: object, rules: number, sources: number, from: string, to: string, packs: string[]) =>
  ({ place, country, ...(region ? { region } : {}), kinds, rules, sources, earliestValidFrom: from, latestValidFrom: to, packs });

test('D-36 rules-tools: coverage on 30 June 2026 — rules that start or end that day count, places sort by country and region', () => {
  // in force: tx-exempt, tx-rate, us-nexus, ends-today (ends that day), tx-filing (starts that day), eu-rc,
  // region-only, none (no place, still a rule) and tx-again = 9; old has ended and future has not started
  const coverage = ruleCoverage({ packs: COVERAGE_PACKS, asOf: '2026-06-30' });
  assert.deepEqual(coverage, {
    asOf: '2026-06-30',
    rows: [
      row('ON', '', 'ON', { registration: 1 }, 1, 1, '2026-01-01', '2026-01-01', ['p2']),
      row('DE', 'DE', undefined, { 'reverse-charge': 1 }, 1, 1, '2026-01-01', '2026-01-01', ['p2']),
      row('FR', 'FR', undefined, { 'reverse-charge': 1 }, 1, 1, '2026-01-01', '2026-01-01', ['p2']),
      row('US', 'US', undefined, { nexus: 1 }, 1, 1, '2019-06-01', '2019-06-01', ['p1']),
      row('US/NY', 'US', 'NY', { rate: 1 }, 1, 1, '2026-01-01', '2026-01-01', ['p1']),
      // an override and an exclude are taxability answers; two source URLs; dates from 2020 to the filing rule's
      row('US/TX', 'US', 'TX', { taxability: 2, rate: 1, filing: 1 }, 4, 2, '2020-01-01', '2026-06-30', ['p1', 'p2']),
    ],
    gaps: [
      { kind: 'rate', places: ['ON', 'DE', 'FR', 'US'] },
      { kind: 'nexus', places: ['ON', 'DE', 'FR', 'US/NY', 'US/TX'] },
      { kind: 'filing', places: ['ON', 'DE', 'FR', 'US', 'US/NY'] },
      { kind: 'registration', places: ['DE', 'FR', 'US', 'US/NY', 'US/TX'] },
    ],
    totals: { places: 6, rules: 9, packs: 2 },
  });
  assert.deepEqual(RULE_COVERAGE_CSV_HEADERS, [
    'Place', 'Country', 'Region', 'Rules', 'Rate', 'Nexus', 'Filing', 'Registration', 'Taxability', 'Marketplace',
    'Withholding', 'Reverse charge', 'Scheme', 'Use tax', 'Import VAT', 'Packs', 'Distinct sources', 'Earliest validFrom', 'Latest validFrom',
  ]);
  assert.deepEqual(ruleCoverageCsvRows(coverage), [
    ['ON', '', 'ON', 1, '', '', '', 1, '', '', '', '', '', '', '', 'p2', 1, '2026-01-01', '2026-01-01'],
    ['DE', 'DE', '', 1, '', '', '', '', '', '', '', 1, '', '', '', 'p2', 1, '2026-01-01', '2026-01-01'],
    ['FR', 'FR', '', 1, '', '', '', '', '', '', '', 1, '', '', '', 'p2', 1, '2026-01-01', '2026-01-01'],
    ['US', 'US', '', 1, '', 1, '', '', '', '', '', '', '', '', '', 'p1', 1, '2019-06-01', '2019-06-01'],
    ['US/NY', 'US', 'NY', 1, 1, '', '', '', '', '', '', '', '', '', '', 'p1', 1, '2026-01-01', '2026-01-01'],
    ['US/TX', 'US', 'TX', 4, 1, '', 1, '', 2, '', '', '', '', '', '', 'p1 p2', 2, '2020-01-01', '2026-06-30'],
  ]);
});

test('D-36 rules-tools: coverage with no date counts every rule; each effect kind has its coverage kind', () => {
  const all = ruleCoverage({ packs: [COVERAGE_PACKS[0]] });
  assert.equal(all.asOf, '');
  assert.deepEqual(all.rows.map(r => [r.place, r.rules, r.earliestValidFrom, r.latestValidFrom]), [
    ['US', 1, '2019-06-01', '2019-06-01'], ['US/CA', 1, '2010-01-01', '2010-01-01'], ['US/NY', 1, '2026-01-01', '2026-01-01'], ['US/TX', 2, '2020-01-01', '2024-05-01'],
  ]);
  assert.deepEqual(all.totals, { places: 4, rules: 5, packs: 1 });
  const kinds = ['sales-tax-holiday', 'il-foreign-resident-service', 'nexus', 'registration-threshold', 'filing', 'marketplace', 'withholding-default',
    'reverse-charge', 'flat-rate-scheme', 'scheme-threshold', 'use-tax', 'import-vat'];
  assert.deepEqual(kinds.map(kind => coverageKindOf(rule('k', { effect: { kind } as never }))), [
    'taxability', 'taxability', 'nexus', 'registration', 'filing', 'marketplace', 'withholding', 'reverse-charge', 'scheme', 'scheme', 'use-tax', 'import-vat',
  ]);
  assert.equal(coverageKindOf(rule('r')), 'rate');
  assert.equal(coverageKindOf(rule('o', { combine: 'override' })), 'taxability');
  // a condition with no values names no place
  assert.deepEqual(coveragePlacesOf(rule('x', { when: [c('country'), c('state')] })), []);
  assert.deepEqual(coveragePlacesOf(rule('y', { when: [c('country', ['US', 'CA']), c('state', ['WA'])] })), [
    { place: 'US/WA', country: 'US', region: 'WA' }, { place: 'CA/WA', country: 'CA', region: 'WA' },
  ]);
});

const pdRule = (id: string, extra: Partial<R> = {}): R => rule(id, {
  name: id.toUpperCase(),
  when: [c('state', ['TX']), c('country', ['US', 'CA']), c('exemptStatus')],
  effect: { kind: 'rate', level: 'state', name: id, rate: 0.0625 } as never,
  ...extra,
});

test('D-36 rules-tools: a rule\'s snapshot — sorted conditions, a rate only where the effect has one, no source as blank', () => {
  const when = ['country=US|CA', 'exemptStatus=exists', 'state=TX'];
  const base = { scope: 'line', combine: 'accumulate', validFrom: '2026-01-01', when };
  assert.deepEqual(snapshotRule('p', pdRule('a', { validTo: '2026-12-31' })),
    { pack: 'p', id: 'a', name: 'A', ...base, validTo: '2026-12-31', isRate: true, rate: 0.0625, effectKind: 'rate', sourceUrl: 'https://a.example/' });
  // a use-tax rule carries a rate but is not a rate rule
  assert.deepEqual(snapshotRule('q', pdRule('u', { effect: { kind: 'use-tax', state: 'TX', stateName: 'Texas', rate: 0.07, note: '' }, source: undefined as never })),
    { pack: 'q', id: 'u', name: 'U', ...base, isRate: false, rate: 0.07, effectKind: 'use-tax', sourceUrl: '' });
  assert.deepEqual(snapshotRule('q', pdRule('n', { effect: { kind: 'nexus' } as never, when: [] })),
    { pack: 'q', id: 'n', name: 'N', ...base, when: [], isRate: false, effectKind: 'nexus', sourceUrl: 'https://a.example/' });
});

test('D-36 rules-tools: the pack diff — added, ended and changed rules, with rates in percent', () => {
  const before = [
    snapshotRule('p', pdRule('a', { validTo: '2026-12-31' })),
    snapshotRule('q', pdRule('u', { effect: { kind: 'use-tax', state: 'TX', stateName: 'Texas', rate: 0.07, note: '' } })),
    snapshotRule('p', pdRule('gone', { validTo: '2025-06-30', effect: { kind: 'rate', level: 'state', name: 'g', rate: 0.0825 } as never })),
    snapshotRule('p', pdRule('gone2')),
    snapshotRule('q', pdRule('n', { effect: { kind: 'nexus' } as never, when: [] })),
  ];
  const after = [
    snapshotRule('p', pdRule('a', { name: 'A2', effect: { kind: 'rate', level: 'state', name: 'a', rate: 0.07 } as never, when: [c('country', ['US'])] })),
    before[1],
    snapshotRule('p', pdRule('new', { effect: { kind: 'rate', level: 'state', name: 'n', rate: 0.1 } as never })),
    snapshotRule('p', pdRule('new2', { effect: { kind: 'filing' } as never })),
    snapshotRule('q', pdRule('n', { effect: { kind: 'rate', level: 'state', name: 'n', rate: 0.05 } as never, when: [] })),
  ];
  const diff = diffRuleSnapshots(before, after, { beforeDate: '2026-01-01', afterDate: '2026-12-04' });
  assert.deepEqual([diff.added.map(r => r.id), diff.ended.map(r => r.id), diff.unchanged], [['new', 'new2'], ['gone', 'gone2'], 1]);
  assert.deepEqual(diff.changed, [
    { id: 'a', pack: 'p', name: 'A2', fields: [
      { field: 'name', before: 'A', after: 'A2' },
      { field: 'validTo', before: '2026-12-31', after: '—' },
      { field: 'rate', before: '0.0625', after: '0.07' },
      { field: 'when', before: 'country=US|CA, exemptStatus=exists, state=TX', after: 'country=US' },
    ] },
    { id: 'n', pack: 'q', name: 'N', fields: [{ field: 'rate', before: '—', after: '0.05' }, { field: 'effectKind', before: 'nexus', after: 'rate' }] },
  ]);
  assert.equal(packDiffMarkdown(diff), [
    '# Rule pack changes — 2026-01-01 → 2026-12-04',
    '',
    '2 added, 2 ended, 2 changed (1 unchanged). Check each row below against the source it names before a filing position: a change here is what the packs now say, not a reviewed tax answer.',
    '',
    '## Added rules',
    '',
    '| rule | pack | from | rate | source |',
    '| --- | --- | --- | --- | --- |',
    '| NEW | p | 2026-01-01 | 10% | https://a.example/ |',
    '| NEW2 | p | 2026-01-01 |  | https://a.example/ |',
    '',
    '## Rules that ended (no longer in the packs)',
    '',
    '| rule | pack | was from | was to | rate |',
    '| --- | --- | --- | --- | --- |',
    '| GONE | p | 2026-01-01 | 2025-06-30 | 8.25% |',
    '| GONE2 | p | 2026-01-01 | — | 6.25% |',
    '',
    '## Changed rules',
    '',
    '| rule | field | was | is now |',
    '| --- | --- | --- | --- |',
    '| A2 | name | A | A2 |',
    '| A2 | validTo | 2026-12-31 | — |',
    '| A2 | rate | 6.25% | 7% |',
    '| A2 | when | country=US|CA, exemptStatus=exists, state=TX | country=US |',
    '| N | rate | — | 0.05 |',
    '| N | effectKind | nexus | rate |',
    '',
  ].join('\n'));
  const same = diffRuleSnapshots(before.slice(0, 1), before.slice(0, 1), { afterDate: '2026-12-04' });
  assert.deepEqual(same, { afterDate: '2026-12-04', added: [], ended: [], changed: [], unchanged: 1 });
  assert.equal(packDiffMarkdown(same), '# Rule pack changes — 2026-12-04\n\nNo rule was added, ended or changed. Nothing to review.\n');
  // a use-tax rule's rate is not a rate rule's: the added row shows none
  assert.match(packDiffMarkdown(diffRuleSnapshots([], [before[1]], { afterDate: 'd' })), /\| U \| q \| 2026-01-01 \| {2}\| https:\/\/a\.example\/ \|/);
});

test('D-36 rules-tools: a profile\'s facts — place fields that are set, basis, and each registration with its dates', () => {
  assert.deepEqual(profileFacts({
    place: { country: 'US', state: 'TX', county: '', city: 'Austin', district: 'mta' }, basis: 'cash',
    registrations: [{ kind: 'sales_tax', number: '32', place: { country: 'US', state: 'TX' }, validFrom: '2026-01-01' }],
  }), [
    { attribute: 'country', value: 'US', evidence: { kind: 'declared' } },
    { attribute: 'state', value: 'TX', evidence: { kind: 'declared' } },
    { attribute: 'city', value: 'Austin', evidence: { kind: 'declared' } },
    { attribute: 'district', value: 'mta', evidence: { kind: 'declared' } },
    { attribute: 'accountingMethod', value: 'cash', evidence: { kind: 'declared' } },
    { attribute: 'registration', value: 'sales_tax:US-TX:32', validFrom: '2026-01-01', validTo: undefined, evidence: { kind: 'registration', ref: '32' } },
  ]);
  assert.deepEqual(profileFacts({ name: 'n' }), []);
  assert.deepEqual(factSources(
    { books: { name: 'b', place: { country: 'IL' } }, labels: { 'e:a': { basis: 'accrual' } } },
    { books: [{ attribute: 'activity', value: 'retail' }], labels: { 'e:a': [{ attribute: 'legalForm', value: 'llc' }], 'e:b': [{ attribute: 'activity', value: 'x' }] } },
  ), {
    books: [{ attribute: 'activity', value: 'retail' }, { attribute: 'country', value: 'IL', evidence: { kind: 'declared' } }],
    labels: {
      'e:a': [{ attribute: 'legalForm', value: 'llc' }, { attribute: 'accountingMethod', value: 'accrual', evidence: { kind: 'declared' } }],
      'e:b': [{ attribute: 'activity', value: 'x' }],
    },
  });
  assert.deepEqual(factSources(null, null), { books: [], labels: {} });
});

test('D-36 rules-tools: saved facts — only a change to what was checked drops the stamp; stored values are compared trimmed', () => {
  const stamp = { verifiedBy: 'u-1', verifiedAt: '2026-01-02' };
  const base: Fact = { attribute: 'registration', value: 'vat:IL:1', validFrom: '2026-01-01', validTo: '2026-12-31', evidence: { kind: 'registration', ref: 'R-1' } };
  // stored before trimming was enforced: " vat:IL:1 " with " R-1 " is the same fact as the trimmed one sent now
  const stored: FactSources = { books: [{ ...base, value: ' vat:IL:1 ', evidence: { kind: 'registration', ref: ' R-1 ', ...stamp } }] };
  const keeps = (sent: Fact) => stampFactSources({ books: [sent] }, stored, 'u-2', '2026-12-04').facts.books![0].evidence;
  assert.deepEqual(keeps(base), { kind: 'registration', ref: 'R-1', ...stamp });
  for (const changed of [
    { ...base, validFrom: '2026-02-01' }, { ...base, validFrom: undefined }, { ...base, validTo: '2026-11-30' },
    { ...base, evidence: { kind: 'registration' as const, ref: 'R-2' } }, { ...base, evidence: { kind: 'registration' as const } },
    { ...base, evidence: { kind: 'document' as const, ref: 'R-1' } },
  ]) assert.deepEqual(keeps(changed), changed.evidence, JSON.stringify(changed));
  // a stored fact with no evidence, an empty slot and a declared fact someone once stamped are never kept
  const junk = { books: [{ attribute: 'country', value: 'IL' }, null, { attribute: 'state', value: 'TX', evidence: { kind: 'declared', ...stamp } }] } as unknown as FactSources;
  const sent: Fact[] = [{ attribute: 'country', value: 'IL' }, { attribute: 'state', value: 'TX' }, { attribute: 'state', value: 'TX', evidence: { kind: 'declared' } }];
  assert.deepEqual(stampFactSources({ books: sent }, junk, 'u-2', '2026-12-04'), { facts: { books: sent }, verified: 0 });
  // asking to verify a declared fact stamps nothing; a document can be verified
  const ask = (kind: 'declared' | 'document') => ({ attribute: 'country', value: 'IL', evidence: { kind, verify: true } }) as unknown as Fact;
  assert.deepEqual(stampFactSources({ books: [ask('declared'), ask('document')] }, null, 'u-2', '2026-12-04'), {
    facts: { books: [{ attribute: 'country', value: 'IL', evidence: { kind: 'declared' } }, { attribute: 'country', value: 'IL', evidence: { kind: 'document', verifiedBy: 'u-2', verifiedAt: '2026-12-04' } }] },
    verified: 1,
  });
  assert.equal(factSourcesProblem({ books: [ask('document')] }), null);
  assert.equal(factSourcesProblem({ books: [ask('declared')] }), 'the books: a declared fact cannot be verified; add the document, registration or authority that shows it');
});
