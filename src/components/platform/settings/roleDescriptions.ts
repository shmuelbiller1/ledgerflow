import type { WorkspaceRole } from '../../../hooks/useCurrentRole';

/** What each role may do, for the team settings screen. Kept apart so it is not part of the app's first download. */
export const ROLE_DESCRIPTIONS: Record<WorkspaceRole, { title: string; summary: string; permissions: string[] }> = {
  owner: {
    title: 'Workspace Owner',
    summary: 'Full access to all financial data, billing, settings, and team management.',
    permissions: ['Everything in Accountant role', 'Manage team members & roles', 'Billing & subscription controls', 'Delete workspace']
  },
  accountant: {
    title: 'Accountant',
    summary: 'Full ledger management, period locks, month-end closing, and chart of accounts controls.',
    permissions: ['Everything in Bookkeeper role', 'Close periods & lock dates', 'Manage Chart of Accounts', 'Run forensic & consolidated reports']
  },
  bookkeeper: {
    title: 'Bookkeeper',
    summary: 'Daily transaction logging, invoices, bills, payments, and bank reconciliation.',
    permissions: ['Create/edit transactions, invoices & bills', 'Record payments & match receipts', 'Manage vendors & customers', 'Cannot lock periods or manage users']
  },
  viewer: {
    title: 'Viewer',
    summary: 'Read-only access to view financial reports, statements, and ledger records.',
    permissions: ['View general ledger & balance sheet', 'Export reports', 'Read-only access across all views', 'Cannot edit data or change settings']
  }
};
