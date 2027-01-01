import { remarkLines, type DocumentRemarks } from '../../areas/sales/domain/documentRemarks';
import { integer, optionalText, optionalBool, z } from '../../lib/validation';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { commandWorlds } from '../../lib/periodLock';
import { STAGE_KINDS } from '../../lib/stages';
import { commandStageReader, recordCommandReads } from '../db/pg/commandStage';
import { getDb } from '../db/firestore';
import type { Firestore, Transaction } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import type { StepPreview } from '../db/pg/sandboxReviewStore';
import type { EffectIntent } from '../services/sandboxEffects';
import { captureEffects, refuseSandboxEffect } from '../services/sandboxEffects';
import type { Request } from 'express';
import { assertCommandCommitAccess, CommandRefusal, enforcePlanCapacity, handlePreparedCommand, resolveCommandDate, type CommandAfterCommit } from '../utils/commandExecutor';
import { importMapRestoreInput } from './importMaps';
import { requestPayloadHash } from '../utils/idempotency';
import { pendingEntries, withMonthlyQuota } from '../quotaMeter';
import { formatMoney } from '../../lib/moneyFormat';
import { reportFilterLabels } from '../../lib/dimensionUtils';
import type { AnyCommandDefinition, CommandAuditSummary } from './types';

/**
 * The admission boundary for sandbox steps. It is not the public command registry: a command is a
 * step only when its area is one the assistant drafts in (the books and the month-end work, not the workspace's
 * membership, keys, payroll, bank connections or support), it is workspace-scoped and not a legacy two-phase
 * operation. A high-risk command is a step that the acceptance gate takes alone, after confirmation; a
 * plan-metered one is metered again at accept. Everything else answers SANDBOX_COMMAND_UNAVAILABLE at the door.
 *
 * What a step may write is not a hand-kept list per command any more. The draft runs under the
 * `lf_sandbox` role, which can write only the overlay (every document table has one), so the draft
 * stage accepts any overlay table; the records it actually wrote are recorded on the step. At accept,
 * the live stage is allowed exactly those tables (plus the audit log), and `expectedLive` refuses a
 * replay whose write set differs from the reviewed draft at all. A command that needs a live job or
 * a provider call cannot draft: the effect guards refuse, so the step is refused and nothing is kept.
 * Drafted stock moves get a provisional `dbSeq` from the overlay trigger (no public sequence is
 * advanced); the accepted replay's posting hash must still equal the preview's.
 */
import { brandingForFlo } from '../services/brandingService';
import { floBranding, floMoneyDisplay, floOpening, floRates, parseAgentStepInput, safeSandboxInverse, stepRisk } from '../services/agentOperations';
export { floBranding, floMoneyDisplay, floOpening, floRates, safeSandboxInverse, stepCommand, stepCommandNames, stepRisk } from '../services/agentOperations';
const hourlyOnly = (rates: unknown) => {
  if (!rates || typeof rates !== 'object') return rates;
  const { weekMinutes: _hours, activities: _work, ...hourly } = rates as Record<string, unknown>;
  return hourly;
};
const storedMoneyDisplay = floMoneyDisplay.partial();
const templateLine = z.object({ accountId: z.string(), debitCents: integer.nonnegative().safe(), creditCents: integer.nonnegative().safe(), dimensions: z.record(z.string(), z.string()).optional() }).strict();
const storedTemplate = z.object({ id: z.string(), workspaceId: z.string(), kind: z.literal('journalTemplate'), name: z.string(), description: optionalText, adjusting: optionalBool, lines: z.array(templateLine).max(100), createdBy: optionalText, createdAt: optionalText, updatedAt: optionalText }).strict();

interface StepActor { user: RequestUser; workspaceId: string; workspace: Record<string, unknown> }

/**
 * What a waiting step will do, in plain words. An audit sentence was written after the fact ("recorded"), and a bare
 * command name or internal id tells a person nothing to check. The words below use only what the step would do.
 */
export function plainDraftTitle(command: string, input: unknown, saved: Record<string, unknown> | undefined, summary: CommandAuditSummary | null,
  own: string | undefined, sentence: string | undefined): string {
  const fields = object(input);
  const money = (cents: unknown, currency: unknown) => (typeof cents === 'number' && Number.isFinite(cents) && typeof currency === 'string' && currency ? formatMoney(cents, currency) : undefined);
  const audit = summary?.description?.trim();
  if (audit && !/\brecorded\b/i.test(audit) && audit !== command) return audit;
  if (own) return own;
  if (command === 'payment.receive') {
    const payment = object(saved?.payment);
    const amount = money(payment?.amountCents ?? fields?.amountCents, payment?.currency);
    const incoming = payment?.direction ? payment.direction === 'received' : !fields?.vendorId;
    const name = [payment?.entityName, fields?.entityName].find((value): value is string => typeof value === 'string' && value.trim() !== '')?.trim();
    if (amount) return `${incoming ? 'Receive' : 'Pay'} ${amount}${name ? ` ${incoming ? 'from' : 'to'} ${name}` : ''}`;
    return incoming ? 'Receive a payment' : 'Pay a vendor';
  }
  if (command === 'payment.creditapply') {
    const kind = fields?.kind === 'vendor' ? 'vendor credit' : 'credit note';
    const totals = Array.isArray(saved?.currencyTotals) ? saved.currencyTotals.map(object).filter(Boolean) as Array<Record<string, unknown>> : [];
    const currency = typeof saved?.currency === 'string' ? saved.currency : totals.length === 1 && typeof totals[0]?.currency === 'string' ? totals[0].currency : undefined;
    const amount = money(fields?.amountCents, currency);
    return amount ? `Apply ${amount} of a ${kind}` : `Apply a ${kind}`;
  }
  if (command === 'payment.creditrefund') {
    const amount = money(fields?.amountCents, saved?.currency);
    return amount ? `Refund ${amount} of a credit` : 'Refund a credit';
  }
  if (command === 'payment.creditsautoapply') return fields?.kind === 'vendor' ? 'Apply every open vendor credit' : 'Apply every open credit note';
  if (command === 'payment.deposit') {
    const count = Array.isArray(fields?.paymentIds) ? fields.paymentIds.length : 0;
    return count ? `Deposit ${count} ${count === 1 ? 'payment' : 'payments'}` : 'Make a bank deposit';
  }
  if (command === 'payment.apply') return 'Apply a payment to open documents';
  if (command === 'payment.void') return fields?.returnedByBank ? 'The bank returned the payment' : 'Void the payment';
  const first = sentence?.split(/[.;]/)[0]?.trim();
  return first && first !== command ? first : 'Prepare this change';
}

/** Label axes capabilities lists for this workspace: its own (not Category), else the default report labels. */
export function labelAxisIdForWorkspace(workspace: Record<string, unknown> | undefined, dimensionId: unknown): string | undefined {
  const own = Array.isArray(workspace?.dimensions) ? workspace.dimensions as Array<{ id: string; name?: string }> : [];
  const wanted = typeof dimensionId === 'string' ? dimensionId.normalize('NFC').toLowerCase().trim() : '';
  if (!wanted) return undefined;
  const axis = reportFilterLabels(own).find(item => String(item?.id || '').normalize('NFC').toLowerCase().trim() === wanted);
  return axis ? String(axis.id) : undefined;
}

/** The same accepted handler, input parser, commit access, date rule and audit path as direct CMD-1. */
async function executeStep(actor: StepActor, db: Firestore, tx: Transaction, command: AnyCommandDefinition,
  proposed: unknown, afterCommit: (callback: CommandAfterCommit) => void) {
  const { user, workspaceId, workspace } = actor;
  recordCommandReads(db, 'workspaces', [workspaceId]);
  const role = assertCommandCommitAccess(command, workspace, user, workspaceId);
  const parsed = parseAgentStepInput(command, proposed, workspaceId);
  const fields = object(parsed);
  if (command.name === 'stages.move' && (fields?.stage === '' || fields?.stage === null)) {
    throw new CommandRefusal('Clearing a stage is not available as a sandbox step', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
  }
  // JSONB canonicalizes object keys. Normalize before drafting as well, so the reviewed summary
  // the person reviews is identical after persistence and replay, regardless of input key order.
  const mapKey = command.name === 'stages.define' ? 'sets' : command.name === 'workspace.modules' ? 'modules' : undefined;
  const map = mapKey ? object(fields?.[mapKey]) : undefined;
  const input = map && mapKey ? { ...fields, [mapKey]: Object.fromEntries(Object.entries(map).sort(([a], [b]) => byCodeUnit(a, b))) } : parsed;
  if (command.name === 'workspace.dimensionnode') {
    const node = object(fields?.node);
    if (fields?.createOnly !== true || !node || fields.fields !== undefined || node.consignment != null ||
      node.createdAt !== undefined || node.updatedAt !== undefined || (node.status !== undefined && node.status !== 'active')) {
      throw new CommandRefusal('Flo can only create a new active label value without consignment or timestamps', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    }
    const currentWorkspace = (await tx.get(db.collection('workspaces').doc(workspaceId))).data();
    const axis = labelAxisIdForWorkspace(currentWorkspace, node.dimensionId);
    if (!axis) {
      throw new CommandRefusal('Choose a label axis in this workspace', 409, 'SANDBOX_LINK_NOT_FOUND');
    }
    if (typeof node.parentId === 'string') {
      const parent = (await tx.get(db.collection('dimensionNodes').doc(`${workspaceId}_${axis}_${node.parentId}`))).data();
      if (!parent || parent.workspaceId !== workspaceId || parent.dimensionId !== axis || parent.id !== node.parentId || parent.status === 'archived') {
        throw new CommandRefusal('Choose an active parent label in this workspace and axis', 409, 'SANDBOX_LINK_NOT_FOUND');
      }
    }
    if (fields && node.dimensionId !== axis) fields.node = { ...node, dimensionId: axis };
  }
  if (command.name === 'workspace.dimensionaxes') {
    const current = (await tx.get(db.collection('workspaces').doc(workspaceId))).data();
    // Missing dimensions can activate UI defaults; treating them as empty would hide those labels.
    const before = current?.dimensions;
    const after = fields?.dimensions;
    if (!Array.isArray(before) || !Array.isArray(after) || after.length <= before.length || after.length > before.length + 10 ||
      requestPayloadHash(after.slice(0, before.length)) !== requestPayloadHash(before)) {
      throw new CommandRefusal('Flo can only append up to ten new informational labels without changing existing labels', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    }
    // Reports normalize axis IDs and reserve these IDs for legacy accounting fields.
    const normalized = (id: unknown) => typeof id === 'string' ? id.normalize('NFC').toLowerCase().trim() : '';
    const existing = new Set(before.map(axis => normalized(object(axis)?.id)));
    const reserved = new Set(['category', 'world', 'class', 'location', 'project', 'department']);
    for (const item of after.slice(before.length)) {
      const axis = object(item);
      if (!axis || existing.has(normalized(axis.id)) || reserved.has(normalized(axis.id)) || Object.keys(axis).some(key => !['id', 'name', 'label', 'role'].includes(key)) ||
        (axis.role !== undefined && axis.role !== 'informational')) {
        throw new CommandRefusal('New labels must be informational and cannot replace, reorder or change existing labels', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
      }
      existing.add(normalized(axis.id));
    }
  }
  if (command.name === 'workspace.dimensionnodes') {
    const nodes = fields?.nodes;
    const ws = (await tx.get(db.collection('workspaces').doc(workspaceId))).data();
    if (!Array.isArray(nodes) || nodes.length > 50) throw new CommandRefusal('Flo can create at most 50 label values at once', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    const rowIds = new Set<string>();
    const resolved: Array<Record<string, unknown>> = [];
    for (const value of nodes) {
      const node = object(value);
      const axis = node ? labelAxisIdForWorkspace(ws, node.dimensionId) : undefined;
      if (!node || node.consignment !== undefined || node.createdAt !== undefined || node.updatedAt !== undefined ||
        (node.status !== undefined && node.status !== 'active') || !axis) {
        throw new CommandRefusal('Flo can only create active non-consignment values on existing axes', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
      }
      const rowId = `${workspaceId}_${axis}_${String(node.id)}`;
      if (rowIds.has(rowId) || (await tx.get(db.collection('dimensionNodes').doc(rowId))).exists) {
        throw new CommandRefusal('Every label in the batch must have a new, distinct code', 409, 'DUPLICATE_RECORD');
      }
      rowIds.add(rowId);
      if (typeof node.parentId === 'string') {
        const parent = (await tx.get(db.collection('dimensionNodes').doc(`${workspaceId}_${axis}_${node.parentId}`))).data();
        if (!parent || parent.workspaceId !== workspaceId || parent.dimensionId !== axis || parent.id !== node.parentId || parent.status === 'archived') {
          throw new CommandRefusal('Choose an existing active parent in the same workspace and axis', 409, 'SANDBOX_LINK_NOT_FOUND');
        }
      }
      resolved.push(node.dimensionId !== axis ? { ...node, dimensionId: axis } : node);
    }
    if (fields) fields.nodes = resolved;
  }
  if (command.name === 'workspace.restoremaps') {
    // Legacy or malformed map data can contain fields the standard layout preview cannot name.
    // Refuse the replacement rather than silently deleting data outside the reviewed schema.
    const existing = (await tx.get(db.collection('workspaces').doc(workspaceId))).data()?.importColumnMaps;
    if (!importMapRestoreInput.safeParse({ maps: existing === undefined ? {} : existing }).success) {
      throw new CommandRefusal('Saved layouts contain unsupported or malformed data; use the import settings screen to inspect them first', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    }
  }
  if (command.name === 'workspace.standardcosting') {
    const current = (await tx.get(db.collection('workspaces').doc(workspaceId))).data()?.standardCosting;
    const known = z.object({ enabled: z.boolean(), varianceAccountId: z.string() }).strict();
    if (current !== undefined && current !== null && !known.safeParse(current).success) {
      throw new CommandRefusal('This standard-cost policy has unsupported fields; inspect it in settings first', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    }
  }
  if (command.name === 'workspace.openingbalances' && !floOpening.safeParse(fields).success) {
    throw new CommandRefusal('Flo can review up to 50 unique, nonzero opening balances', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
  }
  if (command.name === 'time.rates') {
    // the hours a week (CF-04) and the rates by kind of work (CF-02) kept beside them stay when these are replaced
    const old = hourlyOnly((await tx.get(db.collection('documents').doc(`${workspaceId}_timeRates`))).data()?.rates);
    if (!floRates.safeParse(fields?.rates).success || (old !== undefined && !floRates.safeParse(old).success)) {
      throw new CommandRefusal('Flo can replace up to 50 supported rates; inspect larger or unknown rate lists in settings', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    }
  }
  if (command.name === 'workspace.branding' || command.name === 'workspace.brandingprofiles') {
    const ws = (await tx.get(db.collection('workspaces').doc(workspaceId))).data();
    const profile = command.name === 'workspace.brandingprofiles';
    const stored = profile ? object(ws?.brandingProfiles) : undefined;
    const labels = object(stored?.labels);
    // where customers pay is not Flo's to change: the save keeps it, and the draft only says that it stays
    const old = brandingForFlo(profile && typeof fields?.label === 'string' ? labels?.[fields.label] : ws?.branding);
    const validStored = !profile || ws?.brandingProfiles === undefined || (stored && Object.keys(stored).every(k => k === 'labels') && (stored.labels === undefined || labels));
    if (!validStored || (old !== undefined && !floBranding.safeParse(old).success) ||
      (profile && (typeof fields?.label !== 'string' || fields.profiles !== undefined || fields.expected !== undefined)) ||
      !floBranding.safeParse(fields?.branding).success) {
      throw new CommandRefusal('Flo can change only reviewed logo-free branding, one label at a time; inspect unsupported or image branding in settings', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    }
  }
  if (command.name === 'workspace.settings') {
    const keys = Object.keys(fields ?? {});
    const permitted = new Set(['name', 'paymentTermDays', 'reportNotes', 'moneyDisplay']);
    const notes = fields?.reportNotes === undefined ? undefined : object(fields.reportNotes);
    const before = (await tx.get(db.collection('workspaces').doc(workspaceId))).data();
    const display = fields?.moneyDisplay;
    if (!keys.length || keys.some(key => !permitted.has(key)) || (notes && Object.values(notes).some(value => typeof value !== 'string')) ||
      (display !== undefined && (!floMoneyDisplay.safeParse(display).success || (before?.moneyDisplay !== undefined && !storedMoneyDisplay.safeParse(before.moneyDisplay).success)))) {
      throw new CommandRefusal('Flo can only change the workspace name, default payment term, report notes or a complete supported money display; unknown display fields and other settings are unavailable', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    }
  }
  const beforeSettings = ['workspace.settings', 'workspace.dimensionaxes', 'workspace.branding', 'workspace.brandingprofiles', 'time.rates', 'journaltemplate.save', 'journaltemplate.remove', 'workspace.openingbalances'].includes(command.name)
    ? (await tx.get(db.collection('workspaces').doc(workspaceId))).data() : undefined;
  const costingAccount = command.name === 'workspace.standardcosting' && fields?.enabled === true && typeof fields.varianceAccountId === 'string'
    ? (await tx.get(db.collection('chartAccounts').doc(fields.varianceAccountId))).data() : undefined;
  const beforeQuery = (command.name === 'query.close' || command.name === 'query.reply') && typeof fields?.queryId === 'string'
    ? (await tx.get(db.collection('clientQueries').doc(fields.queryId))).data() : undefined;
  // The budget handler derives its prior mode from ctx.workspace: use the visible transaction
  // row, not the live snapshot supplied when the draft session was authorized. Earlier draft
  // steps may have changed the policy, and replay must disclose the actual prior mode.
  const commandWorkspace = (command.name === 'workspace.budgetcontrol' || command.name === 'workspace.standardcosting')
    ? ((await tx.get(db.collection('workspaces').doc(workspaceId))).data() ?? workspace) : workspace;
  const base = { actor: user.uid, email: user.email, user, workspaceId, db, role, workspace: commandWorkspace };
  // the router always runs the command's own input check (cross-workspace payloads, quotas); a drafted
  // step and its replay at accept run it too, or a step could commit what a direct call refuses (Gitar on #932)
  await command.authorizeInput?.(base, input);
  await checkExplicitLinks(command.name, input, db, tx, workspaceId);
  const date = resolveCommandDate(command, base, input);
  if (date) assertCommandCommitAccess(command, workspace, user, workspaceId, date, commandWorlds(command, input, workspace));
  const ctx = { ...base, effectiveDate: date };
  // Preparation and the later replay must read the same transaction snapshot. In particular,
  // directory authority cannot fall back to the raw pool while a command stage is active.
  const prepared = await command.prepare?.({ ...ctx, transaction: tx }, input);
  const { result, summary } = await handlePreparedCommand(command, { ...ctx, prepared, afterCommit(callback) {
    commandStageReader(db, undefined, tx);
    afterCommit(callback);
  } }, tx, input,
    db.sandboxId ? false : undefined,
    db.sandboxId ? false : undefined);
  if (command.name === 'journaltemplate.save' || command.name === 'journaltemplate.remove') {
    const data = object(result);
    const prior = command.name === 'journaltemplate.save' ? data?.previousTemplate : data?.template;
    if (prior !== undefined && !storedTemplate.safeParse(prior).success) {
      throw new CommandRefusal('This template contains unsupported fields; inspect it on the template screen first', 409, 'SANDBOX_COMMAND_UNAVAILABLE');
    }
  }
  const payroll = payrollView(command.name, result);
  const inverse = db.sandboxId ? null : command.inverse?.(input, result) ?? null;
  // Undo executes immediately: it cannot bypass the admission list or high-risk confirmation.
  return { result, summary, date, input, beforeQuery, beforeSettings, costingAccount, inverse: inverse && safeSandboxInverse(inverse.command) ? inverse : null, payroll };
}

interface PayrollView { run: Record<string, unknown>; entry?: Record<string, unknown> }

/**
 * FLO-15 payroll: neither pay-run command writes an audit summary the review can read, so the review is built from
 * what the payroll service returns: the run's date, people and totals and the entry it posted (or voids). The person
 * then confirms a posting whose date, people, totals and entry lines they can see, and those figures are fingerprinted.
 */
function payrollView(name: string, result: unknown): PayrollView | undefined {
  if (name !== 'payroll.run' && name !== 'payroll.undo') return undefined;
  const saved = object(result) ?? {};
  return { run: saved, entry: object(saved.ledgerTransaction) };
}

function payrollLines(command: string, saved: Record<string, unknown> | undefined, view: PayrollView): string[] {
  const run = view.run;
  const entry = view.entry;
  // the entry's own currency, or the one an awaiting run reports; never a guessed one
  const currency = typeof entry?.currency === 'string' ? entry.currency : typeof saved?.currency === 'string' ? saved.currency : undefined;
  const money = (value: unknown) => typeof value === 'number' && currency ? formatMoney(value, currency) : `${String(value)} (minor units, currency not recorded)`;
  const people = typeof run.employeeCount === 'number' ? run.employeeCount : Array.isArray(run.employees) ? run.employees.length : undefined;
  const totals = [`Gross ${money(run.grossCents)}`, `pre-tax deductions ${money(run.deductionsCents)}`, `withheld ${money(run.withheldCents)}`,
    `employer tax ${money(run.employerTaxCents)}`, `net paid ${money(run.netCents)}`, `total cost ${money(run.totalAmountCents ?? run.costCents)}`].join('; ');
  const entryLines = Array.isArray(entry?.lines) ? entry.lines.map(object).map(line =>
    `Entry line: ${JSON.stringify(line?.accountName ?? '')} (${JSON.stringify(line?.accountId)}) ${money(line?.amountCents)}; positive is debit, negative is credit`) : [];
  if (command === 'payroll.run') {
    return [
      `Pay date ${String(run.date)}; ${String(people)} ${people === 1 ? 'person' : 'people'}; schedule ${String(run.schedule ?? 'all')}`,
      totals,
      ...(run.awaitingApproval !== true
        ? [`Posts one entry on ${String(entry?.date)}:`, ...entryLines]
        : ['Approval is required here: the run is saved to wait for an owner and nothing is posted; the owner is notified after acceptance.']),
    ];
  }
  if (saved?.withdrawn === true) return [`Withdraw the run of ${String(run.date)} that waits for approval; nothing was posted, so nothing is voided.`];
  return [`Undo the pay run of ${String(run.date)}: its entry is voided`, totals, ...entryLines];
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const FX_REVALUATION = 'period.fxrevaluation';

const taskLinks = new Map([['invoice', 'invoices'], ['bill', 'bills'], ['transaction', 'transactions'], ['account', 'chartAccounts'], ['item', 'inventory']]);

/** Some handlers store record links without opening them. Record those dependencies as well. */
async function checkExplicitLinks(command: string, input: unknown, db: Firestore, tx: Transaction, workspaceId: string) {
  const data = object(input);
  const taskRecord = object(object(data?.task)?.record);
  const taskTable = taskLinks.get(String(taskRecord?.type));
  const links: Array<readonly [string, unknown]> = [];
  if (command === 'tasks.create' && taskTable) links.push([taskTable, taskRecord?.id]);
  if (command === 'invoice.create') links.push(['customers', object(data?.invoice)?.customerId]);
  if (command === 'payment.receive') links.push(['customers', data?.customerId], ['vendors', data?.vendorId]);
  for (const [collection, id] of links) {
    if (typeof id !== 'string' || !id) continue;
    const linked = (await tx.get(db.collection(collection).doc(id))).data();
    if (linked?.workspaceId !== workspaceId) throw new CommandRefusal('A linked record is not in these books', 409, 'SANDBOX_LINK_NOT_FOUND');
  }
}

/** What a step does, for the commands that write their audit line themselves: a person never has to accept a bare command name. */
function ownWords(command: string, input: unknown, saved: Record<string, unknown> | undefined): string | undefined {
  if ((command === 'bill.spread' || command === 'invoice.spread') && typeof saved?.description === 'string') return saved.description;
  const changes = command === 'journal.recategorize' ? object(input)?.changes : undefined;
  return Array.isArray(changes) ? `Move ${changes.length} ${changes.length === 1 ? 'entry' : 'entries'} to another account` : undefined;
}

function describeStep(command: string, input: unknown, result: unknown, beforeQuery: unknown, beforeSettings: unknown, costingAccount: unknown, summary: CommandAuditSummary | null,
  effects: EffectIntent[], date: string | undefined, draft: boolean, payroll?: PayrollView, sentence?: string): Omit<StepPreview, 'allocatedIds'> {
  const saved = object(result);
  const number = command === 'payment.receive' ? object(saved?.payment)?.number : undefined;
  const provisionalNumber = draft && typeof number === 'string' && number ? number : undefined;
  // Unlike the audit summary (which contains only the signature), the chat review must expose the
  // mapping being approved. Never ask the person to accept a bank layout they cannot see.
  const mapInput = command === 'workspace.importmap' ? object(input) : undefined;
  const columns = object(mapInput?.columns);
  const previousMaps = object(saved?.previousMaps);
  const nextMaps = object(saved?.maps);
  const signature = typeof mapInput?.signature === 'string' ? mapInput.signature : '';
  const describeLayout = (value: unknown) => {
    const layout = object(value);
    const fields = object(layout?.columns) ?? {};
    return `skip ${String(layout?.skipRows)} rows; ${Object.entries(fields).sort(([a], [b]) => byCodeUnit(a, b)).map(([key, value]) => `${key}: ${String(value)}`).join(', ') || 'no columns'}`;
  };
  const mapLines = columns ? [
    previousMaps && Object.hasOwn(previousMaps, signature)
      ? `Replace saved layout ${signature}: ${describeLayout(previousMaps[signature])}`
      : `Add saved layout ${signature}`,
    ...Object.keys(previousMaps ?? {}).filter(key => !Object.hasOwn(nextMaps ?? {}, key)).sort(byCodeUnit)
      .map(key => `Remove saved layout ${key}: ${describeLayout(previousMaps?.[key])}`),
    ...(!Object.hasOwn(nextMaps ?? {}, signature) ? [`The proposed layout ${signature} is not retained by the 50-layout limit`] : []),
    `Skip ${mapInput?.skipRows} header rows`,
    ...Object.entries(columns).sort(([a], [b]) => byCodeUnit(a, b)).map(([field, header]) => `${field}: ${String(header)}`),
  ] : [];
  // A restore replaces the entire collection, including omissions. Show every actual change, not
  // just the count, including savedAt (which determines which layout a future save evicts).
  const restoreLines = command === 'workspace.restoremaps' ? [
    'This replaces the complete saved-layout set; omitted layouts are removed.',
    ...[...new Set([...Object.keys(previousMaps ?? {}), ...Object.keys(nextMaps ?? {})])].sort(byCodeUnit).flatMap(key => {
      const before = previousMaps?.[key];
      const after = nextMaps?.[key];
      const detail = (layout: unknown) => `${describeLayout(layout)}; saved at ${String(object(layout)?.savedAt ?? '(not recorded)')}`;
      if (before === undefined) return [`Add ${key}: ${detail(after)}`];
      if (after === undefined) return [`Remove ${key}: ${detail(before)}`];
      if (requestPayloadHash(before) !== requestPayloadHash(after)) return [`Change ${key}: before ${detail(before)}; after ${detail(after)}`];
      return [];
    }),
  ] : [];
  const modes: Record<string, string> = {
    off: 'no budget checks or warnings',
    warn: 'warn on over-budget posting but allow it',
    block: 'block over-budget posting',
  };
  const budgetLines = command === 'workspace.budgetcontrol' ? [
    `Budget control: ${String(saved?.before)} (${modes[String(saved?.before)] ?? 'unknown'}) → ${String(saved?.budgetControl)} (${modes[String(saved?.budgetControl)] ?? 'unknown'})`,
    'Applies to future posting checks, not existing entries; concurrent postings may still pass a block.',
  ] : [];
  // Defining stages replaces the entire object, including omitted kinds. Show both old and new
  // lists from the handler result, so the person sees and rechecks any removal before accepting.
  const beforeSets = command === 'stages.define' ? object(saved?.previousSets) : undefined;
  const afterSets = command === 'stages.define' ? object(saved?.sets) : undefined;
  const stageList = (value: unknown) => Array.isArray(value) && value.length ? value.join(' → ') : 'none';
  const stageLines = command === 'stages.define' ? STAGE_KINDS.map(kind =>
    `${kind}: before ${stageList(beforeSets?.[kind])}; after ${stageList(afterSets?.[kind])}`) : [];

  // Canonical JSON makes every removed or replaced value reviewable and replay-stable.
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : object(value) ? Object.fromEntries(Object.entries(object(value)!).sort(([a], [b]) => byCodeUnit(a, b)).map(([k, v]) => [k, canonical(v)])) : value;
  const shown = (value: unknown) => JSON.stringify(canonical(value ?? {}));
  const templateView = (value: unknown, previous = false) => {
    const row = object(value);
    return row ? { id: row.id, name: row.name, description: row.description ?? '', adjusting: Boolean(row.adjusting), lines: row.lines,
      // Overlay-generated timestamps change when drafts rebuild. Real row versions are still
      // dependencies, so even timestamp-only live changes require fresh review.
      ...(previous ? { createdBy: row.createdBy ?? null } : {}) } : null;
  };
  const templateLines = command === 'journaltemplate.save' ? [
    `Previous template: ${shown(templateView(saved?.previousTemplate, true))}`,
    `Saved template: ${shown(templateView(saved?.template))}`,
    `Line amounts are in ${String(object(beforeSettings)?.currency ?? 'workspace currency')} minor units. A template fills a journal form; it does not post an entry.`,
    'A replacement preserves its recorded creation time, if present, and records an updated time when saved.',
  ] : command === 'journaltemplate.remove' ? [
    `Remove template: ${shown(templateView(saved?.template, true))}`,
    `Line amounts are in ${String(object(beforeSettings)?.currency ?? 'workspace currency')} minor units. Removing this template does not delete or post journal entries.`,
  ] : [];
  const rateLines = command === 'time.rates' ? [
    `Replace hourly rate list (${String(object(beforeSettings)?.currency ?? 'workspace currency')} minor units per hour): before ${shown(hourlyOnly(saved?.previousRates))}; after ${shown(hourlyOnly(saved?.rates))}.`,
    'Values of existing uninvoiced time without an individual rate and future calculations may change; stored entries are not rewritten. Later invoice drafts may use the new rates.',
  ] : [];
  const brandingBefore = object(beforeSettings);
  const brandingInput = object(input);
  const profileLabel = typeof brandingInput?.label === 'string' ? brandingInput.label : '';
  const priorProfile = object(object(brandingBefore?.brandingProfiles)?.labels)?.[profileLabel];
  const nextProfile = object(object(saved?.profiles)?.labels)?.[profileLabel];
  const brandingLines = command === 'workspace.branding' ? [
    `Replace document branding: before ${shown(brandingForFlo(brandingBefore?.branding))}; after ${shown(brandingForFlo(saved?.branding))}.`,
    ...(object(saved?.branding)?.howToPay ? ['The payment details on invoices stay as they are.'] : []),
    'This changes future document appearance and default text.',
  ] : command === 'workspace.brandingprofiles' ? [
    `Label ${JSON.stringify(profileLabel)} branding: before ${shown(brandingForFlo(priorProfile))}; after ${shown(brandingForFlo(nextProfile))}.`,
    ...(object(nextProfile)?.howToPay ? ['The payment details on invoices stay as they are.'] : []),
    'This changes future documents for this label; other labels stay unchanged.',
  ] : [];

  const settingsInput = command === 'workspace.settings' ? object(input) : undefined;
  const settingsBefore = object(beforeSettings);
  const oldNotes = object(settingsBefore?.reportNotes) ?? {};
  const settingsLines = settingsInput ? [
    ...(typeof settingsInput.name === 'string' ? [`Workspace name: ${String(settingsBefore?.name ?? '(not set)')} → ${settingsInput.name}`] : []),
    ...(Array.isArray(settingsInput.paymentTermDays) ? [`Custom payment terms (days): ${JSON.stringify(settingsBefore?.paymentTermDays ?? [])} → ${JSON.stringify(settingsInput.paymentTermDays)} (future invoices)`] : []),
    ...(settingsInput.moneyDisplay !== undefined ? [`Replace money display: before ${JSON.stringify({ locale: object(settingsBefore?.moneyDisplay)?.locale ?? '(browser default)', negativeStyle: object(settingsBefore?.moneyDisplay)?.negativeStyle ?? 'minus' })}; after ${JSON.stringify({ locale: object(settingsInput.moneyDisplay)?.locale, negativeStyle: object(settingsInput.moneyDisplay)?.negativeStyle })}. This changes display, not stored amounts or currency.`] : []),
    ...Object.entries(object(settingsInput.reportNotes) ?? {}).sort(([a], [b]) => byCodeUnit(a, b))
      .map(([key, value]) => `Report note ${key}: ${String(oldNotes[key] ?? '(not set)')} → ${String(value)}`),
  ] : [];

  const costingLines = command === 'workspace.standardcosting' ? [
    `Standard-cost posting: before ${JSON.stringify(saved?.before ?? { enabled: false, varianceAccountId: '' })}; after ${JSON.stringify(saved?.standardCosting)}.`,
    ...(costingAccount ? [`Variance account: ${JSON.stringify({ id: object(input)?.varianceAccountId, code: object(costingAccount)?.code, name: object(costingAccount)?.name })}`] : []),
    'For items with a valid standard cost, future bills receive inventory at that standard with purchase-price differences posted to the chosen variance account; future sales relieve stock at standard cost. Items without a valid standard use actual or moving-average cost. Turning it off returns future postings to moving-average costing.',
    'Existing entries are not rewritten. Stock whose carrying cost differs from standard must be reconciled before switching; review inventory and variance accounts with an accountant.',
  ] : [];

  const nodeInput = command === 'workspace.dimensionnode' ? object(object(input)?.node) : undefined;
  const nodeLines = nodeInput ? [
    `Axis: ${String(nodeInput.dimensionId)}; code: ${String(nodeInput.id)}`,
    `Description: ${String(nodeInput.description)}`,
    `Parent: ${String(nodeInput.parentId || 'none')}`,
    `Aliases: ${Array.isArray(nodeInput.aliases) && nodeInput.aliases.length ? nodeInput.aliases.join(', ') : 'none'}`,
    'Create a new active value; entries are not rewritten, but matching codes, descriptions or aliases may display differently in reports',
  ] : [];
  const oldAxes = Array.isArray(settingsBefore?.dimensions) ? settingsBefore.dimensions : [];
  const proposedAxes = command === 'workspace.dimensionaxes' && Array.isArray(object(input)?.dimensions) ? object(input)!.dimensions as unknown[] : [];
  const axesLines = command === 'workspace.dimensionaxes' ? [
    `Keep ${oldAxes.length} existing label axes unchanged.`,
    'Existing entries or tags with these axis IDs may appear in reports; entries are not rewritten.',
    ...proposedAxes.slice(oldAxes.length).map(item => {
      const axis = object(item);
      return `Add informational label: ${JSON.stringify({ id: axis?.id, name: axis?.name, ...(axis?.label !== undefined ? { label: axis.label } : {}), ...(axis?.role !== undefined ? { role: axis.role } : {}) })}`;
    }),
  ] : [];
  const batchNodes = command === 'workspace.dimensionnodes' && Array.isArray(object(input)?.nodes) ? object(input)!.nodes as unknown[] : [];
  const batchNodeLines = batchNodes.map(item => {
    const node = object(item);
    return `Create active value: ${JSON.stringify({ axis: node?.dimensionId, code: node?.id, description: node?.description, parent: node?.parentId ?? null, aliases: node?.aliases ?? [], status: node?.status ?? '(default active)' })}`;
  });
  if (batchNodes.length) batchNodeLines.unshift('Existing entries with matching codes, descriptions or aliases may display differently in reports; entries are not rewritten.');
  const query = object(beforeQuery);
  const messages = Array.isArray(query?.messages) ? query.messages : [];
  const question = object(messages[0]);
  const lastMessage = messages.length > 1 ? object(messages.at(-1)) : undefined;
  const queryLines = command === 'query.close' ? [
    `Question ID: ${String(object(input)?.queryId)}`,
    `Entry: ${String(object(query?.entry)?.description || query?.transactionId || 'unknown')}`,
    `Question: ${String(question?.text || 'not recorded')}`,
    ...(lastMessage ? [`Latest reply or follow-up (${messages.length} messages): ${String(lastMessage.text || 'not recorded')}`] : []),
    query?.status === 'closed' ? 'Current status: closed; this makes no change'
      : `Current status: ${String(query?.status || 'unknown')}; closing removes it from the waiting list`,
  ] : [];

  const sentQuery = object(saved?.query);
  const sentMessages = Array.isArray(sentQuery?.messages) ? sentQuery.messages : [];
  const sentMessage = object(sentMessages.at(-1));
  const sendQueryLines = command === 'query.ask' || command === 'query.reply' ? [
    `Entry: ${JSON.stringify({ id: sentQuery?.transactionId, ...(object(sentQuery?.entry) ?? {}) })}`,
    ...(command === 'query.reply' ? [
      `Original question: ${JSON.stringify(object(sentMessages[0])?.text ?? '')}`,
      ...(sentMessages.length > 2 ? [`Previous message (${sentMessages.length - 1} messages before this reply): ${JSON.stringify(object(sentMessages.at(-2))?.text ?? '')}`] : []),
    ] : []),
    `Message to save: ${JSON.stringify(sentMessage?.text ?? '')}`,
    `Status after sending: ${String(sentQuery?.status ?? '')}`,
    'On acceptance eligible workspace members and any mentioned people may receive an in-app notification and, depending on their settings, an email. Notifications may shorten the message. Recipients depend on current membership and notification preferences.',
  ] : [];

  const openingRows = command === 'workspace.openingbalances' && Array.isArray(saved?.lines) ? saved.lines.map(object) : [];
  const openingLines = command === 'workspace.openingbalances' ? [
    `Post opening balances on ${String(object(input)?.date)} in ${String(object(beforeSettings)?.currency ?? 'workspace currency')} minor units; positive is debit and negative is credit.`,
    ...openingRows.map(row => `Account ${JSON.stringify(row?.accountName)} (${JSON.stringify(row?.accountId)}): ${String(row?.amountCents)}; ${JSON.stringify(row?.description ?? '')}`),
    `Total debits ${String(saved?.debitsCents)}; total credits ${String(saved?.creditsCents)}; opening equity ${String(saved?.equityCents)} (positive credit, negative debit).`,
    `Setup completion and opening date will be set; previously ${JSON.stringify({ setupCompletedAt: object(beforeSettings)?.setupCompletedAt ?? null, openingBalanceDate: object(beforeSettings)?.openingBalanceDate ?? null })}.`,
    'Receivables and payables come from unpaid invoices and bills, not this entry. This posts to the ledger and cannot be undone by Flo.',
  ] : [];

  const deliveryLines = (command === 'purchaseorder.receive' || command === 'purchaseorder.undoreceipt') && Array.isArray(saved?.delivery) ? saved.delivery.map(String) : [];
  // the person approves the whole email: who gets it, the subject and every line
  const emailLines = command === 'invoice.email' && Array.isArray(saved?.shown) ? saved.shown.map(String) : [];
  const remarks = typeof saved?.documentCurrency === 'string' ? remarkLines(saved as DocumentRemarks, saved.documentCurrency) : [];
  const payLines = payroll ? payrollLines(command, saved, payroll) : [];
  const transactions = Array.isArray(saved?.transactions) && saved.transactions.length > 0 ? saved.transactions
    : saved?.ledgerTransaction ? [saved.ledgerTransaction]
      : saved?.transaction ? [saved.transaction] : [];
  const ledger = transactions.map(object).filter(row => row !== undefined).map(row => ({
    id: row.id, date: row.date, currency: row.currency, exchangeRate: row.exchangeRate,
    // Keep all money fields (including home-currency and tax) without fingerprinting generated timestamps.
    lines: Array.isArray(row.lines) ? row.lines.map(item => {
      const line = object(item);
      return { accountId: line?.accountId, amountCents: line?.amountCents, baseAmountCents: line?.baseAmountCents,
        taxAmountCents: line?.taxAmountCents, taxBreakdown: line?.taxBreakdown, taxCodeId: line?.taxCodeId, taxTreatment: line?.taxTreatment, taxRate: line?.taxRate, exchangeRate: line?.exchangeRate };
    }) : [],
  }));
  const ledgerAccounts = ledger.flatMap(row => row.lines.flatMap(({ accountId, amountCents, baseAmountCents }) =>
    typeof accountId === 'string' && typeof amountCents === 'number'
      ? [{ accountId, amountCents,
          ...(typeof row.currency === 'string' && row.currency ? { currency: row.currency } : {}),
          ...(typeof baseAmountCents === 'number' ? { baseAmountCents } : {}) }]
      : []));
  // Stock revaluation writes its entry inside the handler and returns the values, not a ledgerTransaction.
  // Show the two posting lines it would make, so a test run and a review can see them.
  const revalueAccounts = command === 'inventory.revalue' && saved && typeof saved.valueCents === 'number' ? (() => {
    const valueCents = Math.round(Number(saved.valueCents));
    const fields = object(input);
    const currency = typeof saved.currency === 'string' && saved.currency ? saved.currency : undefined;
    const rows = [
      ...(typeof fields?.inventoryAccountId === 'string' ? [{ accountId: fields.inventoryAccountId, amountCents: valueCents, ...(currency ? { currency } : {}) }] : []),
      ...(typeof fields?.offsetAccountId === 'string' ? [{ accountId: fields.offsetAccountId, amountCents: -valueCents, ...(currency ? { currency } : {}) }] : []),
    ];
    return rows.length === 2 ? rows : [];
  })() : [];
  const accounts = ledgerAccounts.length ? ledgerAccounts : revalueAccounts;
  // Some commands post nothing at draft time but still decide their own dates and figures: a currency
  // revaluation taken without a date is dated the day it runs and reversed the day after, so a draft reviewed
  // before midnight would post on a day nobody reviewed. Its date, reversal date and lines are part of the
  // reviewed posting, and of every rebuild that decides whether the step still matches (Gitar on #1225).
  const postingBasis = command === FX_REVALUATION
    ? requestPayloadHash({
      date: saved?.date, reversalDate: saved?.reversalDate,
      lines: (Array.isArray(saved?.lines) ? saved.lines : []).map(object).map(line => ({
        accountId: line?.accountId, amountCents: line?.amountCents, description: line?.description,
      })),
    })
    : command === 'workspace.openingbalances' ? requestPayloadHash({ date: object(input)?.date, currency: object(beforeSettings)?.currency,
      lines: openingRows, debits: saved?.debitsCents, credits: saved?.creditsCents, equity: saved?.equityCents, transactionId: saved?.transactionId })
    // a pay run decides its own people and amounts from the employees and time on file: the reviewed date, run
    // status and every total are part of the fingerprint, so a changed salary needs a fresh review
    : payroll ? requestPayloadHash({ lines: payLines, awaiting: payroll.run.awaitingApproval === true, withdrawn: payroll.run.withdrawn === true })
      // a delivery without a day is dated the day it is accepted: another day, or other goods, is reviewed again
      : deliveryLines.length ? requestPayloadHash(deliveryLines)
        : command === 'invoice.email' && typeof saved?.basis === 'string' ? saved.basis : undefined;
  return {
    title: draft ? plainDraftTitle(command, input, saved, summary, ownWords(command, input, saved), sentence) : (summary?.description || ownWords(command, input, saved) || command),
    lines: provisionalNumber ? [`Provisional number ${provisionalNumber}; the real series assigns the number when accepted.`] : [...remarks, ...deliveryLines, ...emailLines, ...mapLines, ...restoreLines, ...budgetLines, ...stageLines, ...settingsLines, ...nodeLines, ...axesLines, ...batchNodeLines, ...queryLines, ...sendQueryLines, ...templateLines, ...rateLines, ...brandingLines, ...openingLines, ...costingLines, ...payLines],
    effects,
    ...(summary?.entityId ? { entityId: summary.entityId } : {}),
    ...(ledger.length ? { ledgerHash: requestPayloadHash(ledger) } : {}),
    ...(postingBasis ? { postingBasis } : {}),
    ...(date ?? (typeof payroll?.run.date === 'string' ? payroll.run.date : undefined)
      ? { effectiveDate: date ?? String(payroll?.run.date) } : {}),
    ...(provisionalNumber ? { provisionalNumber } : {}),
    ...(accounts.length ? { accounts } : {}),
  };
}

export async function prepareDraftStep(actor: StepActor, db: Firestore, tx: Transaction, command: AnyCommandDefinition, input: unknown) {
  const { value, intents } = await captureEffects(db, () => executeStep(actor, db, tx, command, input, () => {
    refuseSandboxEffect('Draft commands must describe effects rather than queue arbitrary callbacks');
  }));
  return { input: value.input, preview: describeStep(command.name, value.input, value.result, value.beforeQuery, value.beforeSettings, value.costingAccount, value.summary, intents, value.date, true, value.payroll, command.describe.sentence) };
}

export async function replayReviewedStep(actor: StepActor, db: Firestore, tx: Transaction, command: AnyCommandDefinition,
  input: unknown, callbacks: CommandAfterCommit[]) {
  if (stepRisk(command.name) === 'high' && (actor.user.developerWorkspaceId || actor.user.aal !== 'aal2')) {
    // the same rule the command router applies; the acceptance gate has already taken this step alone
    throw new CommandRefusal('High-risk commands require a person signed in with two-step verification; API keys cannot confirm this step.', 403, 'TWO_STEP_REQUIRED');
  }
  if (command.capacity) {
    // the draft did not use the plan up; the live replay is metered like any other call of this command. The
    // middleware call below is the friendly early refusal; the slot itself is taken inside this step's own
    // transaction, so two replays holding the last slot cannot both pass (QT1, #1337).
    const request = { params: {}, body: {}, query: {}, user: actor.user } as unknown as Request;
    await enforcePlanCapacity(request, actor.workspaceId, command.capacity, db, input);
  }
  if (command.capacity !== 'transactions') {
    const { value, intents } = await captureEffects(db, () => executeStep(actor, db, tx, command, input, callback => { callbacks.push(callback); }));
    return { preview: describeStep(command.name, value.input, value.result, value.beforeQuery, value.beforeSettings, value.costingAccount, value.summary, intents, value.date, false, value.payroll, command.describe.sentence), inverse: value.inverse };
  }
  // QT1: the slot is taken in this step's own transaction, like any other save of the command. The counter's read
  // happens before the step's reads; the helper hands back the write so it lands after the reviewed writes.
  //
  // The entitlement answer is read from the LIVE database (`getDb()`), not the overlay: this transaction runs on a
  // sandbox handle, whose `workspaces` view is the draft. A draft step may have written
  // `bypassBilling: true` on that workspace, and a draft must never decide whether the real entry is charged
  // (`restoreDraftStep` would even throw that write away). The grants are person-scoped records read by their own
  // id and have no draft overlay with a live read, so `getDb()` reads them from the live table; both reads are
  // still inside this transaction, so a grant revoked mid-replay is honoured.
  const latest = (await tx.get(db.collection('workspaces').doc(actor.workspaceId))).data();
  let spend: (() => void) | undefined;
  const replay = await withMonthlyQuota(tx as never, getDb(), actor.workspaceId, latest, pendingEntries(input), async () => {
    const { value, intents } = await captureEffects(db, () => executeStep(actor, db, tx, command, input, callback => { callbacks.push(callback); }));
    return { preview: describeStep(command.name, value.input, value.result, value.beforeQuery, value.beforeSettings, value.costingAccount, value.summary, intents, value.date, false, value.payroll, command.describe.sentence), inverse: value.inverse };
  }, new Date(), reserve => { spend = reserve; });
  // the stage above validated and recorded the reviewed writes; the meter's row is the gate's own record, so it
  // is written after them, still inside this transaction
  spend?.();
  return replay;
}
