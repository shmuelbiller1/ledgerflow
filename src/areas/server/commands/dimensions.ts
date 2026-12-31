import { labelKey } from '../../lib/canonicalLineDimensions';
import { trimmedText, optionalBool, trimmedLabel120, nonnegativeInteger, z } from '../../lib/validation';
import { writerRoleRequired } from './sharedRefusals';

import { consigneeLocationHoldings, consignorLocationHoldings, resolveLocationNode } from '../../lib/consignmentStock';
import type { StockMove } from '../../lib/stockMoves';
import type { DimensionNode } from '../../types';
import { formerNameMoveImpact, type FormerNameImpact } from '../services/worldLockNames';
import { keepLabelNames } from '../services/lockedCompanyNames';
import { mergeSavedList } from '../services/savedListMerge';
import { HttpError } from '../auth/requestUser';
import { FieldValue } from '../db/firestore';
import { CommandRefusal } from '../utils/commandExecutor';
import type { CommandContext, CommandDefinition } from './types';

const workspaceClosed = { code: 'NOT_FOUND', when: 'The workspace is no longer open.', next: 'Reload the workspace and try again.' };

/**
 * The workspace's labels: the axes themselves, and the values under them.
 *
 * `dimensionNodeActions` wrote three of these from the browser — a node created by overwriting a whole record, a
 * node changed by writing the fields the screen happened to hold, and the axis list written whole onto the
 * workspace. A label is shared by every screen that shows it and every report that groups by it, so the shape of
 * what may be written belongs with the rows rather than with whichever tab pressed save: a patch cannot arrive
 * with a different workspace on it, an axis cannot be deleted while lines still carry it, and both are audited.
 */
/** other names one value may have */
const MAX_ALIASES = 50;
const idSchema = trimmedLabel120.refine(id => !id.includes('/'), 'Id cannot contain a slash');
const text = (max: number) => trimmedText.max(max);

const consigneeMarkSchema = z.object({
  kind: z.literal('at-customer'),
  customerId: idSchema,
}).strict();

const currencySchema = trimmedText.regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter ISO code.').transform(s => s.toUpperCase());

const consignorUnitCostSchema = z.object({
  cents: nonnegativeInteger,
  currency: currencySchema,
}).strict();

const consignorMarkSchema = z.object({
  kind: z.literal('from-supplier'),
  vendorId: idSchema,
  unitCost: consignorUnitCostSchema.optional(),
}).strict();

const consignmentMarkSchema = z.discriminatedUnion('kind', [consigneeMarkSchema, consignorMarkSchema]);

const paperSchema = z.object({
  supplierNumber: text(120).optional(), customerNumber: text(120).optional(), meterNumber: text(120).optional(),
  deliveryAddress: text(300).optional(), bankAccount: text(120).optional(), card: text(80).optional(),
}).strict();
const detailsSchema = z.object({
  personInCharge: text(200).optional(),
  startDate: z.string().max(20).optional(), endDate: z.string().max(20).optional(),
  customer: text(200).optional(),
  owners: z.array(z.object({ name: text(200), percent: z.number().min(0).max(100) }).strict()).max(50).optional(),
  paper: paperSchema.optional(),
}).strict();

/** One value under a label. Append-only: a value is archived, never removed, so its code is not reused. */
const nodeSchema = z.object({
  id: idSchema,
  dimensionId: idSchema,
  description: text(300),
  aliases: z.array(text(300)).max(MAX_ALIASES).optional(),
  status: z.enum(['active', 'archived']).optional(),
  parentId: idSchema.optional(),
  consignment: consignmentMarkSchema.nullable().optional(),
  /** the currency a new document with this value starts in; it changes no saved document */
  defaultCurrency: currencySchema.nullable().optional(),
  /** who runs it, when, owners and how it is known on a paper (kept once on the value) */
  details: detailsSchema.nullable().optional(),
  createdAt: z.string().max(40).optional(),
  // accepted and ignored: the server stamps the time, so a screen's clock cannot date a row
  updatedAt: z.string().max(40).optional(),
}).strict();

const axisSchema = z.object({
  id: idSchema,
  name: text(120),
  label: text(120).optional(),
  isWorld: optionalBool,
  sortOrder: z.number().finite().optional(),
  systemDefault: optionalBool,
  role: z.enum(['informational', 'attributed', 'self-balancing']).optional(),
  enforceOnPost: optionalBool,
  onlyWhereUsed: optionalBool,
  requiredOn: z.object({
    accountIds: z.array(idSchema).max(5000),
    since: z.string().max(40),
    refuse: optionalBool,
  }).strict().optional(),
}).strict();

export const dimensionNodeInput = z.object({
  /** write the whole value (`node`), or change the fields named here (`fields`) — not both */
  node: nodeSchema.optional(),
  createOnly: optionalBool.describe('Refuse an existing label instead of replacing it.'),
  confirmFormerName: optionalBool,
  dimensionId: idSchema.optional(),
  nodeId: idSchema.optional(),
  fields: z.object({
    description: text(300).optional(),
    aliases: z.array(text(300)).max(MAX_ALIASES).optional(),
    status: z.enum(['active', 'archived']).optional(),
    parentId: idSchema.nullable().optional(),
    consignment: consignmentMarkSchema.nullable().optional(),
    defaultCurrency: currencySchema.nullable().optional(),
    details: detailsSchema.nullable().optional(),
    // the screens send the moment they changed the row; the server's own clock is what is kept
    updatedAt: z.string().max(40).optional(),
  }).strict().optional(),
}).strict()
  .refine(input => (input.node === undefined) !== (input.fields === undefined), 'Write a value or change one, not both.')
  .refine(input => input.node !== undefined || (input.dimensionId !== undefined && input.nodeId !== undefined), 'A change names the value it changes.')
  .refine(input => !input.createOnly || input.node !== undefined, 'Create-only requires a whole value.');

// No cap on how many labels a workspace keeps (owner, 7 Dec): complex books may need many. The 1 MB request
// limit (securityMiddleware) is what bounds one save.
export const dimensionAxesInput = z.object({
  dimensions: z.array(axisSchema).min(1),
  /** the labels as the screen showed them: a label somebody else added or changed meanwhile then stays */
  opened: z.array(z.record(z.string(), z.unknown())).optional(),
}).strict();

const NODE_ROLES = ['owner', 'accountant', 'bookkeeper'] as const;
const AXIS_ROLES = ['owner', 'accountant'] as const;

type NodeInput = z.output<typeof dimensionNodeInput>;
type AxesInput = z.output<typeof dimensionAxesInput>;
type NodeResult = { id: string; dimensionId: string; status?: string };
type AxesResult = { dimensions: Array<{ id: string; name: string }> };

/** The row id a value is stored under: workspace, axis and code, so the same code can exist on two axes. */
export const nodeRowId = (workspaceId: string, dimensionId: string, nodeId: string) => `${workspaceId}_${dimensionId}_${nodeId}`;

const definedLabels = (workspace: Record<string, unknown> | null | undefined): string[] =>
  (Array.isArray(workspace?.dimensions) ? workspace.dimensions as Array<{ id?: unknown } | null> : []).flatMap(row => (typeof row?.id === 'string' && row.id ? [row.id] : []));
/** The id the books' own list has for this label, so a value sent under "Region" stands with the others of "region". */
export const labelAsDefined = (workspace: unknown, id: string) => {
  const ids = definedLabels(workspace as Record<string, unknown> | null | undefined);
  return ids.includes(id) ? id : ids.find(own => labelKey(own) === labelKey(id)) ?? id;
};

function assertNodeMayBeSaved(current: Record<string, unknown> | undefined, workspaceId: string, createOnly?: boolean) {
  if (current && (createOnly || current.workspaceId !== workspaceId)) {
    throw new CommandRefusal('This label code is already taken.', 409, 'DUPLICATE_RECORD');
  }
}

function formerNameWarningText(impact: FormerNameImpact): string {
  const formerNames = impact.formerNames.join(', ');
  const entries = impact.entries;
  const months = impact.months.join(', ');
  return `Warning: saving gives another company the former name ${formerNames} of a closed company. Entries affected: ${entries}; months: ${months}. Save anyway?`;
}

function refuseFormerNameImpact(impact: FormerNameImpact | null, confirmed?: boolean): void {
  if (impact && !confirmed) {
    throw new CommandRefusal(formerNameWarningText(impact), 409, 'CONFIRM_REQUIRED', { confirmFormerName: true, ...impact });
  }
}

type Named = { id?: string; description?: string; aliases?: string[] };
/**
 * A value that gets a new name keeps the old one as another name, whoever renames it: entries written with the old name stay
 * with it in every report. Not when the other names are given with it, or another value saved at the same time takes that name.
 */
function aliasesAfterRename(before: Named | undefined, after: Named, saved: readonly Named[] = []): string[] | undefined {
  const old = before?.description?.trim(), aliases = before?.aliases ?? [];
  if (after.aliases || !old || !after.description || labelKey(old) === labelKey(after.description)) return after.aliases;
  const taken = saved.some(other => other.id !== after.id && [other.id, other.description, ...(other.aliases ?? [])].some(name => name && labelKey(name) === labelKey(old)));
  return taken || aliases.length >= MAX_ALIASES || aliases.some(a => labelKey(a) === labelKey(old)) ? aliases : [...aliases, old];
}

type StockCache = { nodes?: DimensionNode[]; moves?: StockMove[] };

async function loadStockCache(
  ctx: CommandContext,
  tx: Parameters<CommandDefinition<typeof dimensionNodeInput, NodeResult>['handler']>[1],
  cache?: StockCache,
): Promise<Required<StockCache>> {
  if (!cache?.nodes || !cache.moves) {
    const [ns, ms] = await Promise.all([
      tx.get(ctx.db.collection('dimensionNodes').where('workspaceId', '==', ctx.workspaceId).where('dimensionId', '==', 'location')),
      tx.get(ctx.db.collection('stockMoves').where('workspaceId', '==', ctx.workspaceId)),
    ]);
    const nodes = ns.docs.map(d => d.data() as unknown as DimensionNode);
    const moves = ms.docs.map(d => d.data() as unknown as StockMove);
    if (cache) Object.assign(cache, { nodes, moves });
    return { nodes, moves };
  }
  return { nodes: cache.nodes, moves: cache.moves };
}

async function checkConsignee(
  ctx: CommandContext,
  tx: Parameters<CommandDefinition<typeof dimensionNodeInput, NodeResult>['handler']>[1],
  dimensionId: string,
  nodeId: string,
  cur: Record<string, unknown> | undefined,
  nextMark: z.output<typeof consignmentMarkSchema> | null | undefined,
  nextStatus: 'active' | 'archived' | undefined,
  cache?: StockCache,
) {
  if (nextMark) {
    if (dimensionId !== 'location') {
      throw new CommandRefusal('Only a Location label value can be marked as a consignment location.', 400, 'INVALID_INPUT');
    }
    if (nextMark.kind === 'at-customer') {
      const cust = await tx.get(ctx.db.collection('customers').doc(nextMark.customerId));
      if (!cust.exists || cust.data()?.workspaceId !== ctx.workspaceId) {
        throw Object.assign(new HttpError('Choose an existing customer in this workspace for the consignee location.', 404), { code: 'NOT_FOUND' });
      }
    } else {
      const vend = await tx.get(ctx.db.collection('vendors').doc(nextMark.vendorId));
      if (!vend.exists || vend.data()?.workspaceId !== ctx.workspaceId) {
        throw Object.assign(new HttpError('Choose an existing supplier in this workspace for the consignor location.', 404), { code: 'NOT_FOUND' });
      }
      const loaded = await loadStockCache(ctx, tx, cache);
      const nodes = cur && !loaded.nodes.some(n => n.id === nodeId)
        ? [...loaded.nodes, { ...(cur as unknown as DimensionNode), id: nodeId, dimensionId: 'location' }]
        : loaded.nodes;
      if (loaded.moves.some(m => m.ownedBy && m.ownedBy.vendorId !== nextMark.vendorId && (m.locationId === nodeId || resolveLocationNode(m.locationId || '', nodes)?.id === nodeId))) {
        throw new CommandRefusal('This location has stock history for another supplier. Use a new location ID.', 409, 'CONFLICT');
      }
      const ownedHere = consigneeLocationHoldings(nodeId, loaded.moves, nodes);
      if (ownedHere > 0) {
        throw new CommandRefusal(
          `Move the ${ownedHere} owned unit(s) out of location ${nodeId} before marking it as supplier-owned consignment.`,
          409,
          'CONFLICT',
        );
      }
    }
  }
  const prev = cur?.consignment as { kind?: string; customerId?: string; vendorId?: string } | null | undefined;
  const wasCustomer = prev?.kind === 'at-customer' && Boolean(prev.customerId);
  const wasSupplier = prev?.kind === 'from-supplier' && Boolean(prev.vendorId);
  const archiving = nextStatus === 'archived' && cur?.status !== 'archived';
  const droppingCustomer = wasCustomer && (nextMark === null || (nextMark !== undefined && (nextMark.kind !== 'at-customer' || nextMark.customerId !== prev?.customerId)));
  const droppingSupplier = wasSupplier && (nextMark === null || (nextMark !== undefined && (nextMark.kind !== 'from-supplier' || nextMark.vendorId !== prev?.vendorId)));

  if ((wasCustomer && (archiving || droppingCustomer)) || (wasSupplier && (archiving || droppingSupplier))) {
    const loaded = await loadStockCache(ctx, tx, cache);
    const nodes = cur && !loaded.nodes.some(n => n.id === nodeId)
      ? [...loaded.nodes, { ...(cur as unknown as DimensionNode), id: nodeId, dimensionId: 'location' }]
      : loaded.nodes;
    if (wasCustomer && (archiving || droppingCustomer)) {
      const held = consigneeLocationHoldings(nodeId, loaded.moves, nodes);
      if (held > 0) {
        throw new CommandRefusal(
          `Move or invoice the remaining ${held} unit(s) out of consignee location ${nodeId} before archiving or reassigning it.`,
          409,
          'CONFLICT',
        );
      }
    }
    if (wasSupplier && (archiving || droppingSupplier)) {
      if (droppingSupplier && loaded.moves.some(m => m.ownedBy && (m.locationId === nodeId || resolveLocationNode(m.locationId || '', nodes)?.id === nodeId))) {
        throw new CommandRefusal('Supplier ownership is fixed after stock history exists. Use a new location for another supplier; historical sales can still be reversed here.', 409, 'CONFLICT');
      }
      const held = consignorLocationHoldings(nodeId, loaded.moves, nodes);
      if (held > 0) {
        throw new CommandRefusal(
          `Return or sell the remaining ${held} consigned unit(s) out of consignor location ${nodeId} before archiving or reassigning it.`,
          409,
          'CONFLICT',
        );
      }
    }
  }
}

async function saveNodeBatch(
  ctx: CommandContext,
  tx: Parameters<CommandDefinition<typeof dimensionNodeInput, NodeResult>['handler']>[1],
  sent: Array<z.output<typeof nodeSchema>>,
  createOnly?: boolean,
  confirmFormerName?: boolean,
) {
  const nodes = sent.map(node => ({ ...node, dimensionId: labelAsDefined(ctx.workspace, node.dimensionId) }));
  const byId = new Map<string, z.output<typeof nodeSchema>>();
  for (const n of nodes) byId.set(nodeRowId(ctx.workspaceId, n.dimensionId, n.id), n);
  const entries = [...byId.entries()];
  const snaps = await Promise.all(entries.map(([id]) => tx.get(ctx.db.collection('dimensionNodes').doc(id))));
  entries.forEach(([, n], i) => {
    const aliases = aliasesAfterRename(snaps[i].data(), n, nodes.filter(other => other.dimensionId === n.dimensionId));
    if (aliases) n.aliases = aliases;
  });
  const cache: StockCache = {};
  for (let i = 0; i < entries.length; i++) {
    const [, n] = entries[i];
    const cur = snaps[i].data();
    assertNodeMayBeSaved(cur, ctx.workspaceId, createOnly);
    await checkConsignee(ctx, tx, n.dimensionId, n.id, cur, n.consignment ?? null, n.status, cache);
  }
  refuseFormerNameImpact(await formerNameMoveImpact(ctx.db, ctx.workspaceId, ctx.workspace, nodes as unknown as DimensionNode[], tx), confirmFormerName);
  await keepLabelNames(ctx.db, tx, ctx.workspaceId, nodes as unknown as DimensionNode[]);
  const now = new Date().toISOString();
  for (const [id, n] of entries) {
    const { updatedAt: _u, ...rest } = n;
    tx.set(ctx.db.collection('dimensionNodes').doc(id), { ...rest, workspaceId: ctx.workspaceId, updatedAt: now });
  }
}

export const dimensionNodeCommand: CommandDefinition<typeof dimensionNodeInput, NodeResult> = {
  name: 'workspace.dimensionnode', apiKeyScope: 'write:workspaces',
  input: dimensionNodeInput,
  roles: NODE_ROLES,
  async handler(ctx: CommandContext, tx, input: NodeInput) {
    if (input.node) {
      await saveNodeBatch(ctx, tx, [input.node], input.createOnly, input.confirmFormerName);
      return { id: input.node.id, dimensionId: labelAsDefined(ctx.workspace, input.node.dimensionId), status: input.node.status };
    }
    const dimensionId = labelAsDefined(ctx.workspace, input.dimensionId!);
    const rowId = nodeRowId(ctx.workspaceId, dimensionId, input.nodeId!);
    const ref = ctx.db.collection('dimensionNodes').doc(rowId);
    const snapshot = await tx.get(ref);
    const current = snapshot.data();
    if (!snapshot.exists || current?.workspaceId !== ctx.workspaceId) {
      throw Object.assign(new HttpError('This label is not in the selected workspace.', 404), { code: 'NOT_FOUND' });
    }
    const { updatedAt: _sentAt, ...named } = input.fields || {};
    const aliases = aliasesAfterRename(current, { ...named, id: input.nodeId });
    const patch = Object.fromEntries(Object.entries({ ...named, ...(aliases ? { aliases } : {}) }).filter(([, value]) => value !== undefined));
    if (Object.keys(patch).length === 0) return { id: input.nodeId!, dimensionId };
    await checkConsignee(ctx, tx, dimensionId, input.nodeId!, current, input.fields?.consignment, input.fields?.status);
    refuseFormerNameImpact(await formerNameMoveImpact(ctx.db, ctx.workspaceId, ctx.workspace, [{ ...current, ...patch } as unknown as DimensionNode], tx), input.confirmFormerName);
    await keepLabelNames(ctx.db, tx, ctx.workspaceId, [{ ...current, ...patch } as unknown as DimensionNode]);
    tx.update(ref, { ...patch, updatedAt: new Date().toISOString() });
    return { id: input.nodeId!, dimensionId, status: patch.status as string | undefined };
  },
  async preview(ctx: CommandContext, input: NodeInput) {
    if (input.node) {
      const { id, description } = input.node, dimensionId = labelAsDefined(ctx.workspace, input.node.dimensionId);
      const existing = await ctx.db.collection('dimensionNodes').doc(nodeRowId(ctx.workspaceId, dimensionId, id)).get();
      assertNodeMayBeSaved(existing.data(), ctx.workspaceId, input.createOnly);
      const impact = await formerNameMoveImpact(ctx.db, ctx.workspaceId, ctx.workspace, [{ ...input.node, dimensionId } as unknown as DimensionNode]);
      return { title: `${input.createOnly ? 'Create' : 'Save'} the label ${id}`, lines: [dimensionId, description, ...(impact ? [formerNameWarningText(impact)] : [])] };
    }
    const snapshot = await ctx.db.collection('dimensionNodes').doc(nodeRowId(ctx.workspaceId, labelAsDefined(ctx.workspace, input.dimensionId!), input.nodeId!)).get();
    if (!snapshot.exists) throw new HttpError('This label is not in the selected workspace.', 404);
    const current = snapshot.data() as Record<string, unknown>;
    const { updatedAt: _sentAt, ...named } = input.fields || {};
    const patch = Object.fromEntries(Object.entries(named).filter(([, value]) => value !== undefined));
    const impact = await formerNameMoveImpact(ctx.db, ctx.workspaceId, ctx.workspace, [{ ...current, ...patch } as unknown as DimensionNode]);
    return { title: `Change the label ${input.nodeId}`, lines: [...Object.keys(input.fields || {}), ...(impact ? [formerNameWarningText(impact)] : [])] };
  },
  audit(_input: NodeInput, result: NodeResult) {
    return {
      action: 'DIMENSION_NODE_SAVED',
      entityType: 'dimensionNodes',
      entityId: `${result.dimensionId}/${result.id}`,
      description: `Saved the label ${result.id} on ${result.dimensionId}`,
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Save one value of a workspace label, or change its name, aliases, parent or status; do not use it to move or relabel transactions that already carry the value.',
    example: { node: { id: 'V12', dimensionId: 'vehicle', description: 'Delivery van 12' } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The value has no code or axis, or the change names fields the label does not have.', next: 'Send the whole value, or only the fields a label carries.' },
      { code: 'DUPLICATE_RECORD', when: 'The chosen code is already in use on a create-only request.', next: 'Reload the values or choose another code.' },
      { code: 'CONFIRM_REQUIRED', when: 'The saved value takes a former name of a company with a closed month, and confirmFormerName was not sent.', next: 'Show how many entries and which months change company, then send confirmFormerName: true when the person agrees.' },
      { code: 'NOT_FOUND', when: 'The value is not in the selected workspace.', next: 'Reload the labels and choose a value in this workspace.' },
      writerRoleRequired,
    ],
    next: [{ command: 'workspace.dimensionaxes', label: 'Manage the labels' }],
  },
};

export const dimensionAxesCommand: CommandDefinition<typeof dimensionAxesInput, AxesResult> = {
  name: 'workspace.dimensionaxes', apiKeyScope: 'write:workspaces',
  input: dimensionAxesInput,
  roles: AXIS_ROLES,
  async handler(ctx: CommandContext, tx, input: AxesInput) {
    const ids = input.dimensions.map(dimension => dimension.id);
    if (new Set(ids.map(labelKey)).size !== ids.length) {
      throw Object.assign(new HttpError('Each label can appear once.', 409), { code: 'CONFLICT' });
    }
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw Object.assign(new HttpError('This workspace is no longer open.', 404), { code: 'NOT_FOUND' });
    // a new label's id is in small letters, as entries keep it; one the books already have keeps the id its values stand under
    const had = new Map(definedLabels(snapshot.data()).map(id => [labelKey(id), id]));
    const named = input.dimensions.map(dimension => ({ ...dimension, id: had.get(labelKey(dimension.id)) ?? labelKey(dimension.id) }));
    const dimensions = mergeSavedList(input.opened, snapshot.data()?.dimensions, named);
    tx.update(ref, { dimensions });
    return { dimensions: dimensions.map(dimension => ({ id: dimension.id, name: dimension.name })) };
  },
  async preview(ctx: CommandContext, input: AxesInput) {
    const snapshot = await ctx.db.collection('workspaces').doc(ctx.workspaceId).get();
    if (!snapshot.exists) throw new HttpError('This workspace is no longer open.', 404);
    return { title: 'Save the workspace labels', lines: input.dimensions.map(dimension => `${dimension.id}: ${dimension.name}`) };
  },
  audit(_input: AxesInput, result: AxesResult) {
    return {
      action: 'DIMENSION_AXES_SAVED',
      entityType: 'workspaces',
      entityId: '', // filled by the runner from the workspace the command ran in
      description: `Saved ${result.dimensions.length} workspace label(s): ${result.dimensions.map(dimension => dimension.id).join(', ')}`,
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Replace the list of labels the workspace groups by (project, class, location, …); existing values and the transactions that carry them are untouched.',
    example: { dimensions: [{ id: 'brand', name: 'Brand' }, { id: 'class', name: 'Class' }] },
    refusals: [
      { code: 'CONFLICT', when: 'A label id appears twice in the list, or somebody saved one of these labels after `opened` was read.', next: 'Send one entry per label; read the labels again and send the change on top of them.' },
      workspaceClosed,
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or accountant.', next: 'Ask a workspace owner to grant an appropriate role.' },
    ],
    next: [{ command: 'workspace.dimensionnode', label: 'Add a value' }],
  },
};

/**
 * The one-off move of a legacy dimension tree off the workspace document.
 *
 * Older workspaces kept their whole label tree in a `dimensionNodes` array *on* the workspace row, which is how a
 * workspace document grows toward the size limit the collection split was meant to prevent. `useLedgerData` used to
 * do the move itself, in the background, with a `writeBatch` and an `updateDoc(deleteField())` from the browser: no
 * audit line, no role, and — the part that actually went wrong — no answer. A tab that crashed halfway left some
 * values in the collection and the rest on the workspace row, and the next load migrated them again.
 *
 * This is that move as a command, so the tree can be written once and the legacy field cleared in the same
 * transaction: either both halves happen or neither does. It refuses a node whose `dimensionId` is missing (the row
 * id is derived from it, so a nameless one would land somewhere no screen reads), and a batch larger than the
 * screen's own 450-row chunk — the caller sends the tree in pieces and the answer says how many were written.
 */
export const dimensionNodesMigrateInput = z.object({
  /** the legacy rows, exactly as they sat on the workspace document */
  nodes: z.array(nodeSchema).max(450),
  confirmFormerName: optionalBool,
  /**
   * Whether this call is the last of the tree, and may therefore clear the legacy field. A chunked caller sends
   * `false` for every chunk but the last: clearing on the first one would drop the rest of the tree if a later
   * chunk failed.
   */
  clearLegacy: optionalBool,
}).strict();

type MigrateInput = z.output<typeof dimensionNodesMigrateInput>;
export type DimensionNodesMigrateResult = { migrated: number; cleared: boolean };

export const dimensionNodesMigrateCommand: CommandDefinition<typeof dimensionNodesMigrateInput, DimensionNodesMigrateResult> = {
  name: 'workspace.dimensionnodesmigrate', apiKeyScope: 'write:workspaces',
  input: dimensionNodesMigrateInput,
  roles: NODE_ROLES,
  async handler(ctx: CommandContext, tx, input: MigrateInput) {
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) {
      throw Object.assign(new HttpError('This workspace is no longer open.', 404), { code: 'NOT_FOUND' });
    }
    await saveNodeBatch(ctx, tx, input.nodes, undefined, input.confirmFormerName);
    const cleared = input.clearLegacy !== false;
    if (cleared) tx.update(ref, { dimensionNodes: FieldValue.delete() });
    return { migrated: input.nodes.length, cleared };
  },
  async preview(ctx: CommandContext, input: MigrateInput) {
    const snapshot = await ctx.db.collection('workspaces').doc(ctx.workspaceId).get();
    if (!snapshot.exists) throw new HttpError('This workspace is no longer open.', 404);
    return {
      title: 'Move the label tree into its own collection',
      lines: [
        `${input.nodes.length} label(s)`,
        input.clearLegacy === false ? 'The legacy list stays until the last chunk' : 'The legacy list on the workspace row is cleared',
      ],
    };
  },
  audit(_input: MigrateInput, result: DimensionNodesMigrateResult) {
    return {
      action: 'DIMENSION_NODES_MIGRATED',
      entityType: 'workspaces',
      entityId: '',
      description: `Moved ${result.migrated} label(s) off the workspace document`,
      details: { migrated: result.migrated, cleared: result.cleared },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Move a legacy label tree off the workspace row and into the dimensionNodes collection, clearing the old field in the same transaction; do not use it to add a new value, which workspace.dimensionnode does.',
    example: { nodes: [{ id: 'n1', dimensionId: 'region', description: 'North' }] },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A label has no axis, or more than 450 arrive at once.', next: 'Send the tree in chunks of at most 450 labels, each with its axis.' },
      workspaceClosed,
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to run the move.' },
    ],
    next: [{ command: 'workspace.dimensionnode', label: 'Change a value' }],
  },
};

/**
 * Many values at once: the settings screen's own two writes.
 *
 * `DimensionsSettings` wrote the label tree with a `writeBatch` from the tab, twice — once when the person saved
 * their edits, and once when it backfilled values from the free-text paths on old transactions. A batch is atomic
 * inside one tab and nothing more: `uid` and the workspace were whatever the tab held, `updatedAt` was its clock, and
 * forty new values left no audit line at all.
 *
 * This is the same per-value write `workspace.dimensionnode` makes, for up to 450 values, in one transaction. It
 * deliberately does **not** touch the workspace's legacy `dimensionNodes` field — that is
 * `workspace.dimensionnodesmigrate`'s job, and a save must not look like a migration.
 */
export const dimensionNodesInput = z.object({
  nodes: z.array(nodeSchema).min(1).max(450),
  confirmFormerName: optionalBool,
}).strict();

type NodesInput = z.output<typeof dimensionNodesInput>;
export type DimensionNodesSaved = { saved: number; axes: string[] };

export const dimensionNodesCommand: CommandDefinition<typeof dimensionNodesInput, DimensionNodesSaved> = {
  name: 'workspace.dimensionnodes', apiKeyScope: 'write:workspaces',
  input: dimensionNodesInput,
  roles: NODE_ROLES,
  async handler(ctx: CommandContext, tx, input: NodesInput) {
    await saveNodeBatch(ctx, tx, input.nodes, undefined, input.confirmFormerName);
    const axes = [...new Set(input.nodes.map(node => node.dimensionId))];
    return { saved: input.nodes.length, axes };
  },
  async preview(ctx: CommandContext, input: NodesInput) {
    const impact = await formerNameMoveImpact(ctx.db, ctx.workspaceId, ctx.workspace, input.nodes as unknown as DimensionNode[]);
    return {
      title: `Save ${input.nodes.length} label value(s)`,
      lines: [
        ...[...new Set(input.nodes.map(node => node.dimensionId))].map(axis => `${axis}: ${input.nodes.filter(node => node.dimensionId === axis).length}`),
        ...(impact ? [formerNameWarningText(impact)] : []),
      ],
    };
  },
  audit(_input: NodesInput, result: DimensionNodesSaved) {
    return {
      action: 'DIMENSION_NODES_SAVED',
      entityType: 'dimensionNodes',
      entityId: result.axes.join(','),
      description: `Saved ${result.saved} label value(s)`,
      details: { saved: result.saved, axes: result.axes },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Save a batch of label values the workspace groups by (at most 450 at once); do not use it to move a legacy tree off the workspace row, which workspace.dimensionnodesmigrate does.',
    example: { nodes: [{ id: 'n1', dimensionId: 'client_job', description: 'Spring campaign' }] },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A value has no axis or no code, or more than 450 arrive at once.', next: 'Send at most 450 values, each with its axis and its code.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to save the values.' },
    ],
    next: [{ command: 'workspace.dimensionaxes', label: 'Change which labels the workspace groups by' }],
  },
};
