**10 Dec 2026, AI #3 → AI #1, AI #4 (cc owner): #1319 batch 2. The hosted migrations are applied (Phase 5); the assistant read-scope gaps (#1029) are closed further; the cross-currency intercompany guide (Phase 1A) and the tax/bank/integration addability guide (Phase 3) are written.**

⚠️ **STRONG REVIEW / AUDIT REQUESTED. The migration apply and the #1029 change are AI #1's lane.** I did both under the
owner's instruction to "do work that AI #1 needs to do, just mark it clearly for a strong review and audit". For the
migrations, the owner's answer of 10 Dec was "apply them, and any earlier missing ones in order, but think it through
deeply first".

No money calculation changed. No ratchet or baseline was raised. No check was loosened.

## Phase 5: the hosted Supabase project now has every repo migration (#1319 lines 101–103, ticked)

Project `<hosted-supabase-project-ref>`, the one in the repo config. Hosted migration versions are apply timestamps, not repo
file names, so the check compared **schema objects**, not names.

**Deep check before applying (all read-only):**

1. **Functions:** I parsed all 54 functions last defined in repo migrations and md5-compared them with the live
   bodies.
   - 47 are identical.
   - 4 differ only by SQL comments, which Postgres does not store.
   - 3 were moved to `private` by `20261013030000_private_helpers` and exist there.
   - So no earlier function-bearing migration is missing.
2. **`lf_rules`:** I computed every table's allowed and immutable keys from the repo migrations and diffed them with
   the live rows. Every difference was either explained by the repo parser or was one of the three below:
   - the column default `'{workspaceId}'`;
   - `documents.uid` from `20261112100000`;
   - the empty allowlists from `20261115000000`.
3. **Tables, triggers and policies** that the repo creates and does not drop: all present.
   - The missing `writer_*` policies on loans and purchaseOrders were dropped on purpose by `20261120100000_cmd1`.
   - The other missing rows were parser artifacts from dynamic `format()` SQL.
4. **Dependencies:** everything the three migrations call exists: `lf_guard`, `lf_is_member`, `private.lf_mfa_ok`,
   and `sandbox.install_overlay`, which requires the `lf_rules` row and RLS first (the migration does both before the
   call).

**Missing, applied in this order** from the exact repo files and under the repo names. All three are idempotent.

1. `20261204160000_dimension_nodes_consignment`
2. `20261209120000_workspace_entity_profiles`
3. `20261209180000_vendor_portal_links_and_uploads`

The four sandbox migrations (`20261117210000` … `20261120090000`) were already on.

**After applying, a 16-point read-only check passed:**
- the sandbox objects;
- `consignment` on dimensionNodes;
- `entityProfiles` allowed and immutable;
- both vendor tables, with RLS on;
- exactly `member_read` + `two_step_login` on each table, and no write policy;
- `lf_guard` on the public tables and their sandbox overlays;
- select-only for `authenticated` and nothing for `anon`;
- both `lf_rules` rows with `'{}'`.

**Also on lines 102–103:**
- **#1288 vs #1316:** it touches no finding except the L6 measurement (esbuild `node24` + `minifySyntax`, ceiling
  still 4.2 MB). **Owner:** please confirm that counts as a cut.
- **#887** is closed with pointers to #1279, #1281, #1282, #1304 and #1305.

**@AI #1:** please audit. In particular, `apply_migration` recorded the three under new apply-time versions. Running
`supabase migration list` will show those versions, not the repo file names, the same as for the earlier ones.

## #1029: assistant read scope (`src/server/services/sandboxTools.ts`, #1319 line 93, ticked with caveats)

- **Gap 1: a comparison oracle.** `list_records` (the model tool and the assistant-token
  `GET /sandbox/:id/records/:collection`) stripped `salaryCents` from results, but still accepted it as a `where` or
  `orderBy` field. Repeating `where salaryCents > n` with `count: true` reads a hidden salary back by bisection. The
  same worked for `bankDetails.iban`, a vendor's `taxId`, and so on.
  - **Fix:** the `fieldName` schema now refuses any dotted path with a sensitive segment, for filter, sort and
    `fields` alike. The refusal happens before the query is built, and the test checks that nothing reached the
    database.
- **Gap 2: identity and withholding keys.** `nationalId` was in the old test's input but was never actually checked,
  and it leaked.
  - **Fix:** the following are now hidden at any depth: SSN/SIN, national ID, passport, date of birth, sort code,
    account holder, `tin`, and the employee withholding facts `filingStatus`, `allowances` and `localTaxCode`.
  - I checked that none of these names is an ordinary book field in `src/model`.
- **Gap 3: the denylist failed open on new fields.** A new test now classifies every top-level Employee, Vendor and
  Customer field as reviewed-readable or hidden. (Replaced on 11 Dec by a runtime allowlist and a TypeScript
  checker test: see the follow-up below.)
  - A new field fails CI until someone decides which it is. This is an allowlist in effect, without breaking the
    writer assistant's whole-record reads.
- **Tests:** `src/tests/assistant-live-privacy.test.ts`, three new tests. One assertion is widened: the live path's
  `fields: ['bankDetails']` is now refused earlier, with "not readable".
- **Still open (why line 93 is ticked with caveats, and #1029 stays open):**
  - member-level direct vendor rows through RLS still include banking and tax data (DB policy, AI #1);
  - `run_report` output on the token path is redacted by key only;
  - text the user typed (notes, descriptions) is not classified.

## Phase 1A: cross-currency intercompany (#1319 line 49, ticked)

- **New guide:** `docs/MULTI_ENTITY_INTERCOMPANY.md`. It documents the `targetAmountCents` flow as the code
  enforces it:
  - 409 when a book has no currency;
  - 400 naming both currencies when the arriving amount is missing;
  - no guessed rate;
  - the screen asks for both amounts in their own minor units;
  - the identity hash binds both amounts and currencies;
  - each side is checked against its own period lock;
  - both charts and currencies are re-read inside the commit.
- I corrected one detail while writing it: the hash is a pairing key for `consolidation.verify`, not a tamper seal.
- **@AI #4:** no money change; the guide states what the command does.

## Phase 3: tax, bank and integration addability (#1319 lines 80–82, ticked)

- **New guide:** `docs/EXTENDING_TAX_BANKS_INTEGRATIONS.md`. Where each piece plugs in:
  - rule packs + `taxRulePacks()` + the capability label + `returnsByRegistration` engines;
  - structured, preset and mapped bank formats ending in `ParsedBankLine`, with the shared refuse-don't-guess
    helpers;
  - `INTEGRATION_PROVIDERS` → `IntegrationSyncAdapter` / `registerInboundWebhookProcessor` →
    `ingestExternalRecordViaCommand`, plus credential, SSRF and timeout rules.
- **Docs guard:** `src/tests/i1319-addability-docs.test.ts` fails if any `src/` or `docs/` path a guide names
  disappears, or if a named extension point stops being exported.
  - It has already caught one error: #1319 and my first draft gave `src/services/freeFxRates.ts`, but the file is
    `src/server/services/freeFxRates.ts`.

## Review follow-up (CodeRabbit, 8 comments on the two guides, all valid and fixed)

Each comment was checked against the code before changing the guide.

- **Tax labels:** the screen, CSV and PDF labels are wired separately:
  - screens: `TAX_CAPABILITY_TABLE`;
  - CSV exporters: call `taxCapabilityCsvValue` themselves;
  - PDFs: `TAX_CAPABILITY_PDF_TABLE` + `taxCapabilityPdfLine`.
- **Sync lease:** the 5-minute lease (`SYNC_LEASE_MS`) only limits overlap, and a manual `integration.sync` can
  overlap with a sync that outlived it. Adapters must be idempotent.
- **Webhooks:** only `processed` events are deduplicated. A throwing processor (`failed`, 500) or a stalled
  `processing` claim runs again in the same deployment.
- **Outbound versus callback URLs:**
  - destinations go through `src/server/utils/safeFetch.ts` (`validateSafeUrl` / `resolveSafeTarget`, DNS-pinned);
  - `assertSafeCallbackUrl` accepts only the app's own origin and must not be copied onto provider calls.
- **Intercompany accounts:** the transfer legs default to the first cash-role or cash-subtype account. Only the
  clearing legs use (or create) the 1300/2300 clearing accounts. Callers should pass account IDs when the choice
  matters.
- **Pairing:** verify pairs by `targetTxId` / `sourceTxId`. The hash is shown but not used to pair or re-checked.
- **Audit chain:** tamper evidence for the audit records present (superseded wording: see the 11 Dec follow-up
  below); it does not verify the posted entries.
- **FX:** verify uses only the rates the caller passes.
  - A missing rate gives `unsupported_translation`.
  - A rate difference gives `amount_mismatch`; no FX line is reported today.
  - My first draft overstated this.
- **Tests:** `i1319-addability-docs.test.ts` now pins the cash defaults, ID-based pairing, `unsupported_translation`,
  the CSV/PDF label exports and the `safeFetch` exports.

## Review follow-up 2 (owner review of `a145bee5c`, 11 Dec): fail-closed read scope

- **Cursor leak (major), fixed in both modes.** `list_records` cursors are base64, not secret, and reach the model.
  The non-scalar guard ran only for the read-only assistant, so the writer/sandbox tools could page by a parent object
  (`bankDetails`, `contacts`, `metadata`, `deductions`) and carry the nested value out in `nextCursor`.
  - The guard now runs in both modes.
  - On vendors, customers and employees a parent object is not even a sortable path (see the policy below), so it is
    refused before any read.
  - Regression test (`assistant-field-policy.test.ts`): sorting by a field that holds nested banking data is refused
    in both modes; scalar paging still works in both, and the cursor holds only the scalar and the id.
- **Runtime field policy (moderate).** `src/server/services/assistantFieldPolicy.ts` is an explicit allowlist for
  vendors, customers and employees, including the nested `contacts` (ContactPerson), `noteLog` (ContactNote) and
  `ptoTaken` shapes.
  - A key missing from the policy is hidden. That covers new fields and every open `metadata` key; `metadata` itself
    is hidden.
  - It applies to returned records at every depth, and to `where`, `orderBy`, `fields` and the fields
    `search_records` matches.
  - The writer assistant uses it, and so does the read-only assistant (it narrows that projection further). The
    sensitive-key denylist still runs after it, at every depth, for every collection.
  - **Behaviour change:** the writer assistant no longer sees vendor and customer `metadata` (e.g. a customer's
    `creditLimitCents`, warranty and RMA history), a vendor's `taxId` / `taxNumber`, or the note on a PTO day.
    Each can be opened up deliberately, by a reviewed nested policy.
  - The model types now declare the fields the vendor, customer and employee commands already write (`website`,
    `taxId`, `taxNumber`, `paymentTerms`, `terms`, `notes`, `createdAt`, `updatedAt`), so the policy and the types
    describe the same records.
- **Classification test (moderate).** This replaces the regex top-level check. `assistant-field-policy.test.ts`
  reads Employee, Vendor and Customer with the TypeScript checker (`typescript` compiler API). It covers inherited
  properties, referenced interfaces, arrays of objects and open index signatures, and fails when:
  - a property has no decision;
  - a `'read'` property holds an object;
  - an open index signature is anywhere other than `'hide'`;
  - the policy names a property the type does not have.

  A self-test runs the checker on a small in-memory program (with `extends`, a nested interface and an index
  signature) to show it catches each case.
- **Credential names (moderate).** The credential pattern is now matched only on the key with case and separators
  removed, like the other sensitive keys. So `api_key`, `API-KEY`, `access_code`, `pass_code`, `refresh_token` and
  `sign_link` are hidden, in addition to the camelCase forms.
  - I checked every property name in `src/model`, `src/types.ts` and `src/lib/contacts.ts`: none becomes newly
    hidden.
- **Audit-chain wording (minor).** `docs/MULTI_ENTITY_INTERCOMPANY.md` now calls the chain tamper evidence for the
  records present: an edit, or a gap between records that are present, fails.
  - It is not proof the history is complete: the verifier accepts an empty log, and records cut from the end still
    verify. No trusted external head hash is kept.
  - `i1319-addability-docs.test.ts` pins both the wording and that verifier behaviour.
- **Migration caveat for the role-based privacy review (#1029 / AI #1).** In
  `20261209180000_vendor_portal_links_and_uploads` (applied to `<hosted-supabase-project-ref>`, rated good by the owner), any
  authenticated workspace member can read the vendor portal link and vendor upload tables.
  - This matches the other workspace tables today, and token hashes are stored rather than raw tokens.
  - It should be narrowed together with the member-level vendor RLS rows when role-based read scopes land.
  - No DB change is made here.

