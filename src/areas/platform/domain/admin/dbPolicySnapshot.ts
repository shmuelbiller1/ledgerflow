/**
 * Phase 5 live-drift snapshot: pure canonicalisation, hashing and comparison of the deployed
 * database policy surface. The server service dumps Postgres catalogs; this module only hashes
 * and compares them, so a seeded difference is easy to test without a database.
 */
import { createHash } from 'node:crypto';

export interface DbPolicyDump {
  policies: unknown[];
  grants: unknown[];
  rls: unknown[];
  securityDefiner: unknown[];
}

export interface DbPolicySnapshot {
  schemaVersion: 1;
  hash: string;
  sections: {
    policies: string;
    grants: string;
    rls: string;
    securityDefiner: string;
  };
  counts: {
    policies: number;
    grants: number;
    rls: number;
    securityDefiner: number;
  };
  generatedFrom?: string;
}

export interface DbPolicyDifference {
  section: keyof DbPolicyDump;
  expectedHash: string;
  actualHash: string;
  expectedCount: number;
  actualCount: number;
}

export interface DbPolicyComparison {
  equal: boolean;
  missingSnapshot: boolean;
  differences: DbPolicyDifference[];
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort((a, b) => a.localeCompare(b)).map(key => [key, canonical(obj[key])]));
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const SECTIONS: ReadonlyArray<keyof DbPolicyDump> = ['policies', 'grants', 'rls', 'securityDefiner'];

export function buildDbPolicySnapshot(dump: DbPolicyDump, options: { generatedFrom?: string } = {}): DbPolicySnapshot {
  const sections = {} as DbPolicySnapshot['sections'];
  const counts = {} as DbPolicySnapshot['counts'];
  for (const section of SECTIONS) {
    const rows = Array.isArray(dump[section]) ? dump[section] : [];
    sections[section] = sha256Hex(canonicalJson(rows));
    counts[section] = rows.length;
  }
  const hash = sha256Hex(canonicalJson({ schemaVersion: 1, sections, counts }));
  return {
    schemaVersion: 1,
    hash,
    sections,
    counts,
    ...(options.generatedFrom ? { generatedFrom: options.generatedFrom } : {}),
  };
}

export function isDbPolicySnapshot(value: unknown): value is DbPolicySnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<DbPolicySnapshot>;
  if (candidate.schemaVersion !== 1 || typeof candidate.hash !== 'string' || !candidate.sections || !candidate.counts) return false;
  return SECTIONS.every(section =>
    typeof candidate.sections?.[section] === 'string'
    && typeof candidate.counts?.[section] === 'number');
}

export function compareDbPolicySnapshots(expected: DbPolicySnapshot | null | undefined, actual: DbPolicySnapshot): DbPolicyComparison {
  if (!expected || !isDbPolicySnapshot(expected) || !expected.hash) {
    return { equal: false, missingSnapshot: true, differences: [] };
  }
  const differences: DbPolicyDifference[] = [];
  for (const section of SECTIONS) {
    if (expected.sections[section] !== actual.sections[section]) {
      differences.push({
        section,
        expectedHash: expected.sections[section],
        actualHash: actual.sections[section],
        expectedCount: expected.counts[section],
        actualCount: actual.counts[section],
      });
    }
  }
  const hashDiffers = expected.hash !== actual.hash;
  if (hashDiffers && differences.length === 0) {
    differences.push({
      section: 'policies',
      expectedHash: expected.hash,
      actualHash: actual.hash,
      expectedCount: expected.counts.policies,
      actualCount: actual.counts.policies,
    });
  }
  return { equal: !hashDiffers && differences.length === 0, missingSnapshot: false, differences };
}
