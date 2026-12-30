/**
 * What a connected app reads first (OR-6, OR-10; docs/PLAN.md §23 step 2): what is left of its limits for today and, when
 * it may read the books, their shape: companies, labels, currencies and which report can be cut by a label. And how it
 * finds its work again when the answer was lost (OR-5).
 */
import type { Firestore } from '../db/firestore';
import { AGENT_GRANTS_COLLECTION, AgentGrantRefused, type AgentGrantContext, type AgentGrantRecord } from '../auth/agentGrant';
import { PARTNER_COLLECTIONS, PARTNER_REPORTS_PER_DAY, PARTNER_SAVED_LISTS, type PartnerBooksShape, type PartnerCapabilities, type PartnerLeft, type PartnerStatusView } from '../../lib/agentPartnerContract';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { labelRole } from '../../lib/labelRoles';
import { MAX_PAGE_PARTS, OWN_PAGE_PERIODS, OWN_PAGE_REPORTS } from '../../lib/ownPages';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { plainDimensionName, reportFilterLabels } from '../../lib/dimensionUtils';
import type { DimensionDefinition, DimensionNode } from '../../types';
import { partnerBookReports, partnerReadBooks, savedRows } from './agentBooks';
import { configuredAssistantWorldScope } from './agentOperations';
import { partnerModel } from './agentPartnerModel';
import { partnerCapabilities, sha256 } from './agentPartner';
import { parseIdempotencyKey } from './agentPartnerEvidence';
import { partnerGetStatus } from './agentWorkRequests';
import { partnerRecordingLimit, recordedTodayCents, recordingDay, type PartnerRecordingMode } from './partnerRecording';
import { unfinishedRuns } from './agentRunsOfApps';
import { cutLongNumbers } from './partnerRecordView';
import { recordsIn } from './sandboxTools';
import { readSetupState } from '../../areas/setup/server/setupPlanSave';

/** Values of one label in the answer; the rest are listed with ledgerflow_list_records. */
const VALUES_SHOWN = 50;

function leftToday(grant: AgentGrantRecord, workspace: Record<string, unknown>, now: number): PartnerLeft {
  const day = recordingDay(now);
  const used = grant.usage?.day === day ? grant.usage : { requests: 0, evidence: 0, proposals: 0 };
  const reports = grant.supportReports?.day === day ? grant.supportReports.count : 0;
  const recording = (mode: PartnerRecordingMode) => {
    const limit = partnerRecordingLimit(grant, mode, workspace);
    if (!limit || !grant.operations.includes('drafts.record')) return null;
    const perDay = limit.askAbovePerDayCents;
    return { upTo: limit.askAboveCents, leftToday: perDay === undefined ? null : Math.max(0, perDay - recordedTodayCents(grant, now)), currency: limit.currency };
  };
  return {
    day, startsAgainAt: new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString(),
    requests: Math.max(0, grant.budget.requestsPerDay - used.requests),
    evidence: Math.max(0, grant.budget.evidencePerDay - used.evidence),
    proposals: Math.max(0, grant.budget.proposalsPerDay - used.proposals),
    ...(grant.operations.includes('support.report') ? { supportReports: Math.max(0, PARTNER_REPORTS_PER_DAY - reports) } : {}),
    recordAlone: recording('record_alone'), recordThroughApp: recording('through_app'),
  };
}

const ACCOUNTS_GIVEN = 100;

/** The accounts in use, so the first bill needs no search for them. A longer chart is read with ledgerflow_list_records. */
function accountsInUse(rows: Array<{ id: string; name?: unknown; type?: unknown; code?: unknown; isArchived?: unknown }>): Pick<PartnerBooksShape, 'accounts'> {
  const live = rows.filter(row => !row.isArchived);
  if (!live.length || live.length > ACCOUNTS_GIVEN) return {};
  return { accounts: live.map(row => ({ id: row.id, name: cutLongNumbers(String(row.name ?? '')), type: String(row.type ?? ''), ...(row.code ? { code: String(row.code) } : {}) }))
    .sort((a, b) => byCodeUnit(a.code ?? '', b.code ?? '') || byCodeUnit(a.id, b.id)) };
}

/** Which kinds of record these books use at all. */
async function countsOf(db: Firestore, workspaceId: string, reader: { uid: string; role: string }): Promise<Record<string, number>> {
  const counted = await Promise.all(PARTNER_COLLECTIONS.map(async name => [name, (await recordsIn(db, workspaceId, name, reader).count().get()).data().count] as const));
  return Object.fromEntries(counted.filter(([, n]) => n > 0));
}

/** OR-12: a page of reports an app may offer. The address is the whole offer: opening it shows the page, and the person keeps it or not. */
function ownPageOffer(workspaceId: string): PartnerBooksShape['ownPage'] {
  const path = `/?report=my-pages&books=${encodeURIComponent(workspaceId)}&page=NAME&part=REPORT~PERIOD~COMPARE~LABELS#reports`;
  let link = path;
  try { link = `${getTrustedAppUrl()}${path}`; } catch { /* no address is set: the person adds their own */ }
  return {
    how: `Give the person this link with your choice filled in, one part for each report (at most ${MAX_PAGE_PARTS}). Encode NAME and LABELS for a web address. COMPARE is none, previous or lastYear. PERIOD is one of periods, or 2026-01-01_2026-03-31. Leave out ~LABELS for all labels. The person sees the page with their own rights and keeps it or not.`,
    link, reports: Object.keys(OWN_PAGE_REPORTS), comparable: Object.keys(OWN_PAGE_REPORTS).filter(id => OWN_PAGE_REPORTS[id].compare), periods: [...OWN_PAGE_PERIODS],
  };
}

async function booksShape(db: Firestore, context: AgentGrantContext, now: number): Promise<PartnerBooksShape> {
  // The shared read decides first if these books may be read at all now (role, plan, two-step, world boundary).
  await partnerReadBooks(db, context, 'list', { collection: 'chartAccounts', limit: 1 }, now);
  const { workspace, workspaceId } = context;
  const onlyCompany = configuredAssistantWorldScope(workspace);
  const mine = (collection: string) => db.collection(collection).where('workspaceId', '==', workspaceId).get();
  const [nodeRows, accountRows] = await Promise.all([mine('dimensionNodes'), onlyCompany ? null : mine('chartAccounts')]);
  // `data().id` is the value's own code; the row is stored under a longer id.
  const everyNode = nodeRows.docs.map(doc => doc.data() as unknown as DimensionNode);
  const listed = new Set(everyNode.map(node => node.dimensionId));
  const nodes = everyNode
    .filter(node => node.id && node.dimensionId && node.status !== 'archived')
    .sort((a, b) => byCodeUnit(a.id, b.id));
  const axes = reportFilterLabels(Array.isArray(workspace.dimensions) ? workspace.dimensions as DimensionDefinition[] : []) as ReadonlyArray<DimensionDefinition>;
  const isCompany = (axis: DimensionDefinition) => axis.isWorld === true || axis.id === 'world';
  const labels = axes.map(axis => {
    const all = nodes.filter(node => node.dimensionId === axis.id);
    // Limited to one company by the owner: only that company is named, and the values of other labels are left out.
    const allowed = !onlyCompany ? all : isCompany(axis) ? all.filter(node => node.id === onlyCompany) : [];
    return {
      id: axis.id, name: cutLongNumbers(plainDimensionName(axis)), isCompany: isCompany(axis),
      values: allowed.slice(0, VALUES_SHOWN).map(node => ({
        id: node.id, name: cutLongNumbers(node.description || node.id), ...(node.parentId ? { under: node.parentId } : {}), ...(node.defaultCurrency ? { currency: node.defaultCurrency } : {}),
      })),
      ...(allowed.length > VALUES_SHOWN ? { valuesNotShown: allowed.length - VALUES_SHOWN } : {}),
      ...(axis.requiredOn?.refuse && axis.requiredOn.accountIds.length ? { requiredOnAccounts: axis.requiredOn.accountIds, requiredSince: axis.requiredOn.since } : {}),
      // a closed value still makes it a label with a list: a report takes no other text then
      ...(!onlyCompany && !listed.has(axis.id) ? { anyText: true as const } : {}),
      ...(labelRole(axis) === 'informational' && !axis.enforceOnPost ? {} : {
        requiredOnEveryLine: { onlyIfUsed: axis.onlyWhereUsed === true, eachValueMustBalance: labelRole(axis) === 'self-balancing', refused: axis.enforceOnPost === true },
      }),
    };
  });
  const home = typeof workspace.currency === 'string' ? workspace.currency.trim().toUpperCase() : null;
  const others = [...labels.flatMap(label => label.values.map(value => value.currency)), ...(accountRows?.docs ?? []).map(doc => doc.data().currency)]
    .filter((code): code is string => typeof code === 'string' && /^[A-Za-z]{3}$/.test(code)).map(code => code.toUpperCase());
  return {
    currency: home, currencies: [...new Set([...(home ? [home] : []), ...others])],
    timeZone: typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC',
    fiscalYearStartMonth: typeof workspace.fiscalYearStartMonth === 'number' ? workspace.fiscalYearStartMonth : 1,
    ...(onlyCompany ? { onlyCompany } : {}),
    labels,
    reportsByLabel: partnerBookReports().filter(report => report.parameters.includes('labels')).map(report => report.name),
    labelFilter: 'labels: "labelId=valueId|valueId;otherLabel!=valueId". ";" means and, "|" means or, "!=" leaves a value out. A * after a value takes in the values under it.',
    postedEntriesIn: 'transactions',
    ...(accountRows ? { recordCounts: { ...await countsOf(db, workspaceId, { uid: context.personId, role: context.role }), ...Object.fromEntries(PARTNER_SAVED_LISTS.map(list => [list, savedRows(workspace, list).length] as const).filter(([, n]) => n > 0)) }, ...accountsInUse(accountRows.docs.map(doc => ({ ...doc.data(), id: doc.id }))) } : {}),
    ownPage: ownPageOffer(workspaceId),
  };
}

export async function partnerOverview(db: Firestore, context: AgentGrantContext, now = Date.now()): Promise<PartnerCapabilities> {
  // read again: this request itself was just counted
  const live = (await db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id).get()).data() as AgentGrantRecord | undefined;
  const books = context.operations.includes('books.read') ? await booksShape(db, context, now) : undefined;
  const setup = context.operations.includes('setup.prepare') && !configuredAssistantWorldScope(context.workspace)
    ? await readSetupState(db, context.workspaceId, { grantId: context.grant.id, clientName: context.client.name }) : undefined;
  return {
    // first: some assistants read only the beginning of a long answer
    model: partnerModel(context, books),
    ...partnerCapabilities(context),
    left: leftToday(live ?? context.grant, context.workspace, now),
    unfinished: unfinishedRuns(live ?? context.grant),
    ...(books ? { books } : {}),
    ...(setup ? { setup } : {}),
  };
}

/** OR-5: the ids of handed-in work are made from the app's own key, so a lost answer is found with that key alone. */
export async function partnerStatusByKey(db: Firestore, context: AgentGrantContext, rawKey: unknown, now = Date.now()): Promise<PartnerStatusView> {
  const tail = sha256(`${context.workspaceId}\u001f${context.grant.id}\u001f${parseIdempotencyKey(rawKey)}`).slice(0, 40);
  for (const id of [`dr_${tail}`, `wr_${tail}`, `ev_${tail}`]) {
    try { return await partnerGetStatus(db, context, id, now); }
    catch (error) { if (!(error instanceof AgentGrantRefused) || error.code !== 'NOT_FOUND') throw error; }
  }
  throw new AgentGrantRefused('Nothing arrived with this key. Send the work again with the same key.', 404, 'NOT_FOUND');
}
