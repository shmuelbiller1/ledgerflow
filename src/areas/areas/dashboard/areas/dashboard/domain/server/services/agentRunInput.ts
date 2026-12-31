import crypto from 'node:crypto';

export class AgentRunRefused extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(message: string, status: number, code: string, details?: unknown) {
    super(message);
    this.name = 'AgentRunRefused';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function hasControlChars(value: string): boolean {
  return /\s/.test(value) || Array.from(value).some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function agentRunIdForJob(workspaceId: string, jobId: string): string {
  return `run_${sha256(`${workspaceId}\u001f${jobId}`).slice(0, 40)}`;
}

export function normalizeDocumentIds(input: unknown): string[] {
  if (!Array.isArray(input)) throw new AgentRunRefused('Select one or more files from the Vault.', 400, 'INVALID_INPUT');
  const ids = Array.from(new Set(input.map(value => String(value ?? '').trim()).filter(Boolean)));
  if (ids.length === 0) throw new AgentRunRefused('Select one or more files from the Vault.', 400, 'INVALID_INPUT');
  if (ids.length > 50) throw new AgentRunRefused('Select at most 50 files for one run.', 400, 'INVALID_INPUT');
  if (ids.some(id => id.length > 200 || id.includes('/') || hasControlChars(id))) {
    throw new AgentRunRefused('One of the selected file ids is not valid.', 400, 'INVALID_INPUT');
  }
  return ids;
}
