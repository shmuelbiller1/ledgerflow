import { defineAction, type ActionDeclaration } from '../../platform/public';

/** Purchases-area action declarations. Exported by src/areas/purchases/public.ts. */
export const PURCHASES_AUTHZ_ACTIONS: readonly ActionDeclaration[] = [
  defineAction({
    id: 'vendor.update',
    summary: 'Change a vendor\'s ordinary details',
    effect: 'write',
    sensitivity: 'normal',
    principals: {
      person: { roles: ['owner', 'accountant', 'bookkeeper'] },
      flo: { roles: ['owner', 'accountant', 'bookkeeper'] },
    },
    tenant: 'workspace',
    target: { table: 'vendors', mustMatchWorkspace: true, loadedBy: 'caller' },
    fields: { registry: ['vendors.bankDetails.*'] },
    recheckInTransaction: true,
    audit: { event: 'VENDOR_UPDATED' },
    effects: {
      reads: ['vendors'], writes: ['vendors', 'auditLogs'], ledger: 'none',
      external: [], moneyOut: false, emits: [], failures: ['ROLE_REQUIRED', 'FIELD_NOT_ALLOWED', 'TARGET_NOT_FOUND'],
      invariants: ['tenant-closure'],
    },
    status: 'approved',
  }),
  defineAction({
    id: 'vendor.bank_details.set',
    summary: 'Change where a vendor is paid',
    effect: 'write',
    sensitivity: 'money_destination',
    principals: { person: { roles: ['owner', 'accountant'] } },
    tenant: 'workspace',
    target: { table: 'vendors', mustMatchWorkspace: true, loadedBy: 'caller' },
    assurance: { aal2: true, recentSignInSec: 900 },
    fields: { registry: ['vendors.bankDetails.*'] },
    recheckInTransaction: true,
    ownerNotice: 'always',
    audit: { event: 'VENDOR_BANK_CHANGED', redact: ['bankDetails.accountNumber', 'bankDetails.routingNumber'] },
    effects: {
      reads: ['vendors'], writes: ['vendors', 'auditLogs', 'outboxEvents'], ledger: 'none',
      external: ['email'], moneyOut: false, emits: [], failures: ['ROLE_REQUIRED', 'TWO_STEP_REQUIRED', 'FIELD_NOT_ALLOWED', 'TARGET_NOT_FOUND'],
      invariants: ['tenant-closure'],
    },
    status: 'approved',
  }),
  defineAction({
    id: 'vendor.bank_details.read',
    summary: 'Read a vendor\'s unmasked bank details',
    effect: 'read',
    sensitivity: 'money_destination',
    principals: { person: { roles: ['owner', 'accountant'] } },
    tenant: 'workspace',
    target: { table: 'vendors', mustMatchWorkspace: true, loadedBy: 'caller' },
    fields: { registry: ['vendors.bankDetails.*'] },
    recheckInTransaction: false,
    audit: { event: 'VENDOR_BANK_VIEWED' },
    status: 'approved',
  }),
];
