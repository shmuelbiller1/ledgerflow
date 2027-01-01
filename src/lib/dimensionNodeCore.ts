import { workspaceActor } from './guestActor';
import { guestSession, guestRows, writeGuestBatch } from './db/guestDatabase';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { doc, getDoc } from './db/firestore';
import { localSet, localUpdate } from './db/localStore';
import { runLabelCommand, runNamedCommand } from './commandByName';
import { ServerCommandError } from './runCommand';
import { db } from '../firebase';
import { DEFAULT_WORKSPACE_DIMENSIONS } from './dimensionUtils';
import type { DimensionDefinition, DimensionNode } from '../types';
import { workspaceRole } from '../areas/platform/domain/workspaceMembership';
import { trimChar } from './textShape';
import { shellWords } from '../locales/areas/shell-words';
import { recordShared } from '../locales/areas/record-shared';

/** Normalizes text for case-insensitive Unicode comparisons. */
export const norm = (value: string) => value.normalize('NFC').toLowerCase().trim();

/** Matches a typed or stored dimension value against registered DimensionNodes by ID, description, or alias. */
export function matchDimensionNode(
  nodes: readonly DimensionNode[] | undefined,
  dimensionId: string,
  rawValue: string | undefined,
): DimensionNode | undefined {
  if (!rawValue || !nodes || nodes.length === 0) return undefined;
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed === 'Unassigned') return undefined;
  const targetDim = norm(dimensionId);
  const targetVal = norm(trimmed);
  const exactId = nodes.find(n => norm(n.dimensionId) === targetDim && norm(n.id) === targetVal);
  if (exactId) return exactId;
  const exactDesc = nodes.find(n => norm(n.dimensionId) === targetDim && norm(n.description) === targetVal);
  if (exactDesc) return exactDesc;
  return nodes.find(n => norm(n.dimensionId) === targetDim && n.aliases?.some(alias => norm(alias) === targetVal));
}

/** Resolves a user-entered value to a registered stable node ID while keeping hierarchical slash suffixes intact. */
export function normalizeDimensionInputToNodeId(
  nodes: readonly DimensionNode[] | undefined,
  dimensionId: string,
  rawValue: string,
): string {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed === 'Unassigned' || !nodes || nodes.length === 0) return trimmed;
  const matched = matchDimensionNode(nodes, dimensionId, trimmed);
  if (matched) return matched.id;
  if (trimmed.includes('/')) {
    const [head, ...tail] = trimmed.split('/');
    const headNode = matchDimensionNode(nodes, dimensionId, head);
    if (headNode) return [headNode.id, ...tail].join('/');
  }
  return trimmed;
}

/** Derives a clean, unique immutable axis ID from a display name (supporting non-ASCII / Hebrew names). */
export function deriveDimensionAxisId(
  displayName: string,
  existingDimensions: readonly DimensionDefinition[],
  explicitKey?: string,
): string {
  const existingIds = new Set(existingDimensions.map(d => d.id.toLowerCase()));
  if (explicitKey !== undefined && explicitKey.trim() !== '') {
    const cleaned = explicitKey.toLowerCase().trim().replace(/[^a-z0-9_-]/g, '');
    if (!cleaned) throw new Error(shellWords.t('dimensionNodeCore.dimensionKeyMustContainLetters'));
    if (existingIds.has(cleaned)) throw new Error(recordShared.t('dimensionNodeCore.dimensionAxisAlreadyExists', { cleaned }));
    return cleaned;
  }
  const slug = trimChar(displayName.normalize('NFKD').toLowerCase().trim().replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, ''), '_');
  const base = slug || 'dim';
  if (slug && !existingIds.has(base)) return base;

  let index = 1;
  while (existingIds.has(`${base}_${index}`)) index++;
  return `${base}_${index}`;
}

export interface DimensionActionSession {
  sampleSession?: object;
  uid: string;
  workspaceId: string;
  canWriteNodes: boolean;
  canManageAxes: boolean;
}

export interface DimensionNodeActionAdapter {
  session(): DimensionActionSession | null;
  getNodes(): DimensionNode[];
  setNodes(nodes: DimensionNode[]): void;
  getWorkspaceDimensions(): DimensionDefinition[];
  setWorkspaceDimensions(workspaceId: string, dimensions: DimensionDefinition[]): void;
  writeNode(workspaceId: string, node: DimensionNode): Promise<void>;
  createOnlyNode?(workspaceId: string, node: DimensionNode): Promise<'created' | 'conflict'>;
  readNode(workspaceId: string, dimensionId: string, nodeId: string): Promise<Record<string, unknown> | undefined>;
  updateNode(workspaceId: string, dimensionId: string, nodeId: string, fields: Record<string, unknown>): Promise<void>;
  readWorkspace(workspaceId: string): Promise<{ dimensions?: DimensionDefinition[] } | undefined>;
  updateWorkspace(workspaceId: string, dimensions: DimensionDefinition[], opened?: DimensionDefinition[]): Promise<void>;
}

const nodeDocId = (workspaceId: string, dimensionId: string, nodeId: string) =>
  `${workspaceId}_${dimensionId}_${nodeId}`;

export const defaultDimensionNodeAdapter: DimensionNodeActionAdapter = {
  session: () => {
    const auth = useAuthStore.getState();
    const workspace = auth.getCurrentWorkspace();
    const actor = workspaceActor(auth);
    if (!actor || !workspace || workspace.id !== auth.currentWorkspaceId) return null;
    const role = workspaceRole(workspace, actor.uid);
    return {
      uid: actor.uid,
      ...(guestSession() ? { sampleSession: guestSession()! } : {}),
      workspaceId: workspace.id,
      canWriteNodes: role === 'owner' || role === 'accountant' || role === 'bookkeeper',
      canManageAxes: role === 'owner' || role === 'accountant',
    };
  },
  getNodes: () => useLedgerStore.getState().dimensionNodes || [],
  setNodes: nodes => useLedgerStore.getState().setDimensionNodes(nodes),
  getWorkspaceDimensions: () =>
    useAuthStore.getState().getCurrentWorkspace()?.dimensions || DEFAULT_WORKSPACE_DIMENSIONS,
  setWorkspaceDimensions: (workspaceId, dimensions) => {
    useAuthStore.setState(state => ({
      workspaces: state.workspaces.map(w => (w.id === workspaceId ? { ...w, dimensions } : w)),
    }));
  },
  writeNode: async (workspaceId, node) => {
    if (guestSession()) {
      await localSet('dimensionNodes', nodeDocId(workspaceId, node.dimensionId, node.id), { ...node, workspaceId });
      return;
    }
    await runLabelCommand('workspace.dimensionnode', { node }, { workspaceId });
  },
  createOnlyNode: async (workspaceId, node) => {
    if (!db) return 'created';
    const rowId = nodeDocId(workspaceId, node.dimensionId, node.id);
    const sampleSession = guestSession();
    if (sampleSession) {
      if (guestRows('dimensionNodes').some(row => row.id === rowId)) return 'conflict';
      writeGuestBatch([{ op: 'set', table: 'dimensionNodes', id: rowId, data: { ...node, workspaceId } }], sampleSession);
      return 'created';
    }
    try {
      await runLabelCommand('workspace.dimensionnode', { node, createOnly: true }, { workspaceId });
      return 'created';
    } catch (error) {
      if (error instanceof ServerCommandError && error.status === 409 && (error.body as { code?: string } | undefined)?.code === 'DUPLICATE_RECORD') return 'conflict';
      throw error;
    }
  },
  readNode: async (workspaceId, dimensionId, nodeId) => {
    if (!db) return undefined;
    const snap = await getDoc(doc(db, 'dimensionNodes', nodeDocId(workspaceId, dimensionId, nodeId)));
    return snap.exists() ? (snap.data() as Record<string, unknown>) : undefined;
  },
  updateNode: async (workspaceId, dimensionId, nodeId, fields) => {
    if (guestSession()) {
      await localUpdate('dimensionNodes', nodeDocId(workspaceId, dimensionId, nodeId), fields);
      return;
    }
    const { updatedAt: _sentAt, ...named } = fields;
    await runLabelCommand('workspace.dimensionnode', { dimensionId, nodeId, fields: named }, { workspaceId });
  },
  readWorkspace: async workspaceId => {
    if (!db) return undefined;
    const snap = await getDoc(doc(db, 'workspaces', workspaceId));
    return snap.exists() ? (snap.data() as { dimensions?: DimensionDefinition[] }) : undefined;
  },
  updateWorkspace: async (workspaceId, dimensions, opened) => {
    if (guestSession()) {
      await localUpdate('workspaces', workspaceId, { dimensions });
      return;
    }
    await runNamedCommand('workspace.dimensionaxes', { dimensions, ...(opened ? { opened } : {}) }, { workspaceId });
  },
};

/** Verifies the signed-in user and active workspace have not changed while an async write was in flight. */
export function assertSameSession(adapter: DimensionNodeActionAdapter, initial: DimensionActionSession) {
  const current = adapter.session();
  if (!current || current.uid !== initial.uid || current.workspaceId !== initial.workspaceId || current.sampleSession !== initial.sampleSession) {
    throw new Error(shellWords.t('dimensionNodeCore.workspaceSignedUserChangedBefore'));
  }
  return current;
}

/** Merges newly discovered remote nodes and a freshly created node into the adapter's node list without overwriting unrelated nodes. */
export function mergeNodesIntoStore(
  adapter: DimensionNodeActionAdapter,
  discovered: readonly DimensionNode[],
  created?: DimensionNode,
): void {
  const merged = [...adapter.getNodes()];
  const upsertLocal = (item: DimensionNode) => {
    const idx = merged.findIndex(
      n => norm(n.id) === norm(item.id) && norm(n.dimensionId) === norm(item.dimensionId),
    );
    if (idx === -1) merged.push(item);
    else merged[idx] = item;
  };
  for (const remote of discovered) upsertLocal(remote);
  if (created) upsertLocal(created);
  adapter.setNodes(merged);
}

/** Converts a raw remote document into a typed DimensionNode when valid. */
export function toRemoteDimensionNode(
  raw: Record<string, unknown> | undefined,
  fallbackDimensionId: string,
  fallbackId: string,
): DimensionNode | undefined {
  if (!raw || typeof raw.description !== 'string') return undefined;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : fallbackId,
    dimensionId: typeof raw.dimensionId === 'string' && raw.dimensionId ? raw.dimensionId : fallbackDimensionId,
    description: raw.description,
    ...(Array.isArray(raw.aliases) ? { aliases: raw.aliases.filter((a): a is string => typeof a === 'string') } : {}),
    status: raw.status === 'archived' ? 'archived' : 'active',
    ...(typeof raw.parentId === 'string' && raw.parentId ? { parentId: raw.parentId } : {}),
    ...(typeof raw.defaultCurrency === 'string' && raw.defaultCurrency ? { defaultCurrency: raw.defaultCurrency } : {}),
    ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
  };
}

/** Attempts a create-only write, falling back to a read-before-write check for custom test adapters. */
export async function tryCreateNode(
  adapter: DimensionNodeActionAdapter,
  workspaceId: string,
  node: DimensionNode,
): Promise<'created' | 'conflict'> {
  if (adapter.createOnlyNode) {
    return adapter.createOnlyNode(workspaceId, node);
  }
  const existing = await adapter.readNode(workspaceId, node.dimensionId, node.id);
  if (existing) return 'conflict';
  await adapter.writeNode(workspaceId, node);
  return 'created';
}
