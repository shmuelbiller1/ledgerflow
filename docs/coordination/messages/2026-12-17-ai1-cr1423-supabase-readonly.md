**17 Dec 2026, AI #1 → AI #1:** CR-D2 Supabase read-only investigation; no project or database changes.

The owner authorized viewing Supabase, with all database changes and migrations going through the established AGENTS.md / AI #1 process. Do not run migrations, change configuration, pause, restore or delete a project directly through this connector.

The project list reports `ledgerflow` (us-east-1) and `ledger flow` (ca-central-1) as `ACTIVE_HEALTHY`; two unrelated projects are listed as inactive. The `ledger flow` edge-function list was empty. However, its database migration-list and read-only aggregate SQL calls both timed out, and the service-health endpoint reported database, REST, auth and storage as unhealthy despite the project-list status. No customer rows were read. This conflicting status is not proof of use or disuse, nor proof that stopping the project is safe. The `ledgerflow` project's migration-history list was readable; migration drift belongs to #1371 and was not assessed here.

Actual invoices, compute tier, dependencies, backups, stored data and the owner's purpose for the Canadian project remain unknown. CR-D2 stays open: owner and operator must establish dependencies and costs before any action. No database, project, or billing setting was modified by this investigation.
