/**
 * RCC-1: the report-consumer contract is complete and in step.
 * - every route on the report and balance routers has a declared contract (an undeclared route would let a filter
 *   through unchecked), and every contract names a route that exists;
 * - each registered report's contract agrees with its schema (labels in the contract ⇔ a `labels` parameter);
 * - Flo's run_report description and the coverage document are generated from the same contracts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

process.env.DATABASE_URL ||= 'postgresql://unused@127.0.0.1:1/unused';

interface Layer { route?: { path: string | string[]; methods: Record<string, boolean> }; handle?: { stack?: Layer[] }; name?: string }

function routesOf(router: { stack: Layer[] }): Array<{ method: string; path: string }> {
  const out: Array<{ method: string; path: string }> = [];
  const walk = (stack: Layer[]) => {
    for (const layer of stack) {
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const p of paths) for (const [m, on] of Object.entries(layer.route.methods)) if (on && m !== '_all') out.push({ method: m.toUpperCase(), path: p });
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk(router.stack);
  return out;
}

test('every report and balance route declares its contract, and every contract has its route', async () => {
  const { createReportRouter } = await import('../server/routes/reportRoutes');
  const { createBalanceRouter } = await import('../server/routes/balanceRoutes');
  const { ROUTE_CONTRACTS, routeContract } = await import('../server/reports/reportContracts');
  const mounts = { reports: routesOf(createReportRouter() as unknown as { stack: Layer[] }), balances: routesOf(createBalanceRouter() as unknown as { stack: Layer[] }) };
  for (const [mount, routes] of Object.entries(mounts) as Array<['reports' | 'balances', Array<{ method: string; path: string }>]>) {
    // the registered reports check their own parameters against each report's strict schema
    for (const r of routes.filter(r => !r.path.startsWith('/registry'))) {
      assert.ok(routeContract(mount, r.method, r.path), `${mount} ${r.method} ${r.path} has no contract in reportContracts.ts`);
    }
    for (const c of ROUTE_CONTRACTS.filter(c => c.mount === mount)) {
      assert.ok(routes.some(r => r.method === c.method && r.path === c.path), `contract ${mount} ${c.method} ${c.path} names no route`);
    }
  }
  assert.ok(mounts.balances.length >= 24 && mounts.reports.length >= 20, 'the routers were read');
});

test('registered reports: the contract and the schema agree on labels, and the route contracts point at real reports', async () => {
  await import('../server/services/registeredReportsService');
  const { listRegisteredReports, reportParamNames } = await import('../server/services/registeredReportCore');
  const { ROUTE_CONTRACTS, REGISTRY_LABEL_REPORT_IDS } = await import('../server/reports/reportContracts');
  const defs = listRegisteredReports();
  assert.equal(defs.length, 19);
  for (const def of defs) {
    const params = reportParamNames(def);
    assert.equal(params.includes('labels'), Boolean(def.contract.labels), `${def.id}: labels in the schema ⇔ labels in the contract`);
    assert.equal(params.includes('basis'), def.contract.basis.length > 1, `${def.id}: a basis parameter ⇔ more than one basis`);
    // a label-filtered balance must say what it leaves out
    if (def.contract.labels && def.contract.figures !== 'activity' && def.contract.openingBalances !== 'not-applicable') assert.equal(def.contract.labels.openingBalancesWithLabels, 'excluded-unattributable', def.id);
  }
  assert.deepEqual([...REGISTRY_LABEL_REPORT_IDS].sort(), defs.filter(d => d.contract.labels).map(d => d.id).sort());
  // a note whose route was renamed or removed would vanish from the document without a word
  const { ROUTE_NOTES } = await import('../server/reports/reportNotes');
  const routes = new Set(ROUTE_CONTRACTS.map(c => `${c.mount} ${c.method} ${c.path}`));
  assert.deepEqual(Object.keys(ROUTE_NOTES).filter(key => !routes.has(key)), []);
  for (const c of ROUTE_CONTRACTS.filter(c => c.registryId)) assert.ok(defs.some(d => d.id === c.registryId), `${c.path} → ${c.registryId}`);
});

test('the coverage document and Flo\'s run_report description come from the contracts', async () => {
  const { renderReportFilterCoverage } = await import('../server/reports/reportCoverage');
  assert.equal(fs.readFileSync('docs/REPORT_FILTER_COVERAGE.md', 'utf8'), renderReportFilterCoverage(), 'run `npm run report:coverage`');
  const tools = JSON.parse(fs.readFileSync('assistant/tools.json', 'utf8')) as { functionDeclarations: Array<{ name: string; parametersJsonSchema: { properties: Record<string, { description?: string }> } }> };
  const runReport = tools.functionDeclarations.find(f => f.name === 'run_report');
  const { runReportParamsDescription } = await import('../server/reports/reportContracts');
  assert.equal(runReport?.parametersJsonSchema.properties.params.description, runReportParamsDescription(), 'run `npm run commands:generate`');
  for (const path of ['profit-and-loss', 'trial-balance', 'balance-sheet', 'cash-flow', 'general-ledger', 'explain', 'registry/profit-and-loss']) assert.match(runReportParamsDescription(), new RegExp(`\\b${path}\\b`));
});

test('HARD-2: every report and parameter named to the model exists', async () => {
  const { routeContract, runReportNamesDescription } = await import('../server/reports/reportContracts');
  const said = runReportNamesDescription();
  for (const [report, params] of [['profit-and-loss', ['startDate', 'endDate']], ['by-label', ['dimensionId', 'startDate', 'endDate']], ['inventory-details', ['startDate', 'endDate']],
    ['party-balances', ['asOfDate']], ['aging', ['type']]] as const) {
    const contract = routeContract('reports', 'GET', `/${report}`);
    assert.ok(contract && said.includes(report), report);
    for (const p of params) assert.ok(contract.params.includes(p) && said.includes(p), `${report}: ${p}`);
  }
  assert.equal([...said.matchAll(/\b[a-z]+(?:-[a-z]+)+\b/g)].length, 4, 'no other address is named');
});

test('contractProblem: unknown, repeated and label-like parameters are refused with a reason', async () => {
  const { contractProblem, routeContract } = await import('../server/reports/reportContracts');
  const pl = routeContract('reports', 'GET', '/profit-and-loss')!;
  assert.equal(contractProblem(pl, { workspaceId: 'w', startDate: '2026-01-01', labels: 'property=P1', _read: '1' }), null);
  assert.equal(contractProblem(pl, { workspaceId: 'w', currency: 'EUR' })?.code, 'UNSUPPORTED_PARAMETER');
  assert.equal(contractProblem(pl, { workspaceId: 'w', labels: ['a', 'b'] })?.code, 'INVALID_INPUT');
  const aging = routeContract('reports', 'GET', '/aging')!;
  const refused = contractProblem(aging, { workspaceId: 'w', type: 'ar', property: 'P1' });
  assert.equal(refused?.code, 'LABEL_UNSUPPORTED');
  assert.match(refused!.message, /refused rather than ignored/);
  assert.equal(contractProblem(routeContract('balances', 'GET', '/activity')!, { workspaceId: 'w', from: 'a', to: 'b', labelDimension: 'x' })?.code, 'LABEL_UNSUPPORTED');
  assert.equal(routeContract('reports', 'GET', '/profit-and-loss/'), pl, 'a trailing slash is the same route');
  const explainPost = routeContract('reports', 'POST', '/explain')!;
  assert.equal(contractProblem(explainPost, { workspaceId: 'w', accountIds: ['a'], labels: 'property=P1' }), null);
  assert.equal(contractProblem(explainPost, { workspaceId: 'w', accountIds: ['a'], _read: '1' })?.code, 'UNSUPPORTED_PARAMETER', 'the GET cache bypass means nothing in a POST body; refused, as the route\'s strict schema does');
});

test('routeContract trims trailing slashes in linear time (Sonar on #1349: no backtracking regex on the request path)', async () => {
  const { routeContract } = await import('../server/reports/reportContracts');
  assert.equal(routeContract('reports', 'GET', '/profit-and-loss///')?.path, '/profit-and-loss');
  assert.equal(routeContract('balances', 'GET', '//')?.path, '/', 'a path of slashes is the root route, still checked');
  const started = Date.now();
  assert.equal(routeContract('reports', 'GET', `/a${'/'.repeat(200_000)}b`), undefined);
  assert.ok(Date.now() - started < 200);
});

test('routeContract matches paths the way Express does, ignoring case (Codex P2 on #1349: /AGING must not bypass the contract)', async () => {
  const { contractProblem, routeContract } = await import('../server/reports/reportContracts');
  const aging = routeContract('reports', 'GET', '/aging');
  for (const path of ['/AGING', '/Aging', '/aGiNg/']) assert.equal(routeContract('reports', 'GET', path), aging, path);
  assert.equal(contractProblem(routeContract('reports', 'GET', '/AGING')!, { workspaceId: 'w', type: 'ar', labels: 'department=OPS' })?.code, 'LABEL_UNSUPPORTED');
  assert.equal(routeContract('balances', 'GET', '/ACTIVITY'), routeContract('balances', 'GET', '/activity'));
});

test('coverage table cells escape backslashes before pipes, so no cell can end early (CodeQL on #1349)', async () => {
  const { markdownCell } = await import('../server/reports/reportCoverage');
  assert.equal(markdownCell('a|b'), 'a\\|b');
  assert.equal(markdownCell('a\\|b'), 'a\\\\\\|b', 'the backslash stays text and the pipe stays escaped');
  assert.equal(markdownCell('one\ntwo\r\nthree'), 'one two three');
  for (const text of ['x\\', '\\|\\|', 'p\\\\|q']) assert.equal(markdownCell(text).split(/(?<!\\)(?:\\\\)*\|/).length, 1, text);
});
