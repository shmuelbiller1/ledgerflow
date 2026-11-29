# Coverage

The complete file list for each batch, with line counts, is in `groups.json`. In total that is 2,083 files and 301,755 lines, regenerated from `INVENTORY.csv` rows marked NOT REVIEWED, excluding tests.

**Files added after the inventory:** 81 production files arrived on `main` after the 2026-11-22 inventory was taken, so they were never reviewed either. They are now in scope. Examples:
- the assistant services (`assistantTurn*`, `assistantRouter`, `conversationMemory`, `rememberedDecisions`)
- `accountArchiveService`, `usTaxLive`, `usTaxService`, `openTaxRate`, `freeFxRates`, `receiptOcr`
- 7 migrations
- 8 generated command schemas

To list them, run `git ls-files` and subtract the inventory paths (the command is in the session notes).

| Batch | Files | Lines | Status |
|---|---|---|---|
| 01 Database migrations | 66 (+7 new) | 4,271 | **Done (see method).** |
| 02 Tax and ledger | 33 | 4,944 | **Done.** |
| 03 Server platform | 62 (+3 new) | 7,637 | **Done.** See notes/batch-03-server-platform.md |
| 04 Commands | 74 | 15,111 | **Done (PR-021…PR-031).** All 80 command files read (handlers and guards), plus role, risk, transaction and registration sweeps. See notes/batch-04-commands.md |
| 05 Server routes | 75 | 9,380 | **Done.** PR-032, PR-033, PR-034 (High), PR-035 (High), PR-036; PR-019 extended. Mount map, authorization sweep, gate sweep; every public endpoint and money path read in full. notes/batch-05-routes.md |
| 06 Server services | 109 | 14,649 | **Done.** All 109 files read. Findings: PR-037, PR-038 (Medium), PR-039 (Medium), PR-040, PR-041 (Low-Med), PR-042, PR-043 (Medium), PR-044 (Medium), PR-045 (Low-Med). Probes P-06-1…8 (P-06-5 is a clearance). Clearances and minor candidates are in `notes/batch-06-services.md`. |
| 07 Client services, core, stores | 52 | 8,320 | **Done.** All 52 files read (the model files are type-only; config and help text were skimmed for rates and claims). PR-046 (Medium), PR-047, PR-048 (Medium); PR-044 and PR-017 extended. Probes P-07-1…3. Open caveats from earlier batches closed (see `notes/batch-07-client-services.md`). |
| 08 src/lib | 853 | ≈83,000 | **Done (risk-targeted).** All scan leads followed; the 58 algorithms swept for sign, rate and currency handling; the ~60 money-dense root modules, every import parser and every money export read where they compute; `lib/db`, `ai`, `banking`, `migrations`, `rules` and `algorithmInternals` read. The 282 generated command manifests and schemas, i18n, help content and fixtures were spot-checked only. PR-049, 050, 051, 052, 054, 056, 058, 060 (Medium), PR-053 (Low-Med), PR-055, 059 (Low), **PR-057 (High)**; PR-038 and PR-048 extended. Probes P-08-1…11. Details: `notes/batch-08-lib.md`. |
| 09 Hooks | 81 | 8,714 | **Done.** Pattern pass over all 81 files; data, computation, entity, import, rule, posting, workspace, collection, presence and all 23 `useServer*` hooks read; UI-only hooks skimmed. No new finding (the live rule-apply path is covered by PR-039); minor candidates in `notes/batch-09-hooks.md`. |
| 10 Components | 585 | ≈104,000 | **Done (risk-targeted).** Pattern pass over all 585 files (money scaling, currency-less formatting, amount parsing, direct writes, HTML/links, dates, unfiltered money sums); every money screen that computes or parses itself read (payments, reconciliation, invoice/bill lists, dashboard widgets, planning and report inputs, register filters, statement exports); real components rendered in probes. Layout, i18n strings, icons and static help skimmed only. PR-061…065 and a PR-053 extension; notes in `notes/batch-10-components.md`. |
| 11 Config, scripts, api, sdk | 93 | 41,399 | **Done.** Every production entry point, deployment config, SDK, assistant door, email template and operator script read; dev-only tooling skimmed for real-database or deployment access; `npm audit --omit=dev` clean (P-11-1). No new finding; minor candidates in `notes/batch-11-config.md`. Most of the lines are `package-lock.json` and the generated `assistant/tools.json`. |

## Batch 01 method

I did not read the migrations one at a time from top to bottom. Instead:
1. I applied all 75 migrations to a fresh Postgres 18 database, using the repository's plain-Postgres stub.
2. I ran the repository's RLS suite against it: it passed.
3. I checked the resulting schema directly (`PROBES.md` P-01-1 to P-01-4):
   - RLS on every table
   - every policy, including permissive and restrictive
   - grants to `anon` and `authenticated`
   - every function's security mode, `search_path` and EXECUTE grants
   - every trigger on ledger tables
   - the full `lf_rules` allowlists

Read in full or in the relevant part:
- `init.sql`
- `assistant_sandbox_overlay.sql` (L1-160)
- `sandbox_live_read_boundary.sql` (L1-140)
- `payroll_viewer_privacy.sql`
- the 7 newest migrations
- the live definitions of every ledger trigger function

What this method can miss: one-off data rewrites that an older migration ran once. The only data-changing statements outside `lf_rules` are the `periodBalances` and `repostQueue` trigger bodies, and both were read.

