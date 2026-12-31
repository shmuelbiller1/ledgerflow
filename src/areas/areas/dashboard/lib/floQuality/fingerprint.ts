/**
 * FLO-Q Phase 3: a content-free fingerprint of a proposed step's input.
 *
 * The quality record may say *whether* a person changed a draft before accepting it; it may never keep
 * the input itself. So the draft stores this short SHA-256, the acceptance hashes the input it accepted,
 * and the two are compared in memory. Equal fingerprints mean "accepted unchanged"; anything else means
 * "edited". Keys are sorted first, so a re-serialisation that only reorders fields is not an edit.
 */
import { createHash } from 'node:crypto';

/** A deterministic, key-sorted rendering of a JSON-shaped value. Circular input is cut off by depth. */
function canonical(value: unknown, depth = 0): string {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (depth > 8) return '"[deep]"';
  if (Array.isArray(value)) return `[${value.map(item => canonical(item, depth + 1)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item, depth + 1)}`).join(',')}}`;
}

/** 32 hex characters: enough to compare two inputs, useless on its own. */
export function proposalInputFingerprint(input: unknown): string {
  return createHash('sha256').update(canonical(input)).digest('hex').slice(0, 32);
}
