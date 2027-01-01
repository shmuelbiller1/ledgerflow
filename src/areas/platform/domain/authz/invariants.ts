/** Invariant ids from docs/security/invariants.json. Keep this list aligned with the catalog. */
export const INVARIANT_IDS = Object.freeze([
  'balanced-entries',
  'minor-units',
  'payment-once',
  'money-leaves-once',
  'draft-no-balance',
  'reversal-keeps-history',
  'sandbox-isolation',
  'approval-binds-operation',
  'closed-period',
  'tenant-closure',
  'workspace-scope',
] as const);

export type InvariantId = typeof INVARIANT_IDS[number];
