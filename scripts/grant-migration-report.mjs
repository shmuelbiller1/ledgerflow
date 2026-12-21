#!/usr/bin/env node
/**
 * #1335 C6/D4: offline, read-only discrepancy and dry-run report for the platform grant migration.
 *
 * It reads an already-exported JSON snapshot ({ workspaces, platformGrants, auditLogs }) and never
 * connects to a database, mutates data or infers a backfill. Ambiguous legacy records are flagged
 * for the owner. Run: node scripts/grant-migration-report.mjs snapshot.json [--json]
 */
import { readFileSync } from 'node:fs';

const ALIASES = { sandbox: 'free', starter: 'free', professional: 'pro' };
const PLAN_IDS = new Set(['free', 'growth', 'pro', 'enterprise']);

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function activeGrant(grant, now) {
  if (!grant || grant.status !== 'active') return false;
  if (!grant.expiresAt) return true;
  const end = Date.parse(grant.expiresAt);
  return Number.isFinite(end) && end > now.getTime();
}

/** Same ownership rule as enforcement: creator plus every co-owner in `roles`. */
function ownerUids(data) {
  const owners = new Set();
  if (typeof data.uid === 'string' && data.uid) owners.add(data.uid);
  const roles = data.roles && typeof data.roles === 'object' ? data.roles : {};
  for (const [uid, role] of Object.entries(roles)) if (role === 'owner' && uid) owners.add(uid);
  return [...owners];
}

function grantCovers(grant, workspace, now, owners) {
  if (!activeGrant(grant, now)) return false;
  if (!owners.includes(grant.uid)) return false;
  if (grant.scope === 'all_owned_workspaces') return true;
  return Array.isArray(grant.workspaceIds) && grant.workspaceIds.includes(workspace.id);
}

const PLAN_RANK = { free: 0, growth: 1, pro: 2, enterprise: 3 };

function normalizedPlan(raw) {
  const value = String(raw ?? '').toLowerCase();
  if (!value) return 'free';
  if (ALIASES[value]) return ALIASES[value];
  return PLAN_IDS.has(value) ? value : value;
}

/** What the stored legacy fields say today (before any migration). */
function currentOutcome(data) {
  const plan = normalizedPlan(data.plan);
  const bypass = data.bypassBilling === true;
  const source = bypass && data.bypassBillingGrantId ? 'grant_mirror'
    : bypass ? 'legacy_bypass'
      : data.stripeSubscriptionId ? 'paid_subscription'
        : plan === 'free' ? 'default_free' : 'stored_plan';
  return { effectivePlan: plan, billingBypassed: bypass, planSource: source };
}

/** What the canonical effective-entitlement resolver (src/lib/entitlements.ts) returns for the same records. */
function proposedOutcome(data, covering, now) {
  const storedPlan = normalizedPlan(data.plan);
  const grant = covering[0] || null;
  if (grant) {
    let best = null;
    for (const g of covering) {
      if (g.kind !== 'complimentary') continue;
      const mapped = g.level === 'full' ? 'enterprise' : g.level === 'pro' ? 'pro' : g.level === 'growth' ? 'growth' : null;
      if (mapped && (!best || PLAN_RANK[mapped] > PLAN_RANK[best])) best = mapped;
    }
    return { effectivePlan: best ?? storedPlan, billingBypassed: true, planSource: 'platform_grant', grantId: grant.id };
  }
  const legacyBypass = data.legacyBypassBilling === true || (data.bypassBilling === true && !data.bypassBillingGrantId);
  if (legacyBypass) return { effectivePlan: storedPlan, billingBypassed: true, planSource: 'legacy_bypass', grantId: null };
  if (data.planBeforeGrant) {
    const stripePlan = data.stripeSubscriptionId && data.subscriptionPlan ? normalizedPlan(data.subscriptionPlan) : null;
    return { effectivePlan: stripePlan || normalizedPlan(data.planBeforeGrant), billingBypassed: false, planSource: 'grant_baseline', grantId: null };
  }
  if (storedPlan !== 'free') {
    return { effectivePlan: storedPlan, billingBypassed: false, planSource: data.stripeSubscriptionId ? 'paid_subscription' : 'plan_override', grantId: null };
  }
  return { effectivePlan: 'free', billingBypassed: false, planSource: 'default_free', grantId: null };
}

/** Pure analysis of one exported snapshot. No datastore access, no implicit repair. */
export function analyzeGrantMigration(input, now = new Date()) {
  const workspaces = asArray(input?.workspaces).map((row) => ({
    id: String(row.id ?? row.workspace?.id ?? ''),
    data: row.data ?? row,
  })).filter((row) => row.id);
  const grants = asArray(input?.platformGrants).map((row) => ({ id: String(row.id ?? ''), ...(row.data ?? row) }));
  const audits = asArray(input?.auditLogs).map((row) => ({ id: String(row.id ?? ''), ...(row.data ?? row) }));
  const grantsByUid = new Map();
  for (const grant of grants) {
    const list = grantsByUid.get(grant.uid) || [];
    list.push(grant);
    grantsByUid.set(grant.uid, list);
  }
  const items = [];
  const add = (workspaceId, category, evidence, proposedAction, requiresOwnerDecision) => {
    items.push({ workspaceId, category, evidence, proposedAction, requiresOwnerDecision });
  };

  const comparison = [];
  for (const { id, data } of workspaces) {
    const owners = ownerUids(data);
    const ownerGrants = owners.flatMap((uid) => grantsByUid.get(uid) || []);
    const covering = ownerGrants.filter((g) => grantCovers(g, { id, data }, now, owners));
    const current = currentOutcome(data);
    const proposed = proposedOutcome(data, covering, now);
    const differences = [];
    if (current.effectivePlan !== proposed.effectivePlan) differences.push(`plan: ${current.effectivePlan} -> ${proposed.effectivePlan}`);
    if (current.billingBypassed !== proposed.billingBypassed) differences.push(`bypass: ${current.billingBypassed} -> ${proposed.billingBypassed}`);
    if (current.planSource !== proposed.planSource) differences.push(`source: ${current.planSource} -> ${proposed.planSource}`);
    comparison.push({ workspaceId: id, current, proposed, same: differences.length === 0, differences });
    const rawPlan = String(data.plan ?? '').toLowerCase();
    if (rawPlan && ALIASES[rawPlan]) {
      add(id, 'plan_alias', `stored plan "${rawPlan}" maps to "${ALIASES[rawPlan]}"`,
        `normalize to ${ALIASES[rawPlan]} during the owner-approved backfill; keep effective access unchanged`, false);
    } else if (rawPlan && !PLAN_IDS.has(rawPlan)) {
      add(id, 'unknown_plan_value', `stored plan "${rawPlan}" is not a known plan or alias`,
        'classify with the owner before mapping; do not guess a paid tier', true);
    }

    const legacyFlag = data.bypassBilling === true && !data.bypassBillingGrantId;
    if (legacyFlag || data.legacyBypassBilling === true) {
      add(id, data.legacyBypassBilling === true ? 'preserved_legacy_bypass' : 'legacy_bypass_no_grant',
        `bypassBilling=${String(data.bypassBilling)} legacyBypassBilling=${String(data.legacyBypassBilling)} without a grant record`,
        'keep current access; owner must decide grant kind, scope and expiry before creating a durable grant', true);
    }

    if (data.bypassBillingGrantId) {
      const mirrored = grants.find((g) => g.id === data.bypassBillingGrantId);
      if (!mirrored) {
        add(id, 'grant_mirror_missing', `mirror points at missing grant ${data.bypassBillingGrantId}`,
          'keep access until reviewed; verify whether the grant was deleted or the mirror is stale', true);
      } else if (!activeGrant(mirrored, now)) {
        add(id, 'grant_mirror_ended', `mirror points at ${mirrored.status} grant ${mirrored.id}`,
          'recompute mirror from active grants in an owner-approved run; no automatic grant', false);
      }
      if (data.bypassBillingUntil && Number.isFinite(Date.parse(data.bypassBillingUntil)) && Date.parse(data.bypassBillingUntil) <= now.getTime()) {
        add(id, 'mirror_expired', `bypassBillingUntil ${data.bypassBillingUntil} is in the past`,
          'clear the expired mirror after confirming no active covering grant remains', false);
      }
    }
    for (const grant of covering) {
      if (data.bypassBilling !== true) {
        add(id, 'active_grant_mirror_off', `active covering grant ${grant.id} but bypassBilling is not true`,
          'recompute mirror in the approved migration run; enforcement already treats it as covered', false);
      }
      if (String(data.bypassBillingGrantId || '') && data.bypassBillingGrantId !== grant.id) {
        add(id, 'mirror_grant_mismatch', `mirror names ${data.bypassBillingGrantId} while covering grant ${grant.id} is active`,
          'recompute the deciding grant in the approved migration run; keep access', false);
      }
    }

    if (data.planBeforeGrant && covering.length === 0) {
      add(id, 'stale_grant_baseline', `plan=${rawPlan} with baseline ${data.planBeforeGrant} and no active covering grant`,
        'enforcement already resolves the baseline; release the stale plan mirror in the approved run', false);
    }

    if (rawPlan && rawPlan !== 'free' && !data.stripeSubscriptionId && covering.length === 0 && !data.planBeforeGrant) {
      add(id, 'plan_without_subscription_or_grant', `plan=${rawPlan} with no Stripe subscription and no active grant`,
        'review the audit trail to tell an audited override from a legacy give-access preset; owner decides keep or restore', true);
    }

    for (const grant of covering) {
      if (grant.kind === 'tester' && data.stripeSubscriptionId) {
        add(id, 'tester_with_paid_subscription', `active tester grant ${grant.id} on a workspace with Stripe subscription ${data.stripeSubscriptionId}`,
          'keep Stripe billing facts; owner decides the customer-facing label for a paying tester account', true);
      }
    }
  }

  for (const grant of grants) {
    if (!grant.id) add('platformGrants', 'malformed_grant', 'grant row has no id', 'quarantine for owner review', true);
    if (!['complimentary', 'tester'].includes(grant.kind)) {
      add(String(grant.uid || 'platformGrants'), 'unknown_grant_kind', `grant ${grant.id} kind "${grant.kind}"`,
        'quarantine for owner review; do not guess access', true);
    }
    if (grant.scope === 'selected_workspaces' && !(Array.isArray(grant.workspaceIds) && grant.workspaceIds.length)) {
      add(String(grant.uid || 'platformGrants'), 'selected_grant_without_workspaces', `grant ${grant.id} has selected scope but no workspace ids`,
        'review whether this grant currently covers anything; owner decides revoke or repair', true);
    }
  }

  const testerGrantUids = new Set(grants.filter((g) => g.kind === 'tester').map((g) => g.uid));
  for (const audit of audits) {
    const action = String(audit.action || '');
    const details = audit.details || {};
    const description = String(details.description || '');
    const mentionsTester = action === 'ADMIN_ACCESS_GIVEN' && /tester/i.test(description);
    if (mentionsTester && audit.entityId && !testerGrantUids.has(audit.entityId)) {
      add(String(audit.entityId), 'tester_audit_only', `legacy audit ${audit.id || ''} records tester access with no durable tester grant`,
        'owner decides whether to create a durable tester grant with a reason and expiry; do not infer from audit text alone', true);
    }
  }

  const byCategory = {};
  for (const item of items) byCategory[item.category] = (byCategory[item.category] || 0) + 1;
  const ownerReview = items.filter((item) => item.requiresOwnerDecision);
  const decisionWorkspaces = new Set(ownerReview.map((item) => item.workspaceId));
  const comparisonWithReview = comparison.map((row) => ({
    ...row,
    requiresOwnerDecision: decisionWorkspaces.has(row.workspaceId),
  }));
  return {
    readOnly: true,
    writesPerformed: 0,
    summary: {
      workspaces: workspaces.length,
      grants: grants.length,
      auditRows: audits.length,
      findings: items.length,
      ownerReview: ownerReview.length,
      comparisonSame: comparisonWithReview.filter((row) => row.same).length,
      comparisonDiffers: comparisonWithReview.filter((row) => !row.same).length,
      comparisonNeedsOwnerReview: comparisonWithReview.filter((row) => row.requiresOwnerDecision).length,
      byCategory,
    },
    comparison: comparisonWithReview,
    items,
    ownerDecisions: [...new Set(ownerReview.map((item) => `${item.category}: ${item.proposedAction}`))],
  };
}

function formatText(report) {
  const lines = [
    'Grant migration dry-run report (read-only, no writes)',
    `Workspaces: ${report.summary.workspaces}; grants: ${report.summary.grants}; audit rows: ${report.summary.auditRows}`,
    `Findings: ${report.summary.findings}; requiring owner decision: ${report.summary.ownerReview}`,
    '',
  ];
  if (report.comparison.length) {
    lines.push('Current stored policy vs proposed canonical effective entitlement (read-only):');
    for (const row of report.comparison) {
      lines.push(`- workspace=${row.workspaceId} same=${row.same}${row.requiresOwnerDecision ? ' (OWNER)' : ''}`);
      lines.push(`  current: plan=${row.current.effectivePlan} bypass=${row.current.billingBypassed} source=${row.current.planSource}`);
      lines.push(`  proposed: plan=${row.proposed.effectivePlan} bypass=${row.proposed.billingBypassed} source=${row.proposed.planSource}${row.proposed.grantId ? ` grant=${row.proposed.grantId}` : ''}`);
      if (row.differences.length) lines.push(`  differences: ${row.differences.join('; ')}`);
    }
    lines.push('');
  }
  if (report.items.length === 0) lines.push('No discrepancies found in this snapshot.');
  for (const item of report.items) {
    lines.push(`- [${item.category}] workspace=${item.workspaceId}${item.requiresOwnerDecision ? ' (OWNER)' : ''}`);
    lines.push(`  evidence: ${item.evidence}`);
    lines.push(`  proposed: ${item.proposedAction}`);
  }
  if (report.ownerDecisions.length) {
    lines.push('', 'Owner decisions required:');
    for (const decision of report.ownerDecisions) lines.push(`- ${decision}`);
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('Usage: node scripts/grant-migration-report.mjs <snapshot.json> [--json]');
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`Could not read snapshot: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const report = analyzeGrantMigration(parsed);
  console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : formatText(report));
}
