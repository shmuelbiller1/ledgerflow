# Adding a tax jurisdiction, a bank format or an integration

*Written 10 Dec 2026 for #1319 Phase 3 (addability). It describes the code as it is on `main`. If a file
named here moves, update this page in the same PR.*

LedgerFlow has a fixed pattern for each of these three. Follow the pattern and the existing checks cover the new
piece automatically. The rules that apply to all three:

- **Refuse, never guess.** An unclear decimal style, date order, currency or rate is refused with a clear message.
  Nothing is filled in.
- **Money is integer minor units** of the document's currency (cents, yen, fils). See
  `docs/design/BM-04-currency-minor-units.md`.
- **The books change only through commands** (`src/server/commands/`). A parser or an adapter produces input for
  a command. It never writes a collection itself.

---

## 1. A tax jurisdiction

Tax is split into four parts. A new country or state usually needs the first two. The last two are added when
the jurisdiction needs them.

| Part | Where | What you add |
|---|---|---|
| Rates and taxability | `src/lib/rules/packs/<name>Pack.ts`, listed in `src/lib/rules/packs/index.ts` (`taxRulePacks()`) | A rule pack: rules with a `source` (the official page), effective dates and the facts they condition on (place, `productCategory`, `taxTreatment`, …). |
| Who is registered where | `TaxProfile.registrations` in `src/areas/tax/domain/tax/profile.ts` (`RegistrationKind`, `TaxPlace`) | Usually nothing. `vat`, `sales_tax`, `employer`, `income_tax` and `withholding` cover most systems. Add a kind only for a registration that is genuinely new. |
| Line tax | `src/areas/tax/domain/tax/resolveLineTax.ts` | Usually nothing. It resolves the seller from the profile (or the world value's profile) and reads the packs. |
| Returns | `src/areas/tax/domain/tax/returnsByRegistration.ts` (engines `il_vat`, `us_sales_tax`, `schedule_only`) | A new jurisdiction starts as `schedule_only`, which shows the period and filing schedule. Add a box builder (as in `ilVatReturn.ts` and `usSalesTaxReturn.ts`) only when the return form is modelled. |

Steps:

1. Write the pack. Every rule needs a `source`, and its status is `'calculation'`. Nothing in a pack is "reviewed"
   or "filing-ready" until a qualified person signs it off.
2. Add it to `taxRulePacks()` in `packs/index.ts`. `src/tests/rule-pack-lint.test.ts` then checks it:
   `taxRulePackProblems` refuses missing sources and refuses two rules that overlap in time on the same facts with
   different rates.
3. Label every tax output in `src/lib/tax/capability.ts`. New ones start at `'calculation'`, so nobody mistakes
   a figure for a filed one. The three outputs are wired **separately**, and one does not label the others:
   - **Screen:** add the screen to `TAX_CAPABILITY_TABLE`. The screen shows the badge.
   - **CSV export:** the exporter must call `taxCapabilityCsvValue(screenId)` and write the value into the file
     itself.
   - **Server PDF:** add the PDF to `TAX_CAPABILITY_PDF_TABLE` (today it lists only `payslip`) and print
     `taxCapabilityPdfLine` on every page. `c88-pdf-frame.test.ts` checks every PDF in that table.
4. Identifier formats (VAT number, tax ID) belong in `src/areas/tax/domain/tax/vatNumberFormat.ts` or `usTaxIdFormat.ts`, or
   in a new `<country>Identifiers.ts` like `israeliIdentifiers.ts`. A format check must not reject a number that
   is valid but unusual. Warn instead.
5. Add tests in `src/tests/` that cite the official worked examples. Tax and money assertions are owned by AI #4,
   so ask for their review.

## 2. A bank statement format

There are three kinds of format. Each one ends as `ParsedBankLine[]` (`src/lib/mt940Parser.ts`): a date, a
description and an amount in the statement currency's minor units.

| Kind | Where | Examples |
|---|---|---|
| Structured files | one parser per standard in `src/lib/` | OFX/QFX `ofxParser.ts`, CAMT.053 `camt053Import.ts`, MT940 `mt940Parser.ts`, BAI2 `bai2Parser.ts` |
| A named bank's CSV | a preset with exact headers | `usBankCsv.ts` (`UsBankCsvFormat` + `formatHeaders`), `israeliBankCsv.ts` |
| Any other CSV | column mapping | `mapBankCsvRows(rows, BankCsvMapping, currency)` in `src/areas/banking/domain/bankCsvRows.ts`; server upload in `src/server/routes/logsUploadRoutes.ts` |

Steps:

1. **Structured standard or named bank:** add a parser that exports both `parseX(content, currency)` and
   `parseXWithLines(...)`. The `WithLines` variant returns the physical line of every row, so an error can say
   "row 14", not "a row".
2. **Wire it in** `src/components/ledger/StatementImporter.tsx` (the format switch) and
   `StatementFormatControls.tsx` (the picker).
3. **Read amounts and dates with the shared helpers:**
   - `bankCsvAmountMinor` / `bankCsvDecimalStyle` handle comma versus dot. A column whose style can't be told is
     refused.
   - `bankCsvDate` reads dates. Where day/month order is unclear, the server's `detectDateOrder` answers 422
     `DATE_ORDER_AMBIGUOUS` and the UI asks the person (#1316 M2).
   - `assertReadableText` refuses files that aren't UTF-8, so descriptions are never stored garbled.
4. **Add tests** with a real (anonymised) file in `src/tests/fixtures/e56-corpus/` (read by `src/tests/e56-real-file-corpus.test.ts`),
   plus a refusal test for each ambiguity.
5. Describe the format in `docs/` like the existing pages (`OFX_QFX_IMPORT.md`, `CAMT053_IMPORT.md`,
   `ISRAELI_BANK_CSV.md`, `US_BANK_CSV_IMPORT.md`).

## 3. An integration (pull, push or both)

Everything is in `src/server/integrations/`.

1. **Name the provider.** Add it to `INTEGRATION_PROVIDERS` in `connectionVault.ts`.
   - Credentials are only stored encrypted, through `upsertIntegrationConnection`, `getIntegrationCredentials`,
     `rotateIntegrationCredentials` and `disconnectIntegrationConnection`.
   - `PublicIntegrationConnection` (what routes return) never carries them.
2. **Pull (scheduled sync).** Implement `IntegrationSyncAdapter` from `syncEngine.ts`:
   - `pullPage({ connection, credentials, cursor, pageSize })` is required. It returns items and the next cursor.
   - `fetchEntity` (for retrying one quarantined item) and `refreshCredentials` (OAuth refresh) are optional.
   - Register it next to the existing adapters: `registerIntegrationSyncAdapter('<provider>', adapter)` in
     `src/server/commands/integrations.ts`.
   - `sweepScheduledIntegrationSyncs` and a manual `integration.sync` both take a lease on the connection before
     running.
     - The lease lasts 5 minutes (`SYNC_LEASE_MS`). After that, a sync that is still running can overlap with a
       new one that takes a fresh lease.
     - The lease only lowers the chance of overlap. **Adapters must still be idempotent:** the same page or item
       can be pulled twice, and the external-link step below is what stops duplicates.
   - A failing item goes to quarantine (`syncQuarantine.ts`) and can be retried with
     `retryQuarantinedSyncException`. A bad item never stops the whole sync.
3. **Push (webhooks).** `registerInboundWebhookProcessor('<provider>', processor)` in `inboundWebhookGateway.ts`:
   - The gateway verifies the signature (`verifyInboundWebhookSignature`, 300 s tolerance) before your processor
     runs.
   - It records each event in `integrationInboxEvents`. An event that finished (`processed`) is deduplicated: a
     replay never reaches the processor again (#1316 L2).
   - An event can run again in these cases:
     - **Your processor throws.** The event is marked `failed` and the provider gets 500 ("safe to retry"). The
       provider's redelivery claims it again and calls the processor again, in the same deployment.
     - **Processing stalls.** A `processing` claim older than the lease is taken over by the next delivery.
     - **Delivered before the deploy.** Events delivered before the signed-only dedupe was deployed can run once
       more.
   - So **processors must be idempotent**, including after partial progress. For example, write to the books
     through `ingestExternalRecordViaCommand` (below), which links each external ID once.
4. **Write to the books** only through `ingestExternalRecordViaCommand` (`commandIngestion.ts`):
   - It runs a registered command as the connection's actor and links the external ID in `externalEntityLinks`,
     so the same record updates rather than duplicates (`onExistingLink`).
   - It turns a refusal into a sync exception with a reason code (`classifyRefusalReasonCode`).
   - It works only on the live books and refuses a sandbox handle.
5. **Outbound calls:**
   - Use `fetchWithTimeout`, never a bare `fetch` (the sec13l pin counts them).
   - A URL a provider or user supplies as a **destination** goes through `src/server/utils/safeFetch.ts`.
     `validateSafeUrl` / `resolveSafeTarget` refuse private and reserved addresses, and the connection is pinned
     to the address that was checked, so DNS cannot be switched afterwards. Pass `allowedHostnames` when only the
     provider's API hosts are valid.
   - A **callback / return URL** (where the provider sends the person back) is a different check:
     `assertSafeCallbackUrl` in `gmailComposioService.ts` accepts only this app's own trusted origin over https
     (#1316 L5).
   - Do not copy the callback check onto outbound calls: it would refuse the provider's own API host.
6. **Tests:**
   - Use a fake adapter or processor in `src/tests/`; the existing `int1-*` tests show the pattern.
   - Cover a replayed webhook, a bad signature, a refused command (it must become a sync exception) and a
     credential refresh.
   - New routes must appear in the authz inventory (`docs/security/authz-inventory.json`). Regenerate it.
