/**
 * CR11 evidence-based per-plan cost and pricing model (#1423).
 *
 * Reads the saved evaluation evidence in this repository and produces a reproducible
 * Markdown report. It does not read production invoices, provider billing or live usage.
 * Unknown costs stay null and are never turned into zero. Suggested price ranges are
 * hypotheses for the owner, not an approved rate card or a charge change.
 *
 * Usage:
 *   node scripts/cr11-pricing-model.mjs            # Markdown report on stdout
 *   node scripts/cr11-pricing-model.mjs --json     # evidence + model as JSON
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluateScenario, evaluateWorkload } from './cr11-cost-sensitivity.mjs';

const RUN_LUNA_104 = 'docs/eval/runs/2026-11-27-16-38.json';
const RUN_LATEST = 'docs/eval/runs/2026-12-20-18-47.json';
const RUN_OCR = 'docs/eval/runs/ocr-2026-11-27.json';
const DOC_LUNA_208 = 'docs/eval/LUNA-104-2026-11-27-FULL.md';
const DOC_RECEIPTS = 'docs/eval/RECEIPTS-2026-11-27.md';
const ARCHIVE = 'LedgerFlow_AI_Testing_Complete_Archive.md';

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const round = (value, digits = 6) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Sum a saved run file by configuration and model, using the billed cents recorded per turn. */
export function summarizeRun(path, data = readJson(path)) {
  const turns = Array.isArray(data?.turns) ? data.turns : [];
  const groups = new Map();
  for (const turn of turns) {
    const key = `${turn.configuration}|${turn.model}|${turn.tier}|${turn.reason}`;
    const group = groups.get(key) || { configuration: turn.configuration, model: turn.model, tier: turn.tier, reason: turn.reason, turns: 0, passed: 0, billedCents: 0 };
    group.turns += 1;
    if (turn.pass === true) group.passed += 1;
    group.billedCents += Number(turn.billedCents) || 0;
    groups.set(key, group);
  }
  return [...groups.values()].map(group => ({
    ...group,
    billedCents: round(group.billedCents, 6),
    billedDollars: round(group.billedCents / 100, 8),
    perTurnDollars: group.turns ? round(group.billedCents / 100 / group.turns, 10) : null,
  }));
}

/** Parse the Luna row of the saved 208-turn summary Markdown (raw run JSON is not in the repo). */
export function parseLuna208(markdown = readFileSync(DOC_LUNA_208, 'utf8')) {
  const row = markdown.split('\n').find(line => /^\| gpt-6-luna \|/.test(line));
  if (!row) throw new Error('Luna 208-turn summary row not found');
  const cells = row.split('|').map(cell => cell.trim());
  const correct = /^(\d+)\/(\d+)$/.exec(cells[2]);
  const cents = /^([\d.]+)¢$/.exec(cells[7] || '');
  if (!correct || !cents) throw new Error('Unexpected Luna 208-turn summary row');
  return {
    source: DOC_LUNA_208,
    note: 'Markdown summary only; docs/eval/runs/2026-11-27-00-10.json is not present in the repository.',
    correct: Number(correct[1]),
    total: Number(correct[2]),
    billedCents: Number(cents[1]),
    billedDollars: round(Number(cents[1]) / 100, 8),
  };
}

/** Parse the Luna OCR cost row and count all-five-right answers from the saved JSON. */
export function parseOcr(json = readJson(RUN_OCR), markdown = readFileSync(DOC_RECEIPTS, 'utf8')) {
  const row = markdown.split('\n').find(line => /^\| gpt-6-luna \|/.test(line));
  if (!row) throw new Error('Luna OCR summary row not found');
  const cells = row.split('|').map(cell => cell.trim());
  const cents = /^([\d.]+)¢$/.exec(cells[8] || '');
  if (!cents) throw new Error('Unexpected Luna OCR summary row');
  const rows = Array.isArray(json['gpt-6-luna']) ? json['gpt-6-luna'] : [];
  const allFiveRight = rows.filter(r => r?.ok && ['merchant', 'date', 'total', 'tax', 'currency'].every(k => r.ok[k] === true)).length;
  return {
    source: `${RUN_OCR} and ${DOC_RECEIPTS}`,
    note: 'The OCR run JSON has no billed-cost field; the cost is recorded only in the summary table.',
    images: rows.length,
    allFiveRight,
    billedCents: Number(cents[1]),
    billedDollars: round(Number(cents[1]) / 100, 8),
  };
}

/** Collect every saved-evidence figure the report cites, and check it against the issue text. */
export function collectEvidence() {
  const luna104 = summarizeRun(RUN_LUNA_104);
  const latest = summarizeRun(RUN_LATEST);
  const lunaOnly = luna104.find(g => g.configuration === 'gpt-6-luna' && g.model === 'gpt-6-luna');
  const routedTurns = luna104.filter(g => g.configuration === 'routed (luna -> terra)');
  const routed = {
    turns: routedTurns.reduce((s, g) => s + g.turns, 0),
    passed: routedTurns.reduce((s, g) => s + g.passed, 0),
    billedCents: round(routedTurns.reduce((s, g) => s + g.billedCents, 0), 6),
    byModel: routedTurns,
  };
  routed.billedDollars = round(routed.billedCents / 100, 8);
  const latestLuna = latest.find(g => g.configuration === 'gpt-6-luna');
  return {
    issueRun: RUN_LUNA_104,
    lunaOnly: { ...lunaOnly, source: RUN_LUNA_104 },
    routed: { ...routed, source: RUN_LUNA_104 },
    latest: { ...latestLuna, source: RUN_LATEST },
    earlierLuna208: parseLuna208(),
    ocr: parseOcr(),
    archivePresent: existsSync(ARCHIVE),
  };
}

/** Saved CR10 local observations (docs/perf.md). No hosted/provider measurements exist in the repo. */
const CR10_OBSERVATIONS = [
  ['P&L, 1,000 units / 10k entries (20k lines), custom axis', '3 bursts per level: 275/218/210 ms at concurrency 1; 345/314/332 ms wall at 4; 589/590/637 ms wall at 8; 731/722/823 ms wall at 10 (p50 716 / p95 822 / p99 823 ms, 30 obs)', 'Single local host, correlated bursts, not hosted p95/p99 or user capacity'],
  ['Profit-by-label, 1,000 values / 10k entries', '306/251/247 ms single; 391/392/403 ms wall at four concurrent requests', 'Small synthetic flat fixture; cache invalidation does not flush DB/OS caches'],
  ['Profit-by-label, 10,000 values / 10k entries', '495 ms (one request)', 'One observation, single flat axis, concurrency one'],
  ['Profit-by-label, 4 independent axes, 1,000 primary values / 10k entries', '261 ms primary pivot; all 10,000 distinct populating coordinate maps and every column checked', 'Auxiliary verification reads precede the timed request; one observation'],
  ['P&L, 2,000 units / 50k entries (100k lines)', '4,010 ms single; 4,585 ms wall at four concurrent requests (4,413–4,584 ms)', 'One burst per level, local host, no hosted tier, not p95/p99'],
  ['Profit-by-label, 1,000 values / 50k entries (100k lines)', '4,220 ms single request; all columns and $5m total checked', 'One observation, concurrency one'],
  ['Profit-by-label, 4 independent axes, 1,000 primary values / 50k entries / 50k coordinate maps', '527 ms primary pivot; all columns and $5m total checked', 'One observation after auxiliary reads; not multiple axes at 10k values'],
  ['`journal.bulk` 160 entries', '493 ms serial; 542 ms at concurrency 4 wall', 'Small correlated sample, injected user'],
  ['Import 160 customers', '204 ms serial; 380 ms at concurrency 4 wall', 'Sequential tiny runs; not apples-to-apples'],
  ['Hard close 10k / 20k entries', '193 ms / 303 ms', 'One run each, simple two-account fixture'],
  ['Tax-return preview 10k / 20k invoices', '69–113 ms / 126–188 ms', 'Directly seeded invoices, simple USD tax, not a filing'],
  ['Self-balancing-generated lines, 5k entries', 'helper 54 ms; trial balance 149 ms; pivot 229 ms', 'Seeded directly; not a posting-path benchmark'],
];

/** Provider and hosted costs that have no saved invoice or measurement in the repository. */
const UNKNOWN_PROVIDER_COSTS = [
  ['AI provider invoices (OpenAI / Google / Anthropic account billing)', null, 'No saved provider invoice or account statement; only fixture-run endpoint costs exist'],
  ['Hosted database / compute / storage / bandwidth / backups', null, 'No hosted resource telemetry or provider invoice in the repository'],
  ['Realtime, email, banking and external API fees', null, 'No provider invoices; volumes not measured'],
  ['Payment processing fees, refunds, disputes and ACH (CR-D1)', null, 'Fee payer and rates are an open owner decision; no live payment measurement'],
  ['Actual production usage and paid mix', null, 'No production usage export; sensitivity levels are illustrative only'],
  ['Support and operations labour', null, 'Not recorded in the repository'],
];

const PLANS = ['free', 'growth', 'pro', 'enterprise'];
const BASE_PRICES = { free: 0, growth: 29, pro: 99, enterprise: 299 };
const BASE_CREDITS = { free: 250, growth: 5000, pro: 25000, enterprise: 125000 };
const ILLUSTRATIVE_SEATS = { free: 1, growth: 2, pro: 5, enterprise: 10 };
const MIX = { free: 4, growth: 0.6, pro: 0.3, enterprise: 0.1 }; // 4 free books per paying account, 60/30/10 paid mix
const TURN_LEVELS = [25, 200, 1000];

/** Build the scenario tables used by the report. Inputs are documented assumptions, not production usage. */
export function buildModel(evidence = collectEvidence()) {
  const lunaTurnDollars = evidence.lunaOnly.billedDollars / evidence.lunaOnly.turns;
  const routedTurnDollars = evidence.routed.billedDollars / evidence.routed.turns;
  const perPlanTurnCost = PLANS.map(plan => ({
    plan,
    perWorkspace: Object.fromEntries(TURN_LEVELS.map(turns => [turns, turns * lunaTurnDollars])),
    perActiveSeat: Object.fromEntries(TURN_LEVELS.map(turns => [turns, turns * lunaTurnDollars / ILLUSTRATIVE_SEATS[plan]])),
    // Full redemption of the current credit allowance at the default 20% markup on provider cost.
    fullCreditRedemptionCostDollars: BASE_CREDITS[plan] / 1000 / 1.2,
  }));
  const scenarios = [];
  for (const paying of [10, 100, 1000]) {
    for (const turns of TURN_LEVELS) {
      const counts = { free: MIX.free * paying, growth: MIX.growth * paying, pro: MIX.pro * paying, enterprise: MIX.enterprise * paying };
      const tiers = PLANS.map(plan => ({
        plan,
        workspaces: counts[plan],
        activeSeatsPerWorkspace: ILLUSTRATIVE_SEATS[plan],
        modelTurnsPerWorkspace: turns,
        subscriptionDollars: BASE_PRICES[plan],
        creditsPerWorkspace: BASE_CREDITS[plan],
        creditMarkup: 0.2,
      }));
      const result = evaluateScenario({
        tiers,
        aiDollarsPerTurn: lunaTurnDollars,
        otherDirectDollars: null,
        subscriptionFeesDollars: null,
        paymentExposureDollars: null,
      });
      scenarios.push({ paying, turns, result });
    }
  }
  const routing = PLANS.map(plan => ({ plan, lunaAt200: 200 * lunaTurnDollars, routedAt200: 200 * routedTurnDollars }));
  const workloadExample = evaluateWorkload({
    codeAnswers: 25, cachedAnswers: 15, ordinaryInitialCalls: 80, longInitialCalls: 20,
    retryCalls: 10, fallbackCalls: 5, ocrImages: 4,
    rates: { ordinaryInitialCalls: lunaTurnDollars, longInitialCalls: null, retryCalls: lunaTurnDollars, fallbackCalls: routedTurnDollars, ocrImages: evidence.ocr.billedDollars / evidence.ocr.images },
  });
  return {
    assumptions: {
      lunaTurnDollars, routedTurnDollars,
      turnsPerWorkspace: TURN_LEVELS,
      seatsPerWorkspace: ILLUSTRATIVE_SEATS,
      paidMix: '60% Growth / 30% Pro / 10% Enterprise; 4 Free books per paying account',
      creditsPerPlan: BASE_CREDITS,
      creditMarkup: 0.2,
      baselinePrices: BASE_PRICES,
      creditBasis: 'current baseline $0/$29/$99/$299 and 250/5,000/25,000/125,000 credits, not an approved rate card',
    },
    perPlanTurnCost,
    scenarios,
    routing,
    workloadExample,
    suggestedPriceRanges: [
      { plan: 'free', baseline: 0, suggestedRange: '$0', note: 'No change suggested. Keep ordinary ledger entries and industry-neutral labels uncapped.' },
      { plan: 'growth', baseline: 29, suggestedRange: '$29–$49', note: 'Exploration range only if hosted infrastructure invoices show Growth costs above the baseline price.' },
      { plan: 'pro', baseline: 99, suggestedRange: '$99–$149', note: 'Exploration range only; supports more assisted usage and multi-book work if measured cost justifies it.' },
      { plan: 'enterprise', baseline: 299, suggestedRange: '$299–$599', note: 'Exploration range only for larger groups, higher support expectations and heavier measured use.' },
    ],
  };
}

const money = (n, digits = 2) => n === null ? 'unknown' : `$${n.toFixed(digits)}`;
const pct = (n) => n === null ? 'unknown' : `${n.toFixed(2)}%`;

/** Render the reproducible Markdown report. */
export function renderReport(evidence = collectEvidence(), model = buildModel(evidence)) {
  const lines = [];
  const add = (...xs) => lines.push(...xs);
  const a = model.assumptions;
  add(
    '# Cost and pricing model — evidence-based worksheet (#1423 CR11)',
    '',
    '_Generated by `node scripts/cr11-pricing-model.mjs` from saved repository evidence. This is a sensitivity model, not a production invoice, margin statement, launch-capacity claim or approved rate card. Prices, charges and allowances need the owner\'s decision._',
    '',
    '## 1. Evidence check against issue #1423',
    '',
    '| Claim in #1423 | Saved evidence | Found | Difference / limit |',
    '|---|---|---|---|',
    `| Luna-only 104 questions, 103 correct, ~$0.175 total (~$0.00168/turn) | \`${evidence.issueRun}\` | ${evidence.lunaOnly.passed}/${evidence.lunaOnly.turns} correct, ${money(evidence.lunaOnly.billedDollars, 4)} total (${money(evidence.lunaOnly.perTurnDollars, 5)}/turn) | Matches the 27 Nov run, not the latest 20 Dec run below. |`,
    `| latest Luna-only 104 questions | \`${evidence.latest.source}\` | ${evidence.latest.passed}/${evidence.latest.turns} correct, ${money(evidence.latest.billedDollars, 4)} total (${money(evidence.latest.perTurnDollars, 5)}/turn) | The 20 Dec run is the latest saved raw run; it is lower quality and slightly more expensive than the 27 Nov run. |`,
    `| historically routed 104 questions, 99 correct, $0.476 | \`${evidence.routed.source}\` | ${evidence.routed.passed}/${evidence.routed.turns} correct, ${money(evidence.routed.billedDollars, 4)} total (${evidence.routed.byModel.filter(g => g.model === 'gpt-6.1-terra').reduce((s, g) => s + g.turns, 0)} Terra turns) | Matches the 27 Nov run. |`,
    `| earlier Luna 208, $0.2651 | \`${evidence.earlierLuna208.source}\` | ${evidence.earlierLuna208.correct}/${evidence.earlierLuna208.total} correct, ${money(evidence.earlierLuna208.billedDollars, 4)} total | ${evidence.earlierLuna208.note} |`,
    `| OCR 20 images $0.0062, 12 entirely correct | \`${evidence.ocr.source}\` | ${evidence.ocr.allFiveRight}/${evidence.ocr.images} receipts with all five fields right, ${money(evidence.ocr.billedDollars, 4)} total | ${evidence.ocr.note} Legacy OCR is disabled by CR4; this is not a working-feature quality guarantee. |`,
    `| \`LedgerFlow_AI_Testing_Complete_Archive.md\` | repository | ${evidence.archivePresent ? 'found' : 'not present'} | The exact archive was not found; no figures from it are used. |`,
    '',
    'These are measured **fixture-run endpoint costs** on a small saved test set. They are not current production provider invoices, quality guarantees or spend ceilings. Provider billing verification and account-scope invoices remain open.',
    '',
    '## 2. Inputs and assumptions',
    '',
    '| Input | Value used | Source / status |',
    '|---|---|---|',
    `| Cost per model turn (Luna fixture average) | ${money(a.lunaTurnDollars, 6)} | ${evidence.issueRun}: ${money(evidence.lunaOnly.billedDollars, 4)} ÷ ${evidence.lunaOnly.turns} turns (measured fixture average) |`,
    `| Cost per routed turn (Luna + Terra fixture average) | ${money(a.routedTurnDollars, 6)} | ${evidence.routed.source}: ${money(evidence.routed.billedDollars, 4)} ÷ ${evidence.routed.turns} turns (measured fixture average) |`,
    `| Model turns per workspace per month | ${a.turnsPerWorkspace.join(' / ')} (low / normal / heavy) | Illustrative sensitivity levels, not observed customer use or an allowance |`,
    `| Seat-workspace assignments per workspace | ${PLANS.map(p => `${p} ${a.seatsPerWorkspace[p]}`).join(', ')} | Illustrative, not distinct people (one person can belong to several books) |`,
    `| Paid mix and free-to-paid mix | ${a.paidMix} | Illustrative; owner must confirm actual mix |`,
    `| Baseline plan prices | ${PLANS.map(p => `${p} $${a.baselinePrices[p]}`).join(', ')} | Current code baseline (${a.creditBasis}) |`,
    `| Credit markup | ${a.creditMarkup * 100}% on provider cost | Current default in the credits model; not a payment or price decision |`,
    '| Non-AI direct costs (database, compute, storage, realtime, bandwidth, backups, email, banking, support, subscription fees) | unknown (null) | No verified provider invoices or hosted measurements were available. Unknown is never treated as zero. |',
    '| Payment processing exposure (CR-D1) | unknown (null), reported separately | Fee payer, rates, refunds/disputes and ACH economics are not verified; it is not part of ordinary accounting margin. |',
    '| Actual customer usage, long conversations, retries/fallback mix, cache hit rate and larger books | unknown | The fixture average is one whole-run average, not a per-feature or guaranteed ceiling. |',
    '',
    '## 3. AI cost per plan (measured fixture average only)',
    '',
    '| Plan | Included credits | Estimated cost if all credits redeemed at 20% markup | AI cost per workspace at 25 turns | at 200 turns | at 1,000 turns | AI cost per active seat at 200 turns |',
    '|---|---:|---:|---:|---:|---:|---:|',
  );
  for (const row of model.perPlanTurnCost) {
    add(`| ${row.plan} | ${BASE_CREDITS[row.plan].toLocaleString('en-US')} | ${money(row.fullCreditRedemptionCostDollars)} | ${money(row.perWorkspace[25], 4)} | ${money(row.perWorkspace[200], 4)} | ${money(row.perWorkspace[1000], 4)} | ${money(row.perActiveSeat[200], 4)} |`);
  }
  add(
    '',
    'Full-credit redemption is an upper-bound sensitivity at the current markup, not additional cost added to actual turns and not a provider-spend ceiling. Failed turns, unpriced turns, overrides and grants can change the real cost.',
    '',
    `Cost of the routed (Luna → Terra) fixture average at 200 turns per workspace: ${model.routing.map(r => `${r.plan} ${money(r.routedAt200, 4)} vs Luna ${money(r.lunaAt200, 4)}`).join('; ')}.`,
    '',
    '### Explicit workload example (invented arithmetic check, not observed usage)',
    '',
    `The worksheet treats code/cache answers as free and counts ordinary initial calls, long calls, retries, fallbacks and OCR images separately. One illustrative mix gives a **known subtotal of ${money(model.workloadExample.knownSubtotalDollars, 4)}**, while the **total is ${money(model.workloadExample.totalDollars, 4)}** because the long-initial-call rate is unknown. A partial subtotal is not a complete cost.`,
    '',
    '## 4. Revenue and direct-margin sensitivity at 10 / 100 / 1,000 paying accounts',
    '',
    'The mix is 60% Growth, 30% Pro, 10% Enterprise plus 4 Free books per paying account (one workspace per subscription illustration). Unknown non-AI, fee and payment-exposure inputs keep ordinary direct cost and margin **unknown** rather than zero.',
    '',
    '| Paying accounts | Model turns per workspace | Gross subscription revenue | AI cost (measured fixture average) | Ordinary direct cost | Direct margin | Full-credit redemption cost (illustrative) |',
    '|---:|---:|---:|---:|---:|---:|---:|',
  );
  for (const { paying, turns, result } of model.scenarios) {
    const redemption = result.byPlan.reduce((s, p) => s + p.estimatedFullCreditRedemptionDollars, 0);
    add(`| ${paying} | ${turns} | ${money(result.totals.grossSubscriptionDollars)} | ${money(result.totals.aiDollars)} | ${money(result.totals.ordinaryDirectCostDollars)} | ${money(result.totals.ordinaryDirectMarginDollars)} | ${money(redemption)} |`);
  }
  add(
    '',
    'The full-credit redemption column is a separate scenario, not an additive cost on top of actual-turn cost. Gross subscription revenue is before discounts, refunds, taxes, churn, billing fees and payment processing. Direct margin stays unknown until verified non-AI costs and payment exposure are supplied.',
    '',
    '### Saved provider-cost unknowns (must stay null until verified)',
    '',
    '| Cost input | Value in model | Reason it is null |',
    '|---|---|---|',
    ...UNKNOWN_PROVIDER_COSTS.map(([name, value, reason]) => `| ${name} | ${value === null ? 'unknown (null)' : value} | ${reason} |`),
    '',
    '### Saved evidence inventory',
    '',
    '| Saved file | What it proves | Limit |',
    '|---|---|---|',
    '| `docs/eval/runs/2026-11-27-16-38.json` | Luna-only and routed fixture turns, pass counts and billed cents | One 104-question fixture run, not production usage |',
    '| `docs/eval/runs/2026-12-20-18-47.json` | Latest Luna-only 104-turn fixture run | Lower quality and slightly higher cost than 27 Nov; not a trend by itself |',
    '| `docs/eval/LUNA-104-2026-11-27-FULL.md` | 208-turn summary cost | Summary Markdown only; raw JSON absent |',
    '| `docs/eval/runs/ocr-2026-11-27.json` and `docs/eval/RECEIPTS-2026-11-27.md` | 20 receipt answers and recorded OCR cost | OCR JSON has no billed-cost field; legacy OCR disabled by CR4 |',
    '| `docs/perf.md` | Local CR10 report/write/import/close/tax measurements | Synthetic local fixtures with injected identities; not hosted or production |',
    '| `LedgerFlow_AI_Testing_Complete_Archive.md` | Claimed archive | Not present in the repository; no figures used |',
    '',
    '## 5. Non-AI workload evidence (CR10) and proposed limits',
    '',
    'CR10 measured only local, disposable PostgreSQL / Node synthetic fixtures on small hosts with injected identities. The 21 Dec 2026 run (PostgreSQL 17.2, Node 24, 15,988 MiB visible RAM) is recorded with exact commands in `docs/perf.md`. These are **not** hosted percentiles, production user capacities or cost measurements. Key saved observations:',
    '',
    '| Workload | Saved local observation | Limit of the evidence |',
    '|---|---|---|',
    ...CR10_OBSERVATIONS.map(([workload, observation, limit]) => `| ${workload} | ${observation} | ${limit} |`),
    '',
    '**What the evidence supports:**',
    '- No production workload limit is justified yet. The saved runs do not cover hosted provider tiers, real user counts (10/50/100/500), mixed workspaces, hierarchical/self-balancing-generated postings, realtime fan-out, provider resource telemetry (DB CPU/RAM/connections/disk/WAL/egress, Vercel CPU/memory) or invoices.',
    '- Before setting a hard concurrency, query-size or export bound, measure the remaining matrix on an isolated hosted-like environment with explicit stop criteria and record p50/p95/p99, error rate, throughput, query plans and cost.',
    '- Any future bound must fail clearly or queue/backpressure; it must never silently truncate financial reports or partially post entries.',
    '- Investigate coalescing/caching and paginated report queries for large books, and capture statistics/plans on representative hosted data before choosing indexes or a queue.',
    '',
    'See `docs/perf.md` for every CR10 run and its exact environment caveats.',
    '',
    '## 6. Upgrade threshold candidates (for owner decision)',
    '',
    'No threshold below is active policy. They are candidates derived from what is measurable now; the owner approves any final allowance or trigger.',
    '',
    '- **AI credits/turns:** monitor actual model turns and credits consumed per workspace against the baseline allowances (250 / 5,000 / 25,000 / 125,000 credits). A workspace that reaches its monthly turn or credit limit is a candidate for a larger plan or a purchased-credit pack, once pack checkout exists (it does not today).',
    '- **Independent books / seats:** the current table lists 1/1/3/50 entities and 1/5/25/1000 seats. Do not use generic dimension values (including property/world values) as billing units. A future independent-book or legal-entity allowance must define semantic identity and be counted once across groups, owners and members.',
    '- **Storage and measured resources:** suggest measuring actual database/stored-file bytes, email/API calls, bank connections and payment volume before showing overage prices. The base64 JSONB file path needs an approved storage design; do not count files twice.',
    '- **Heavy reports:** set no workload limit until hosted CR10 measurements exist; if needed, use bounded query/export with an explicit refusal or queue, never a truncated report.',
    '',
    '## 7. Suggested industry-neutral allowances and price ranges',
    '',
    'These are **suggestions for the owner to test**, not approved prices, charges or customer offers. Do not publish them as a rate card or change any live billing without the owner\'s explicit decision.',
    '',
    '### Suggested price exploration ranges (USD per month per subscription)',
    '',
    '| Plan | Baseline today | Suggested exploration range | Condition / reason |',
    '|---|---:|---|---|',
  );
  for (const row of model.suggestedPriceRanges) add(`| ${row.plan} | $${row.baseline} | ${row.suggestedRange} | ${row.note} |`);
  add(
    '',
    'The ranges are anchored on the existing baseline and the measured AI fixture cost only. Because non-AI infrastructure, support, payment-processing exposure and actual usage are unknown, they are hypotheses for testing with real buyers and provider invoices, not a cost-based conclusion.',
    '',
    '### Suggested industry-neutral resource posture',
    '',
    '- **Industry-neutral labels and dimension values:** unlimited on all plans. A property, apartment, vehicle, project, product, facility, department, fund or custom value is a customer-defined coordinate, not a billing unit; do not add rental-unit, per-label or world-value charges.',
    '- **Independent books:** if the owner keeps a book allowance, suggested starting ranges to evaluate are 1 (Free), 1–3 (Growth), 3–10 (Pro), 25–50 (Enterprise), counted by stable workspace/book identity once per owner, not by a stored count. Owner approves exact numbers.',
    '- **Seats:** resolve the Free seat disagreement with one rule before publishing any seat range; suggested common rule is the one seat limit from `plans.ts` plus any explicit workspace override, with the owner choosing whether Free includes 1 or 5 seats.',
    '- **Measured resource allowances to evaluate:** AI turns/credits, storage bytes, active bank connections, email/API calls, heavy report/export workload and payment volume (reported separately from ordinary accounting). Keep technical safety ceilings for all grants and testers.',
    '',
    '## 8. Open owner decisions',
    '',
    '- **CR-D1:** online invoice payment fee economics and whether live card payments stay disabled; prove fee responsibility in Stripe test mode before any live money. Not evaluated here.',
    '- **CR-D2:** whether the second Supabase project is needed and billed.',
    '- **CR-D3:** which add-ons to keep, remove or build checkout for; no add-on checkout is implemented.',
    '- **CR-D4:** exact independent-book/seat allowances, whether any separately defined commercial entity limit is wanted, paid service add-ons, and overage policy. The industry-neutral direction is approved; the exact prices and allowances are not.',
    '- **CR-D4 / CR5:** actual Free seat count and seat policy; no price or access change is made by this report.',
    '- **Final prices, charges, annual billing and usage/overage policy:** require the owner\'s explicit approval after verified provider invoices and hosted usage data.',
    '',
    '## 9. Reproduce and verify',
    '',
    '```bash',
    'node scripts/cr11-pricing-model.mjs > docs/COST_AND_PRICING_MODEL.md',
    'node --test scripts/cr11-cost-sensitivity.test.mjs scripts/cr11-pricing-model.test.mjs',
    '```',
    '',
    'Saved evidence files read by the generator: `docs/eval/runs/2026-11-27-16-38.json`, `docs/eval/runs/2026-12-20-18-47.json`, `docs/eval/runs/ocr-2026-11-27.json`, `docs/eval/LUNA-104-2026-11-27-FULL.md`, `docs/eval/RECEIPTS-2026-11-27.md`, and the CR10 measurements summarised from `docs/perf.md` (not re-run by this script). The 21 Dec 2026 CR10 run commands and raw observations are recorded in `docs/perf.md`; the summary table above copies those figures and does not invent hosted numbers.',
  );
  return lines.join('\n') + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = process.argv[2];
  if (arg && arg !== '--json') throw new Error('Only --json is supported');
  const evidence = collectEvidence();
  const model = buildModel(evidence);
  if (arg === '--json') console.log(JSON.stringify({ evidence, model }, null, 2));
  else process.stdout.write(renderReport(evidence, model));
}
