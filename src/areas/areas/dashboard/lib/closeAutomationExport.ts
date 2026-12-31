/**
 * #1319: measure month-end close automation from a real workspace export/backup JSON.
 *
 * Accepted shapes (all from the server's own backup/export or a read-only authorized copy):
 * - one workspace backup: `{ "schemaVersion": 1, "workspace": { "id": "ws_...", "name": "..." },
 *   "bankLines": [...], "transactions": [...] }`
 * - one workspace object: `{ "workspaceId": "ws_...", "workspaceName": "...", "bankLines": [...], "transactions": [...] }`
 * - several workspaces: `{ "workspaces": [ <workspace backup or workspace object>, ... ] }` or an array.
 *
 * The arithmetic is the same `measureCloseAutomationWorkspace` + `aggregateCloseAutomation` pair used
 * by the database service. No percentage is guessed: zero bank-feed lines yields a null rate.
 */
import type { Transaction } from '../types';
import {
  aggregateCloseAutomation,
  assertCloseAutomationMonth,
  measureCloseAutomationWorkspace,
  type CloseAutomationSummary,
  type CloseAutomationWorkspaceInput,
} from './closeAutomationMeasurement';

type UnknownRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is UnknownRecord => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseWorkspaceEntry(raw: unknown, index: number): CloseAutomationWorkspaceInput {
  if (!isRecord(raw)) throw new Error(`Export entry ${index + 1} must be a workspace object.`);
  const workspace = isRecord(raw.workspace) ? raw.workspace : undefined;
  const workspaceId = typeof workspace?.id === 'string'
    ? workspace.id
    : typeof raw.workspaceId === 'string'
      ? raw.workspaceId
      : typeof raw.id === 'string' ? raw.id : '';
  if (!workspaceId.trim()) {
    throw new Error(`Export entry ${index + 1} is missing its workspace id (workspace.id or workspaceId).`);
  }
  const workspaceName = typeof workspace?.name === 'string'
    ? workspace.name
    : typeof raw.workspaceName === 'string'
      ? raw.workspaceName
      : typeof raw.name === 'string' ? raw.name : workspaceId;
  if (!Array.isArray(raw.bankLines)) throw new Error(`Workspace ${workspaceId} must include a bankLines array.`);
  if (!Array.isArray(raw.transactions)) throw new Error(`Workspace ${workspaceId} must include a transactions array.`);
  if (raw.bankLines.some(line => !isRecord(line))) throw new Error(`Workspace ${workspaceId} has a bankLines entry that is not an object.`);
  if (raw.transactions.some(tx => !isRecord(tx))) throw new Error(`Workspace ${workspaceId} has a transactions entry that is not an object.`);
  return {
    workspaceId,
    workspaceName,
    bankLines: raw.bankLines as CloseAutomationWorkspaceInput['bankLines'],
    transactions: raw.transactions as unknown as Transaction[],
  };
}

export function parseCloseAutomationExport(input: unknown): CloseAutomationWorkspaceInput[] {
  const root = typeof input === 'string' ? JSON.parse(input) as unknown : input;
  if (Array.isArray(root)) {
    if (root.length === 0) throw new Error('The export contains no workspaces.');
    return root.map((entry, index) => parseWorkspaceEntry(entry, index));
  }
  if (!isRecord(root)) throw new Error('The export must be a JSON object or array.');
  if (Array.isArray(root.workspaces)) {
    if (root.workspaces.length === 0) throw new Error('The export contains no workspaces.');
    return root.workspaces.map((entry, index) => parseWorkspaceEntry(entry, index));
  }
  if ('bankLines' in root || 'transactions' in root || isRecord(root.workspace)) return [parseWorkspaceEntry(root, 0)];
  throw new Error('The export must contain a workspace backup (workspace, bankLines, transactions) or a workspaces array.');
}

export function measureCloseAutomationFromExport(
  input: unknown,
  month: string,
  workspaceIds?: readonly string[],
): CloseAutomationSummary {
  assertCloseAutomationMonth(month);
  let workspaces = parseCloseAutomationExport(input);
  if (workspaceIds && workspaceIds.length > 0) {
    const wanted = new Set(workspaceIds);
    workspaces = workspaces.filter(workspace => wanted.has(workspace.workspaceId));
    if (workspaces.length === 0) throw new Error('No workspace in the export matches --workspaces.');
  }
  return aggregateCloseAutomation(
    month,
    workspaces.map(workspace => measureCloseAutomationWorkspace(workspace, month)),
  );
}
