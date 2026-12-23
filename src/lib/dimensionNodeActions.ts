import { resolveDimensionLabel, setLineDimension, suggestNextDimensionNodeId, updateDimensionNodeDescription } from './dimensionUtils';
import { normalizeSearchText } from './textNormalization';
import type { DimensionDefinition, DimensionNode, Project, TransactionLine } from '../types';
import {
  norm,
  matchDimensionNode,
  normalizeDimensionInputToNodeId,
  deriveDimensionAxisId,
  defaultDimensionNodeAdapter,
  assertSameSession,
  mergeNodesIntoStore,
  toRemoteDimensionNode,
  tryCreateNode,
  type DimensionNodeActionAdapter,
} from './dimensionNodeCore';
import { recordWords } from '../locales/areas/record-words';
import { recordShared } from '../locales/areas/record-shared';

export {
  matchDimensionNode,
  normalizeDimensionInputToNodeId,
  deriveDimensionAxisId,
  defaultDimensionNodeAdapter,
  assertSameSession,
} from './dimensionNodeCore';
export type { DimensionActionSession, DimensionNodeActionAdapter } from './dimensionNodeCore';

const MAX_ID_COLLISION_RETRIES = 16;
const axisWriteQueues = new Map<string, Promise<unknown>>();

/**
 * Registers a new DimensionNode (or unarchives a matching archived node) immediately
 * from inside a transaction form or Settings, returning the persisted node.
 *
 * Uses create-only inserts with conflict-safe ID retry so stale caches or concurrent writers
 * never overwrite an existing label.
 */
export async function registerDimensionNodeInline(
  dimensionId: string,
  rawDescription: string,
  initialAliases: string[] = [],
  adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter,
  options?: { preserveArchived?: boolean },
): Promise<DimensionNode> {
  const description = rawDescription.trim();
  if (!description) throw new Error(recordWords.t('dimensionNodeActions.enterLabelName'));
  if (description.length > 200) throw new Error(recordWords.t('dimensionNodeActions.labelNameMustBe200'));
  const dimId = dimensionId.trim();
  if (!dimId) throw new Error(recordWords.t('dimensionNodeActions.chooseDimension'));

  const session = adapter.session();
  if (!session?.canWriteNodes) throw new Error(recordWords.t('dimensionNodeActions.yourWorkspaceRoleCannotCreate'));

  const workingNodes = [...adapter.getNodes()];
  const discoveredRemote: DimensionNode[] = [];
  const existing = matchDimensionNode(workingNodes, dimId, description);
  const cleanAliases = initialAliases.map(a => a.trim()).filter(Boolean);

  if (existing) {
    if (existing.status === 'archived' && !options?.preserveArchived) {
      const mergedAliases = cleanAliases.length > 0
        ? Array.from(new Set([...(existing.aliases || []), ...cleanAliases]))
        : existing.aliases;
      const reactivated: DimensionNode = {
        ...existing,
        ...(mergedAliases ? { aliases: mergedAliases } : {}),
        status: 'active',
      };
      await adapter.updateNode(session.workspaceId, existing.dimensionId, existing.id, {
        status: 'active',
        ...(mergedAliases ? { aliases: mergedAliases } : {}),
        updatedAt: new Date().toISOString(),
      });
      assertSameSession(adapter, session);
      mergeNodesIntoStore(adapter, [], reactivated);
      return reactivated;
    }
    return existing;
  }

  for (let attemptIdx = 0; attemptIdx <= MAX_ID_COLLISION_RETRIES; attemptIdx++) {
    const candidateId =
      attemptIdx < MAX_ID_COLLISION_RETRIES
        ? suggestNextDimensionNodeId(dimId, workingNodes)
        : `${(dimId.replace(/[^a-z0-9]/gi, '').slice(0, 4) || 'N').toUpperCase()}-${crypto.randomUUID().slice(0, 8)}`;

    const newNode: DimensionNode = {
      id: candidateId,
      dimensionId: dimId,
      description,
      ...(cleanAliases.length > 0 ? { aliases: cleanAliases } : {}),
      status: 'active',
      createdAt: new Date().toISOString(),
    };

    const outcome = await tryCreateNode(adapter, session.workspaceId, newNode);
    assertSameSession(adapter, session);

    if (outcome === 'created') {
      mergeNodesIntoStore(adapter, discoveredRemote, newNode);
      return newNode;
    }

    const remoteRaw = await adapter.readNode(session.workspaceId, dimId, candidateId);
    assertSameSession(adapter, session);
    const remoteNode = toRemoteDimensionNode(remoteRaw, dimId, candidateId);
    if (remoteNode) {
      discoveredRemote.push(remoteNode);
      workingNodes.push(remoteNode);
      const matchesDescOrAlias = norm(remoteNode.description) === norm(description)
        || Boolean(remoteNode.aliases?.some(a => norm(a) === norm(description)));
      if (matchesDescOrAlias && (options?.preserveArchived || remoteNode.status !== 'archived')) {
        mergeNodesIntoStore(adapter, discoveredRemote);
        return remoteNode;
      }
    } else {
      workingNodes.push({ id: candidateId, dimensionId: dimId, description: `__reserved_${candidateId}__`, status: 'active' });
    }
  }

  throw new Error(recordWords.t('dimensionNodeActions.couldNotAllocateUniqueLabel'));
}

/**
 * Renames an existing DimensionNode from inside a transaction form or Settings,
 * checking for concurrent edits and preserving the old description in `aliases`.
 */
export async function renameDimensionNodeInline(
  dimensionId: string,
  nodeId: string,
  previousDescription: string,
  nextDescription: string,
  adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter,
): Promise<DimensionNode> {
  const description = nextDescription.trim();
  if (!description) throw new Error(recordWords.t('dimensionNodeActions.labelNameRequired'));
  if (description.length > 200) throw new Error(recordWords.t('dimensionNodeActions.labelNameMustBe200'));

  const session = adapter.session();
  if (!session?.canWriteNodes) throw new Error(recordWords.t('dimensionNodeActions.yourWorkspaceRoleCannotRename'));

  const currentNodes = adapter.getNodes();
  const duplicate = currentNodes.find(
    n =>
      norm(n.dimensionId) === norm(dimensionId) &&
      n.id !== nodeId &&
      n.status !== 'archived' &&
      norm(n.description) === norm(description),
  );
  if (duplicate) {
    throw new Error(recordShared.t('dimensionNodeActions.anotherLabelAlreadyUses', { id: duplicate.id, description }));
  }

  const remote = await adapter.readNode(session.workspaceId, dimensionId, nodeId);
  const checked = assertSameSession(adapter, session);
  if (!checked.canWriteNodes) throw new Error(recordWords.t('dimensionNodeActions.yourWorkspaceRoleCannotRename'));

  if (
    remote &&
    typeof remote.description === 'string' &&
    remote.description.trim() !== previousDescription.trim()
  ) {
    throw new Error(recordWords.t('dimensionNodeActions.labelWasChangedAnotherTab'));
  }

  const latestNodes = adapter.getNodes();
  const concurrentDuplicate = latestNodes.find(
    n =>
      norm(n.dimensionId) === norm(dimensionId) &&
      n.id !== nodeId &&
      n.status !== 'archived' &&
      norm(n.description) === norm(description),
  );
  if (concurrentDuplicate) {
    throw new Error(recordShared.t('dimensionNodeActions.anotherLabelAlreadyUses', { id: concurrentDuplicate.id, description }));
  }

  const remoteAliases = Array.isArray(remote?.aliases)
    ? remote.aliases.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
    : [];
  const mergeNodeAliases = (local?: readonly string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const alias of [...remoteAliases, ...(local || [])]) {
      const k = norm(alias);
      if (k && !seen.has(k)) { seen.add(k); out.push(alias); }
    }
    return out;
  };
  const hasCached = latestNodes.some(n => n.id === nodeId && norm(n.dimensionId) === norm(dimensionId));
  const baseNodes = hasCached
    ? latestNodes.map(n =>
        n.id === nodeId && norm(n.dimensionId) === norm(dimensionId)
          ? { ...n, aliases: mergeNodeAliases(n.aliases) }
          : n,
      )
    : [
        ...latestNodes,
        { id: nodeId, dimensionId, description: previousDescription.trim(), aliases: mergeNodeAliases(), status: 'active' as const },
      ];

  if (norm(previousDescription) === norm(description) && previousDescription.trim() === description) {
    const unchanged = baseNodes.find(n => n.id === nodeId && norm(n.dimensionId) === norm(dimensionId))!;
    return unchanged;
  }

  const updatedList = updateDimensionNodeDescription(baseNodes, nodeId, dimensionId, description);
  const updatedNode = updatedList.find(n => n.id === nodeId && norm(n.dimensionId) === norm(dimensionId));
  if (!updatedNode) throw new Error(recordWords.t('dimensionNodeActions.labelCouldNotBeFound'));

  await adapter.updateNode(session.workspaceId, dimensionId, nodeId, {
    description: updatedNode.description,
    aliases: updatedNode.aliases || [],
    updatedAt: new Date().toISOString(),
  });
  assertSameSession(adapter, session);
  mergeNodesIntoStore(adapter, [], updatedNode);
  return updatedNode;
}

/**
 * Archives or reactivates a DimensionNode immediately and syncs the store.
 */
export async function setDimensionNodeStatusInline(
  dimensionId: string,
  nodeId: string,
  status: 'active' | 'archived',
  adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter,
): Promise<void> {
  const session = adapter.session();
  if (!session?.canWriteNodes) throw new Error(recordWords.t('dimensionNodeActions.yourWorkspaceRoleCannotUpdate'));

  await adapter.updateNode(session.workspaceId, dimensionId, nodeId, {
    status,
    updatedAt: new Date().toISOString(),
  });
  assertSameSession(adapter, session);

  adapter.setNodes(
    adapter.getNodes().map(n =>
      n.id === nodeId && norm(n.dimensionId) === norm(dimensionId) ? { ...n, status } : n,
    ),
  );
}

/**
 * Updates a node's aliases immediately and syncs the store.
 */
export async function setDimensionNodeAliasesInline(
  dimensionId: string,
  nodeId: string,
  aliases: string[],
  adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter,
): Promise<void> {
  const session = adapter.session();
  if (!session?.canWriteNodes) throw new Error(recordWords.t('dimensionNodeActions.yourWorkspaceRoleCannotEdit'));
  const clean = aliases.map(a => a.trim()).filter(Boolean);

  await adapter.updateNode(session.workspaceId, dimensionId, nodeId, {
    aliases: clean,
    updatedAt: new Date().toISOString(),
  });
  assertSameSession(adapter, session);

  adapter.setNodes(
    adapter.getNodes().map(n =>
      n.id === nodeId && norm(n.dimensionId) === norm(dimensionId) ? { ...n, aliases: clean } : n,
    ),
  );
}

/**
 * Adds a new DimensionDefinition axis to the current workspace immediately (owners and accountants).
 */
export async function addDimensionAxisInline(
  rawDisplayName: string,
  explicitKey?: string,
  adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter,
): Promise<DimensionDefinition> {
  const name = rawDisplayName.trim();
  if (!name) throw new Error(recordWords.t('dimensionNodeActions.enterNameNewDimension'));
  if (name.length > 80) throw new Error(recordWords.t('dimensionNodeActions.dimensionNameMustBe80'));

  const session = adapter.session();
  if (!session?.canManageAxes) {
    throw new Error(recordWords.t('dimensionNodeActions.onlyWorkspaceOwnersAccountantsCan'));
  }

  const prevTask = axisWriteQueues.get(session.workspaceId) ?? Promise.resolve();
  const task = prevTask.catch(() => undefined).then(async () => {
    const remoteWs = await adapter.readWorkspace(session.workspaceId);
    const checked = assertSameSession(adapter, session);
    if (!checked.canManageAxes) {
      throw new Error(recordWords.t('dimensionNodeActions.onlyWorkspaceOwnersAccountantsCan'));
    }

    const localDims = adapter.getWorkspaceDimensions();
    const remoteDims = remoteWs?.dimensions && Array.isArray(remoteWs.dimensions) ? remoteWs.dimensions : [];
    const baseDimensions = remoteDims.length >= localDims.length && remoteDims.length > 0 ? remoteDims : localDims;

    if (baseDimensions.some(d => norm(d.name) === norm(name))) {
      throw new Error(recordShared.t('dimensionNodeActions.dimensionNamedAlreadyExists', { name }));
    }

    const id = deriveDimensionAxisId(name, baseDimensions, explicitKey);
    const newAxis: DimensionDefinition = { id, name, sortOrder: baseDimensions.length };
    const nextDimensions = [...baseDimensions, newAxis];

    await adapter.updateWorkspace(session.workspaceId, nextDimensions);
    assertSameSession(adapter, session);
    adapter.setWorkspaceDimensions(session.workspaceId, nextDimensions);
    return newAxis;
  });
  axisWriteQueues.set(session.workspaceId, task);
  try {
    return await task;
  } finally {
    if (axisWriteQueues.get(session.workspaceId) === task) axisWriteQueues.delete(session.workspaceId);
  }
}

/**
 * Resolves one or more project input candidates (project ID, project name, or `DimensionNode` ID)
 * back to a real workspace `Project.id` when a matching project exists, preserving legacy
 * `line.project === project.id` linkage for the Projects and ProjectPipeline screens.
 */
export function resolveWorkspaceProjectId(
  candidates: readonly (string | undefined)[],
  projects: readonly Pick<Project, 'id' | 'name'>[] | undefined,
  nodes?: readonly DimensionNode[],
): string | undefined {
  if (!projects || projects.length === 0) return undefined;
  for (const raw of candidates) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed || trimmed === 'Unassigned') continue;
    const byId = projects.find(p => p.id === trimmed);
    if (byId) return byId.id;
    const key = normalizeSearchText(trimmed).trim();
    if (key) {
      const byName = projects.find(p => normalizeSearchText(p.name).trim() === key);
      if (byName) return byName.id;
    }
    if (nodes && nodes.length > 0) {
      const label = resolveDimensionLabel([...nodes], 'project', trimmed);
      const labelKey = normalizeSearchText(label).trim();
      if (label && label !== trimmed) {
        const byNodeLabel = projects.find(
          p => p.id === label || (labelKey !== '' && normalizeSearchText(p.name).trim() === labelKey),
        );
        if (byNodeLabel) return byNodeLabel.id;
      }
    }
  }
  return undefined;
}

/**
 * Builds a minimal `Partial<TransactionLine>` patch for a single dimension edit without copying
 * unrelated line fields (such as `quantity` or `unitPriceCents`), while keeping `line.project`
 * bound to a real workspace `Project.id` whenever a workspace project matches.
 */
export function buildTransactionLineDimensionPatch(
  line: TransactionLine,
  dimensionId: string,
  value: string,
  nodes?: DimensionNode[],
  projects?: readonly Pick<Project, 'id' | 'name'>[],
): Partial<TransactionLine> {
  const normDim = norm(dimensionId);
  const updated = setLineDimension(line, dimensionId, value, nodes);
  const patch: Partial<TransactionLine> = {
    dimensions: updated.dimensions,
  };
  if (normDim === 'class') patch.class = updated.class;
  else if (normDim === 'location') patch.location = updated.location;
  else if (normDim === 'department') patch.department = updated.department;
  else if (normDim === 'category') patch.category = updated.category;
  else if (normDim === 'project') {
    if (!value.trim() || value === 'Unassigned') {
      patch.project = updated.project;
    } else {
      const previousValue = line.dimensions?.project
        || projects?.find(project => project.id === line.project)?.name
        || line.project;
      const previousNode = matchDimensionNode(nodes, 'project', previousValue);
      const nextNode = matchDimensionNode(nodes, 'project', value);
      // A rename keeps node identity even when legacy values store descriptions or aliases.
      const sameNode = previousNode !== undefined && previousNode.id === nextNode?.id;
      const matchedProjectId = resolveWorkspaceProjectId(
        [value, updated.project, updated.dimensions?.project, sameNode ? line.project : undefined],
        projects,
        nodes,
      );
      patch.project = matchedProjectId ?? updated.project;
    }
  }
  return patch;
}

/**
 * Pure synchronous normalization of a `dimensions` map: converts any typed description or alias
 * of an existing `DimensionNode` into its canonical `node.id` while leaving `undefined` as `undefined`.
 */
export function normalizeDimensionsMap(
  rawDimensions: Record<string, string> | undefined,
  nodes: DimensionNode[],
): Record<string, string> | undefined {
  if (!rawDimensions) return undefined;
  let changed = false;
  const next: Record<string, string> = {};
  for (const [axisId, rawValue] of Object.entries(rawDimensions)) {
    if (!rawValue) {
      next[axisId] = rawValue;
      continue;
    }
    const resolved = normalizeDimensionInputToNodeId(nodes, axisId, rawValue);
    next[axisId] = resolved;
    if (resolved !== rawValue) changed = true;
  }
  return changed ? next : rawDimensions;
}

/**
 * Ensures every non-empty, non-`category` label in a `dimensions` map is backed by a `DimensionNode`
 * in the workspace (creating new root nodes when the user has `bookkeeper+` permissions) and rewrites
 * the map to store canonical `node.id` values while preserving hierarchical slash suffixes intact.
 *
 * Makes zero network calls when `rawDimensions` is empty or all values already match existing nodes.
 */
export async function ensureDimensionNodesInMap(
  rawDimensions: Record<string, string> | undefined,
  adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter,
): Promise<Record<string, string> | undefined> {
  if (!rawDimensions) return undefined;
  const entries = Object.entries(rawDimensions);
  if (entries.length === 0) return rawDimensions;

  const session = adapter.session();
  let changed = false;
  const next: Record<string, string> = {};

  for (const [axisId, rawValue] of entries) {
    const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
    if (!trimmed || trimmed === 'Unassigned') {
      next[axisId] = rawValue;
      continue;
    }
    if (norm(axisId) === 'category') {
      const resolved = normalizeDimensionInputToNodeId(adapter.getNodes(), axisId, trimmed);
      next[axisId] = resolved;
      if (resolved !== rawValue) changed = true;
      continue;
    }

    const resolveSingle = async (token: string): Promise<string> => {
      const cleanToken = token.trim();
      if (!cleanToken || cleanToken === 'Unassigned') return token;
      const existing = matchDimensionNode(adapter.getNodes(), axisId, cleanToken);
      if (existing) return existing.id;
      if (session) {
        const candidates = cleanToken.toUpperCase() === cleanToken ? [cleanToken] : [cleanToken, cleanToken.toUpperCase()];
        for (const candidateId of candidates) {
          const remoteRaw = await adapter.readNode(session.workspaceId, axisId, candidateId);
          assertSameSession(adapter, session);
          const remoteNode = toRemoteDimensionNode(remoteRaw, axisId, candidateId);
          if (remoteNode) {
            mergeNodesIntoStore(adapter, [remoteNode]);
            return remoteNode.id;
          }
        }
      }
      if (session?.canWriteNodes) {
        const created = await registerDimensionNodeInline(axisId, cleanToken, [], adapter, { preserveArchived: true });
        return created.id;
      }
      return cleanToken;
    };

    let joined: string;
    const wholeMatch = matchDimensionNode(adapter.getNodes(), axisId, trimmed);
    if (wholeMatch) {
      joined = wholeMatch.id;
    } else if (trimmed.includes('/')) {
      const [head, ...tail] = trimmed.split('/');
      const resolvedHead = head.trim() ? await resolveSingle(head) : head;
      joined = [resolvedHead, ...tail].join('/');
    } else {
      joined = await resolveSingle(trimmed);
    }

    next[axisId] = joined;
    if (joined !== rawValue) changed = true;
  }

  return changed ? next : rawDimensions;
}

/**
 * Ensures header and line-level dimension labels on an invoice draft are registered sequentially
 * so multi-line saves never allocate colliding node IDs.
 */
export async function ensureInvoiceDimensionNodes<
  T extends { dimensions?: Record<string, string>; items?: Array<{ dimensions?: Record<string, string> }> },
>(invoice: T, adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter): Promise<T> {
  const dimensions = await ensureDimensionNodesInMap(invoice.dimensions, adapter);
  let itemsChanged = false;
  let items = invoice.items;
  if (invoice.items) {
    const out: typeof invoice.items = [];
    for (const item of invoice.items) {
      const nextDims = await ensureDimensionNodesInMap(item.dimensions, adapter);
      if (nextDims !== item.dimensions) {
        itemsChanged = true;
        out.push({ ...item, dimensions: nextDims });
      } else {
        out.push(item);
      }
    }
    items = out;
  }
  if (dimensions === invoice.dimensions && !itemsChanged) return invoice;
  return {
    ...invoice,
    ...(dimensions !== invoice.dimensions ? { dimensions } : {}),
    ...(itemsChanged ? { items } : {}),
  };
}

/** Ensures header and split-level dimension labels on a bill draft are registered sequentially. */
export async function ensureBillDimensionNodes<
  T extends { dimensions?: Record<string, string>; splits?: Array<{ dimensions?: Record<string, string> }> },
>(bill: T, adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter): Promise<T> {
  const dimensions = await ensureDimensionNodesInMap(bill.dimensions, adapter);
  let splitsChanged = false;
  let splits = bill.splits;
  if (bill.splits) {
    const out: typeof bill.splits = [];
    for (const split of bill.splits) {
      const nextDims = await ensureDimensionNodesInMap(split.dimensions, adapter);
      if (nextDims !== split.dimensions) { splitsChanged = true; out.push({ ...split, dimensions: nextDims }); }
      else out.push(split);
    }
    splits = out;
  }
  if (dimensions === bill.dimensions && !splitsChanged) return bill;
  return { ...bill, ...(dimensions !== bill.dimensions ? { dimensions } : {}), ...(splitsChanged ? { splits } : {}) };
}

/** Ensures header, line-level, and split-allocation dimension labels on transaction updates are registered sequentially. */
export async function ensureTransactionDimensionNodes<
  L extends { dimensions?: Record<string, string>; splitAllocations?: Array<{ dimensions: Record<string, string>; weight: number }> },
  T extends { dimensions?: Record<string, string>; lines?: L[] },
>(tx: T, adapter: DimensionNodeActionAdapter = defaultDimensionNodeAdapter): Promise<T> {
  const dimensions = await ensureDimensionNodesInMap(tx.dimensions, adapter);
  let linesChanged = false;
  let lines = tx.lines;
  if (tx.lines) {
    const outLines: L[] = [];
    for (const line of tx.lines) {
      const nextDims = await ensureDimensionNodesInMap(line.dimensions, adapter);
      let allocsChanged = false;
      let nextAllocs = line.splitAllocations;
      if (line.splitAllocations) {
        const outAllocs: NonNullable<L['splitAllocations']> = [];
        for (const alloc of line.splitAllocations) {
          const ad = (await ensureDimensionNodesInMap(alloc.dimensions, adapter)) || alloc.dimensions;
          if (ad !== alloc.dimensions) { allocsChanged = true; outAllocs.push({ ...alloc, dimensions: ad }); }
          else outAllocs.push(alloc);
        }
        nextAllocs = outAllocs;
      }
      if (nextDims !== line.dimensions || allocsChanged) {
        linesChanged = true;
        outLines.push({ ...line, ...(nextDims !== line.dimensions ? { dimensions: nextDims } : {}), ...(allocsChanged ? { splitAllocations: nextAllocs } : {}) });
      } else outLines.push(line);
    }
    lines = outLines;
  }
  if (dimensions === tx.dimensions && !linesChanged) return tx;
  return { ...tx, ...(dimensions !== tx.dimensions ? { dimensions } : {}), ...(linesChanged ? { lines } : {}) };
}

