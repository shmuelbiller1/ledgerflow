import test from 'node:test';
import assert from 'node:assert/strict';
import { ErrorTelemetrySchema } from '../schemas';

test('telemetry metadata is bounded in key count, key size and value size', () => {
  const base = { message: 'Could not load the page', workspaceId: 'unassigned' };
  assert.equal(ErrorTelemetrySchema.safeParse({ ...base, metadata: { view: 'Dashboard', repeatCount: 2 } }).success, true);
  assert.equal(ErrorTelemetrySchema.safeParse({ ...base, metadata: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v'])) }).success, false);
  assert.equal(ErrorTelemetrySchema.safeParse({ ...base, metadata: { ['k'.repeat(65)]: 'v' } }).success, false);
  assert.equal(ErrorTelemetrySchema.safeParse({ ...base, metadata: { view: 'v'.repeat(501) } }).success, false);
  assert.equal(ErrorTelemetrySchema.safeParse({ ...base, metadata: { huge: 'v'.repeat(500), other: 'v'.repeat(500), more: 'v'.repeat(500), extra: 'v'.repeat(500), last: 'v'.repeat(500), tail: 'v'.repeat(500), end: 'v'.repeat(500), final: 'v'.repeat(500), ninth: 'v'.repeat(500) } }).success, false);
});
