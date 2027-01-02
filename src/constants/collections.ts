export const WORKSPACE_SCOPED_COLLECTIONS = [
  'transactions',
  'chartAccounts',
  'projects',
  'taxRates',
  'customTemplates',
  'partners',
  'autoRules',
  'rulePatterns',
  'dimensionNodes',
  'invoices',
  'creditNotes',
  'payments',
  'estimates',
  'customers',
  'bills',
  'vendorCredits',
  'vendors',
  'inventory',
  'budgets',
  'payRuns',
  'employees',
  'bankLines',
  'reconciliations',
  'periods',
  'scenarios',
  'recurring',
  'assets',
  'loans',
  'invites',
  'journalEntries',
  'workspaceShards',
  'billingLedgerTraces',
  'supportTickets',
  'supportMessages',
  'supportSessions', // Phase 4 admin support sessions: workspace-scoped access records, go with the workspace
  'ownerRestoreRequests', // Phase 4 owner restore requests: workspace-scoped admin requests, go with the workspace
  'leads',
  'deals'
] as const;

export type WorkspaceScopedCollection = typeof WORKSPACE_SCOPED_COLLECTIONS[number];

export const WORKSPACE_PURGE_EXTRA = [
  'purchaseOrders',
  'deletedProjects', // a deleted project's kept row goes with the workspace that deleted it
  'deletedItems', // and a removed item's kept card
  'taxReturns',
  'notifications',
  'emailEvents',
  'workspaceEmailAddresses', // K-35: the business's receiving address row goes with the workspace
  'workspaceEmailAliases', // K-35: retired/live address names reserved to their workspace — purged with it
  'emailConversations', // K-35: inbox threads (server-only), go with the workspace
  'emailMessages', // K-35: received/sent mail (server-only, holds sender addresses) — purged, never kept
  'numberingSeries',
  'members',
  'banks',
  'documents',
  'apiKeys',
  'idempotencyKeys',
  'rateLimitEntries', // purge workspace-specific counters; server-only, not browser data
  'fixedAssets',
  'learnedDeltas',
  'presence',
  'deepAuditJobs',
  'errorLogs',
  'clientQueries',
  'stockMoves',
  'periodBalances', // L-123 balance snapshots: server-written, rebuilt from the entries, never restored
  'stockClosings', // EG-7 stock closing snapshots: server-written, rebuilt from the stock moves, never restored
  'periodClosings', // EG-3 period-closing documents: server-written, never restored from a backup
  'repostQueue', // EG-1 repost marks: server-written, derived from the entries
  'paymentAllocations', // EG-2 payment ledger rows: server-written with each settlement
  'allocationOperations', // EG-2 idempotency keys of later applications: server-written
  'outboxEvents', // EVT-1 transactional domain event outbox: server-only
  'webhookSubscriptions', // EVT-1 outbound webhook registrations + encrypted secrets: server-only
  'webhookDeliveries', // EVT-1 outbound webhook delivery attempts: server-only
  'integrationConnections', // INT-1 encrypted connector credentials + cursors: server-only
  'externalEntityLinks', // INT-1 canonical external-to-internal entity ID mappings: server-only
  'integrationSyncRuns', // INT-1 connector sync watermarks and run telemetry: server-only
  'syncExceptions', // INT-1 connector quarantine queue: server-only
  'integrationInboxEvents', // INT-1 inbound provider webhook deduplication & claim rows: server-only
  'extensionRecords', // EXT-1 capability-scoped vertical extension state: server-only
  'vendorPortalLinks', // G-17 vendor bill-upload links (token hash only): server-only
  'estimateSignLinks', // PR-020 estimate signing tokens: server-only, absent from member-readable estimates
  'publicLinkCodes', // LB-28 payment and portal link codes: server-only, moving off member-readable rows
  'vendorUploads', // G-17 vendor bill-upload inbox: server-only, never posted on its own
  'quotaMeters', // QT1 monthly API-quota counters: server-written, goes with the workspace it meters
  'floExecutions', 'floFeedback', 'floOpportunities', 'floAccessLog',
  'floEmergencyAccess', 'floProposalOutcomes', 'floPreferences',
  'sellerBillingRuns', // #1319 seller metering snapshots: server-written, go with the seller workspace they meter
  'backgroundJobs', // Section D private queue: goes with the workspace it serves
  'agentRuns', // Section D private workflow progress: goes with the workspace it serves
  'agentClients', // Section E private external-assistant client registrations: go with the workspace
  'agentGrants', // Section E private external-assistant grants: go with the workspace they consent to
  'agentEvidence', // Section E private partner-submitted evidence and review links: go with the workspace
  'agentDraftUsage', // TB-18 draft counters: one row per set of books, spent by every connection alike
  'setupPlanSaves', // first-setup save lock and steps: server-written, goes with the workspace it sets up
  'reviewManifests', // Section F frozen review manifests and receipts: server-only, go with the workspace
  'connectAiEvents', // Connect your AI funnel counts: a coded person hash per stage, no book data
] as const;

export const WORKSPACE_PURGE_ORDER: readonly string[] = [...WORKSPACE_SCOPED_COLLECTIONS, ...WORKSPACE_PURGE_EXTRA];

export const KEPT_AFTER_WORKSPACE_PURGE: Record<string, string> = {
  workspaces: 'the workspace row itself is deleted last, after its data',
  auditLogs: 'the audit trail is kept (forensic and legal record), including the purge entry',
  authzDecisions: 'authorization decision log; kept as a security/audit record, like auditLogs',
  authorityEvents: 'authority change log; kept as a security/audit record, like auditLogs',
  jobRuns: 'the purge job records its own progress here',
  users: 'people, not workspace data; deleted with the account (L-09)',
  admins: 'platform administrators',
  loginAudits: 'per-person sign-in security log',
  recoveryCodes: 'a person\'s own two-step login recovery codes, not workspace data; deleted with the account',
  workspaceGroups: 'a person\'s own groups of workspaces (DA-01), not workspace data; a purged workspace drops out of sight because nobody can open it, and the groups go with the account',
  platformGrants: 'a person\'s own complimentary/tester access records (#1335), not workspace data; a purged workspace drops out of their scope because the grant covers workspaces the person owns',
  adminInvitations: 'platform staff invitation records (#1335 E4); security/audit record kept after a workspace purge',
  platformStaffRoles: 'platform staff capability assignments (#1335 E6); platform-level access record, kept',
  adminNotes: 'audited platform support notes (#1335 E13); platform operations record, kept like the audit trail',
  testerFeedback: 'tester cohort feedback (#1335 E7); platform cohort record, kept',
  testerEnvironmentResets: 'tester environment reset audit records (#1335 E7); platform operations record, kept',
  dataRightsRequests: 'data-rights request records (#1335 E12); privacy compliance record, kept',
  publicFreeInvoices: 'public free-invoice capability records have no workspace; token-gated and expire (job 1)',
  stripeProcessedEvents: 'payment webhook de-duplication across all workspaces',
  external_api_cache: 'shared cache of public data (exchange rates)',
  floRegressionCases: 'FLO-Q (#1456) synthetic regression cases: approved, fictional test data that belongs to the suite, not to one workspace (workspaceId is the system label)',
};

