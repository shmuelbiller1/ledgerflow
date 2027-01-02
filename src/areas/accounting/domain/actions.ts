import { defineAction, type ActionDeclaration } from '../../platform/public';

/** Accounting-area action declarations. Exported by src/areas/accounting/public.ts. */
export const ACCOUNTING_AUTHZ_ACTIONS: readonly ActionDeclaration[] = [
  defineAction({
    id: 'journal.post',
    summary: 'Post a journal entry to the ledger',
    effect: 'write',
    sensitivity: 'normal',
    principals: { person: { roles: ['owner', 'accountant'] } },
    tenant: 'workspace',
    target: { table: 'journalEntries', mustMatchWorkspace: true, loadedBy: 'caller' },
    recheckInTransaction: true,
    audit: { event: 'JOURNAL_POSTED' },
    effects: {
      reads: ['journalEntries', 'chartAccounts', 'periods'], writes: ['journalEntries', 'transactions', 'auditLogs', 'outboxEvents'],
      ledger: 'posts', external: [], moneyOut: false, emits: [], failures: ['ROLE_REQUIRED', 'TARGET_NOT_FOUND'],
      invariants: ['balanced-entries', 'minor-units', 'closed-period', 'tenant-closure'],
    },
    status: 'approved',
  }),
  defineAction({
    id: 'workspace.transactions.export',
    summary: 'Export the workspace\'s journal entries as CSV',
    effect: 'read',
    sensitivity: 'normal',
    principals: {
      person: { roles: ['owner', 'accountant', 'bookkeeper'] },
      api_key: { scopes: ['read:transactions'] },
    },
    tenant: 'workspace',
    recheckInTransaction: false,
    audit: { event: 'TRANSACTIONS_EXPORTED' },
    status: 'approved',
  }),
];
