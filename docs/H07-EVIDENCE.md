# H07 — Shared owners for sources, models, commands and partners

Issue: **#1470 H07** — "Add each new source, model, command or partner through its shared owner. Retire redundant paths after migration evidence."

Base: current `main` (`70ae2e7eec6810b36d8e013252cfcf5e22786c32`, 25 Dec 2026). This PR adds no source, model, command or partner, weakens no permission, rule, limit, timeout, test, skip or baseline, and retires nothing without the caller and test proof below.

**Result of this pass:** the owner map below; **no redundant path retired**. Every candidate found is still named by a live caller, a test that pins the refusal, or a security-reviewed outbound-call baseline. The sections "Retirement proof and decisions" record each search and why the path remains.

## Scope and rule

- **Source** means an outside data/evidence source: an integration provider in `INTEGRATION_PROVIDERS`, an external-link provider, or a partner-evidence source label. It does not mean unrelated uses of the word "source" (tax rate source URLs, PDF document sources, stock source-use labels, plan source text).
- **Model** means a generative AI model name or priced model row used by the assistant, OCR, setup or evaluation tooling.
- **Command** means a registered book command (`name: 'area.action'`), its generated catalog/schema/manifest and every policy or transport map that names it.
- **Partner** means an external assistant ("connected app") and its contract, grant, token, route, MCP tool and consent surface.
- **Shared owner** means the single module that creates or validates the thing, or from which the generated/consumer copy is derived. Tests, UI callers, generated artifacts and policy readers are consumers, not separate creation doors.

## 1. Sources (outside connectors and evidence)

### Real owners

| What is owned | Real owner (file:line) | Why it is the owner |
|---|---|---|
| Canonical integration onboarding procedure | `docs/EXTENDING_TAX_BANKS_INTEGRATIONS.md:79-132` | Says to name a provider in `INTEGRATION_PROVIDERS`, store credentials only through the connection vault, register pull/webhook adapters, and write only through `ingestExternalRecordViaCommand`. |
| Provider allow-list for connections and webhooks | `src/server/integrations/connectionVault.ts:5-17` (`INTEGRATION_PROVIDERS`, `IntegrationProvider`) | The one runtime list: `stripe`, `quickbooks`, `xero`, `shopify`, `plaid`, `gocardless`, `gmail`, `csv_import`, `custom`. Webhook gateway reuses it at `inboundWebhookGateway.ts:6,68-70`. |
| Encrypted connection creation, read, rotation and disconnect | `src/server/integrations/connectionVault.ts:81` (`upsertIntegrationConnection`), `:182` (`getIntegrationCredentials`), `:232` (`rotateIntegrationCredentials`), `:252` (`markConnectionReauthRequired`), `:271` (`disconnectIntegrationConnection`), `:287` (`listIntegrationConnections`) | Every encrypted credential write/read goes through this module; no route or adapter writes credentials directly. |
| Sync adapters | `src/server/integrations/syncEngine.ts:90` (`registerIntegrationSyncAdapter`), `:86` (`hasIntegrationSyncAdapter`), `:348`, `:442`, `:564`, `:680`; registrations at `src/server/commands/integrations.ts:30-31` (`stripe`, `gmail`) | One adapter registry owns pull sync, preview, retry and lease; adding a pull source registers there. |
| Inbound webhooks | `src/server/integrations/inboundWebhookGateway.ts:50` (`registerInboundWebhookProcessor`), `:68-70` (`isSupportedWebhookProvider`), `:120` (`verifyInboundWebhookSignature`) | One gateway verifies signatures, dedupes inbox events and calls the provider processor; Stripe registers at `stripeConnectService.ts:781`. |
| Writing external data into the books | `src/server/integrations/commandIngestion.ts:215` (`ingestExternalRecordViaCommand`) | Runs a registered command and links the external identity once; never writes a collection directly. |
| External identity links | `src/server/integrations/externalLinks.ts:22-23` (`ExternalLinkProvider = IntegrationProvider | 'vault' | 'partner'`), `:48` (`externalEntityLinkDocId`), `:79`, `:86`, `:132` | One key/link format for connector, Vault and partner evidence. |
| Evidence source classification and matching | `src/server/integrations/evidenceIntake.ts:86-99` (`gmail`, `vault`, `vendor_portal`), `:201` (`matchEvidenceDocument`) | One intake classifies files and reuses the canonical document/link; uploads use `vault` connection at `evidenceIdentity.ts:32` and `evidenceIntake.ts:90`. |
| Partner evidence source labels | `src/lib/agentPartnerContract.ts:138-140` (`PARTNER_SOURCES_DEFAULT = ['partner-upload']`, `PARTNER_SOURCE_PATTERN`) | One default list and pattern; grant validation reads it at `agentGrant.ts:249,266`; submission checks the grant at `agentPartnerEvidence.ts:223-224`. |

### Every naming or creation place

| file:line | Source name(s) / action | Role |
|---|---|---|
| `src/server/integrations/connectionVault.ts:5-15` | `stripe`, `quickbooks`, `xero`, `shopify`, `plaid`, `gocardless`, `gmail`, `csv_import`, `custom` | **Owner list**; type at `:17`. |
| `src/server/integrations/connectionVault.ts:81-176` | creates/updates `integrationConnections` | **Owner create door** (encrypted); no other module creates `integrationConnections`. |
| `src/server/integrations/inboundWebhookGateway.ts:6,68-70,132-143,340-348` | provider allow-check; provider-specific signature/body handling (`shopify`, `xero`, `quickbooks`) | Validator/consumer of owner list; signature handlers are provider-specific, not a second allow-list. |
| `src/server/integrations/importerLinks.ts:139-153` | maps legacy importer labels (`quickbooks`, `xero`, `shopify`, `plaid`, `gocardless`, `csv_import`) to `IntegrationProvider` | Compatibility mapper, constrained by `IntegrationProvider`; does not create a connection. |
| `src/server/integrations/syncEngine.ts:86,90,348,442,564,680` | adapter registry and sync | **Owner pull path**; stores run/quarantine state, no credential creation. |
| `src/server/integrations/commandIngestion.ts:215` | `ingestExternalRecordViaCommand` | **Owner books-write path** for pulled/imported records. |
| `src/server/integrations/syncQuarantine.ts:170,210,290,355,409,424` | sync runs/exceptions, provider field | Consumer of `IntegrationProvider`; records outcomes, no connection creation. |
| `src/server/integrations/externalLinks.ts:5-23,48,79,86,132` | entity types and providers (`IntegrationProvider`, `vault`, `partner`) | **Owner external identity link** shape. |
| `src/server/integrations/evidenceIntake.ts:28,86-99,149-160,176,294,312` | `gmail`, `vault`, `vendor_portal`; link provider `gmail` | **Owner evidence classification/intake**; `vendor_portal` is excluded from automatic intake. |
| `src/server/integrations/evidenceIdentity.ts:13,27,32` | content hash, version, `vault:<id>:<version>` | **Owner evidence identity** helpers. |
| `src/server/integrations/gmailComposioService.ts:105,129,165-168,212-215,509-510` | `gmail` connection create/refresh, toolkit check, document tag/source | Provider adapter; calls `upsertIntegrationConnection` at `:165,212`. |
| `src/server/integrations/stripeConnectService.ts:233,257-260,294-308,503,524,579,627-767,781` | `stripe` connection create/refresh, webhook processor; external links | Provider adapter; calls `upsertIntegrationConnection` at `:257,305`, registers sync/webhook. |
| `src/server/integrations/stripeInvoicePayments.ts` | Stripe payment reads | Provider adapter; no connection or source-list ownership. |
| `src/server/services/plaidIngest.ts:39,130,213,259` | bank line `source: 'plaid'`, external link `provider: 'plaid'` | Plaid bank-feed path; uses `banks`/`bankLines` and `externalEntityLinks`, not `integrationConnections`. |
| `src/server/services/openItemImportService.ts:92,124` | external link `provider: 'csv_import'` | CSV open-item import path; link only, no connection row. |
| `src/server/commands/integrations.ts:30-31,646` | registers `stripe` and `gmail` sync adapters; `conn.provider !== 'gmail'` guard | Provider command surface; not a second provider list. |
| `src/server/services/onlinePaymentAccount.ts:7,11` | reads Stripe connection from vault | Consumer. |
| `src/components/platform/ApiHubIntegrations.tsx:262,360,386,452,518` | displays `conn.provider`; `gmail` actions | UI consumer; reads server-returned connections. |
| `src/lib/agentPartnerContract.ts:138-140` | `partner-upload`, source pattern | **Owner partner evidence source list**. |
| `src/server/auth/agentGrant.ts:249,266-267,380` | validates/defaults grant sources from contract | Grant owner; no independent source list. |
| `src/server/services/agentPartnerEvidence.ts:88,223-224` | validates submitted source against pattern and grant | Consumer/enforcer. |
| `src/server/services/agentBooks.ts:77`, `agentPartner.ts:220`, `agentOperations.ts:471`, `partnerRecordView.ts:14`, `agentPartnerEvidence.ts:148` | partner report/record `source` fields | Partner read/evidence consumers, not source creation. |
| `src/server/services/vendorUploadService.ts:12,156` | `vendor_portal` document source | Supplier upload intake/refusal, not an outside connector. |
| `src/server/services/bankLineMatchService.ts:65`, `retentionService.ts:15`, `recurringService.ts:96-99`, `mailer.ts:32-142`, email/onboarding services | unrelated `source` labels (bank line, mail provider, retention) | Not integration/evidence source creation. |

### Search used

`rg -n "INTEGRATION_PROVIDERS" src scripts` returns only the owner list, the webhook allow-check and one addability-doc test. `rg -n "collection\\('integrationConnections'\\)" src --glob '!src/tests/**'` returns reads/updates in commands, sync, webhook, quarantine, vault and Stripe, plus `upsertIntegrationConnection` as the only creation path; `accountMergeService.ts:126` updates metadata only. Provider adapters without a full connection implementation (`plaid`, `csv_import`) use the external-link path and stay listed in `INTEGRATION_PROVIDERS` because webhook/provider validation is shared.

## 2. Models

### Real owners

| What is owned | Real owner (file:line) | Why it is the owner |
|---|---|---|
| Priced model rows and cost calculation | `src/lib/ai/modelPricing.ts:36-54` (`MODEL_PRICES`), `:56` (`priceOn`), `:64` (`callCostCents`) | A model without a dated price row is not approved; `assistantModels.isApprovedModel` calls `priceOn` at `assistantModels.ts:43`. |
| Assistant/OCR/setup model configuration, approval and routing | `src/server/services/assistantModels.ts:33-37` (`DEFAULT_ASSISTANT_MODELS`), `:39` (`isGeminiModel`), `:42-49` (`isApprovedModel`), `:55-59` (`receiptEnv`), `:62-72` (`assistantModels`), `:75-83` (`setupModel`), `:121-152` (routed clients) | One door for active model names, env configuration, pricing check, provider reachability and client choice. Missing/invalid configuration returns unavailable; never falls back to another provider. |
| Active turn model choice and fallback | `src/server/services/assistantModels.ts:96-115` (`chooseModel`), consumed by `assistantTurnHandler.ts:387-391,603`; OCR by `receiptOcr.ts:18,172`; setup by `setupPlanRoutes.ts:10` | Consumers ask the owner; they do not name or configure models. |
| Provider transport | `src/server/services/openAiCompatibleClient.ts:102`; `src/server/services/aiGateway.ts:12,59,104,143` | Transport, payload allow-list, trace and retry wrappers used by the owner's routed clients. `assistantModels.ts:135-152` selects Gemini vs OpenAI-compatible transport. |
| Environment key | `src/server/config/env.ts:34` (`GEMINI_API_KEY`); `src/server/services/assistantModels.ts:46-80` (`ASSISTANT_MODEL_*`) | One environment surface; `assistantTurnHandler.ts:117-122` builds the Gemini client and passes it to `routedModelClient`. |
| Legacy OCR admission boundary | `src/server/routes/aiRoutes.ts:16` (`OcrTask = ['parse-receipt', 'read-document']`), `:35-38`, `:58-59` (all other legacy tasks return `LEGACY_AI_UNAVAILABLE`), `server.ts:150-151` mounts both aliases | The only live route admission for `AIBackendService`; legacy direct-Gemini tasks are refused before provider use or charge. |

### Every naming place

| file:line | Model name(s) / action | Role |
|---|---|---|
| `src/lib/ai/modelPricing.ts:37-53` | `deepseek-v4p1-flash-1214`, `hy4-flash`, `gpt-6-luna`, `gpt-6.1-terra`, `gemini-2.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.8-flash` (two dated rows), `glm-5.3-flash`, `glm-5.3-flashx`, `glm-5.3`, `glm-4.6v`, `glm-ocr` | **Owner priced catalog**; model names and dates are data here. |
| `src/server/services/assistantModels.ts:33-37` | defaults `simple: 'gpt-6-luna'`, `strong: 'gpt-6.1-terra'`, `ocr: 'gpt-6-luna'` | **Owner defaults**; env overrides only through `assistantModels()`/`setupModel()`. |
| `src/server/services/assistantModels.ts:39,43-48` | Gemini pattern/reachability check | **Owner approval rule** (must be priced, and Gemini or an HTTPS compatible endpoint must be configured). |
| `src/server/services/assistantModels.ts:68-70,76-80,125` | env names `ASSISTANT_MODEL_SIMPLE`, `_STRONG`, `_OCR`, `_SETUP`, `_SETUP_THINKING`, `_SETUP_SECONDS`, `_BASE_URL`, `_API_KEY`, `_OCR_BASE_URL`, `_OCR_API_KEY` | **Owner configuration**; no other module reads these for model selection. |
| `src/server/services/assistantModels.ts:121-152` | `routedModelClient`, `routedOcrModelClient`, `routedSetupModelClient` | **Owner routing**; permit-list check at `:128` refuses unconfigured model names. |
| `src/server/services/assistantTurnHandler.ts:117-122,387-391,603` | Gemini client construction; routed client; `chooseModel` | Consumer; passes configured models to the owner rule. |
| `src/server/services/receiptOcr.ts:4-5,18,172` | OCR model from `assistantModels()` | Consumer. |
| `src/server/routes/setupPlanRoutes.ts:10` | `routedSetupModelClient`, `setupModel` | Consumer. |
| `src/server/services/aiGateway.ts:12,29,59,104,143` | `AI_TASK_FIELDS`, `allowedPayload`, `tracedClient`, `withModelRetry`, `withBusyRetry` | Transport/observation policy; names tasks, not models. |
| `src/server/services/aiBackendService.ts:41,92,137,178,206,236,298,341,377,491,517` | direct hard-coded `gemini-3.8-flash` (7 occurrences: `:41,92,137,178,206,236,377`) and `gemini-2.5-flash` (4: `:298,341,491,517`) | **Legacy duplicate model naming — left in place.** The live OCR branch at `:261-289` uses `routedOcrModelClient(gemini)` at `:272`; the other tasks are refused by `aiRoutes.ts:58-59` and pinned by security/tests (see retirement section). |
| `src/server/routes/aiRoutes.ts:16,35-38,58-59,69` | admits only `parse-receipt`/`read-document`; calls `AIBackendService.processTask` | Admission boundary; no model names. |
| `src/server/routes/brainRoutes.ts:14-20` | legacy `analyze` endpoint returns `LEGACY_AI_UNAVAILABLE`; no model call | Legacy door left because API docs, route tests and authz tests still name it. |
| `src/services/aiService.ts:69,72,115,128,136,149,157,174,211,220` | client default label `'Gemini 3.8 Flash (Default)'`, `/api/ai/process` tasks | Client consumer; tasks other than OCR are refused by the server and degrade to local fallbacks. |
| `scripts/receipt-model-eval.ts:4,15`; `scripts/setup-eval.ts:4,57,61`; `scripts/assistant-model-eval.ts:5-7,246-247,265`; `scripts/assistant-complex-eval.ts:9,118`; `scripts/assistant-replay.ts:7,233,240,244` | eval examples/defaults (`gpt-6-luna`, `gpt-6.1-terra`, `hy4-flash`, legacy `gemini-2.5-flash` comparison) | Evaluation scripts only; they pass candidate names to the configured endpoint/pricing check and do not create runtime models. |
| `src/tests/assistant-speed-sbx2.test.ts`, `figure-check.test.ts`, `assistant-model-eval.test.ts`, `cr4-ocr-provider.test.ts`, `e51-attachment-ocr-search.test.tsx`, `cmd1-protocol-boundaries.test.ts`, `security-sec13l-outbound-and-sql-surfaces.test.ts:87` | tests/examples of configured models, OCR provider, refusal of legacy tasks and outbound-call pin (11 calls in `aiBackendService.ts`) | Tests are consumers/baselines, not model creation. |

### Search used

`rg -nE "gpt-[0-9]|claude-|gemini-|glm-[0-9]|hy4-|deepseek-|sonnet|opus|haiku" src scripts --glob '!src/tests/**'` finds model names only in `modelPricing.ts`, `assistantModels.ts` defaults, legacy `aiBackendService.ts`, and eval scripts. No other runtime module names a model.

## 3. Commands

### Real owners

| What is owned | Real owner (file:line) | Why it is the owner |
|---|---|---|
| Command definition shape, roles, name rule, duplicate refusal | `src/server/commands/registry.ts:5,12-66` (`CommandRegistry.register/get/list/listAdmitted/names`) | One registry validates dotted names, roles, descriptions/refusals and duplicate registration. |
| Built-in command set | `src/server/commands/defaultRegistry.ts:9-29` (`createDefaultCommandRegistry`), `:32` (`commandRegistry`) | One process-wide registry builds from four barrels + extension commands. |
| Domain barrels | `src/server/commands/barrels/accountingCommands.ts`, `documentAndPartyCommands.ts`, `inventoryAndAssetCommands.ts`, `workspaceAndPlatformCommands.ts` | Each command is imported and exported once here; this is the add/remove door for a built-in command. |
| Built-in command definitions (85 files, 270 commands) | Appendix A below; every `name: 'area.action'` line and the two `stockCommand('inventory.adjust'|'inventory.count')` calls | Each command is created once at its definition line. Service-located definitions (`accountArchiveService.ts:346`, `rememberedDecisions.ts:261,299`) and extension commands (`extensions/loans/loansCommands.ts:34`, `extensions/verticalAccounting/verticalAccountingCommands.ts:53,157`) enter through the same barrels/extension registry. |
| Extension command ownership | `src/extensions/loader.ts:18-21,27-68` (`BUILT_IN_EXTENSIONS`, `ExtensionRegistry`, `commands()`, `ownerOfCommand()`) | One extension registry rejects duplicate command names and feeds `defaultRegistry.ts:25-27`; publishing bridge at `src/server/extensions/postingBridge.ts:28-74`. |
| Client invocation door | `src/server/routes/commandRoutes.ts:38-98` (`createCommandRouter`), `server.ts:139` mount, `src/lib/runCommand.ts`, `src/services/commandTransportService.ts:79-89` (`serverCommandTransport`) | One typed HTTP command route resolves the registry, validates envelope/workspace, previews and executes. |
| Command execution/permission logic | `src/server/utils/commandExecutor.ts` (`executeCommand`, `previewCommand`, `parseCommandInput`), `src/server/commands/types.ts`, `src/server/auth/apiAuthenticate.ts:10,34` | One executor enforces role, scope, period lock, plan limit, idempotency and audit; API-key auth reads the same registry. |
| Generated client catalog | `scripts/generate-commands.ts:203-266,308-317` writes `src/lib/commands.generated.ts`, `src/lib/commandManifests.generated/*.ts`, `src/lib/commandSchemas.generated/*.ts`, `sdk/commands.generated.ts`, `assistant/tools.json`, `assistant/systemPrompt.generated.ts` | Generated only from `commandRegistry`; `npm run commands:generate` is the refresh. Consumers: `src/lib/commandByName.ts:29-30`, `src/lib/commandFormSchema.ts:22,67`, `src/server/openapi.ts:3-26`. Generated files are not a second owner. |

### Other places that name commands (policy, transport, callers)

| file:line | Command names / purpose | Role |
|---|---|---|
| `src/server/services/agentOperations.ts:48-53` (`STEP_AREAS`), `:54-56` (`EXTRA_STEPS`), `:57-61` (`HIGH_RISK_STEPS`), `:62-67` (`STEP_DENIED`), `:68` (`SNAPSHOT_UNDO_DENIED`) | Draftable Flo command areas/overrides/denials; `sandbox.review` at `:173` is a synthetic scope guard, `reports.read` at `:395` is a partner operation | **Policy owner for C01/C02 draft surface**, not a command creator; all listed command names resolve through `commandRegistry` (see retirement proof). |
| `src/server/commands/reviewManifest.ts:30-38` (`isBulkExcludedCommand`) | Money movement, payroll, filing and access command exclusions | Section F bulk-approval policy; fails closed for unknown commands via `commandRegistry.get` at `:31`; every literal resolves in the registry. |
| `src/services/commandTransportService.ts:190-333` | Guest/sample IndexedDB handlers: `invoice.create/update/delete`, `estimate.convert`, `bill.*`, `creditnote.*`, `vendorcredit.*`, `customer.create/update/balance`, `vendor.create/update/balance`, `chartaccount.create`, `autorule.learn` | Browser-local sample transport only (`src/lib/commandTransport.ts:169-202`); not a live-book creation door; missing commands refuse cleanly. |
| `src/lib/commandTransport.ts:78-167` | Server transport posts `/api/v1/commands/:name` | Consumer of the shared route. |
| `src/server/routes/aiRoutes.ts:16,58-59`; `src/server/routes/brainRoutes.ts:15-20`; `src/server/routes/*Routes.ts` imports from `src/server/commands/*` | Legacy/dedicated commands and disabled AI routes | Route-level adapters call `executeCommand`/`previewCommand` or a command's exported definition; they do not define a second registry. Examples: `paymentRoutes.ts:23`, `documentPostRoutes.ts:2`, `inventoryRoutes.ts:37`, `workspaceRoutes.ts:32-49`, `metricsAuditRoutes.ts:21`. |
| `src/lib/agentPartnerContract.ts:32-43` (`PARTNER_OPERATIONS`), `:88-91` (`PARTNER_PROHIBITED_OPERATIONS`) | Partner API operation names (`capabilities.read`, `reports.read`, `books.read`, `evidence.submit`, `bills.propose`, `drafts.prepare`, `drafts.record`, `work.request`, `support.report`, `status.read`) | **Contract owner for partner operations**, not book commands; partner actions delegate to `runPartnerOperation`/`agentOperations` and never bypass the command registry. |
| `src/server/services/partnerPolicy.ts:22-85` | `PARTNER_PLAN_OPERATIONS`, writer/two-step checks over `PARTNER_OPERATION_NAMES` | Partner policy consumer; no independent list. |
| `src/server/integrations/mcpAdapter.ts:115-135,138-225` | MCP tool names from `PARTNER_MCP_TOOL_NAMES`; tool handlers translate to partner service | Translation layer; no second command implementation. |
| `src/components/**/*.tsx` calls such as `runNamedCommand('integration.*')`, `runNamedCommand('assistant.makerule')`, `runNamedCommand('assistant.forgetremembered')`, `runNamedCommand('account.importarchive')`, `runNamedCommand('loan.payment')`; examples: `ApiHubIntegrations.tsx:197,247,272`, `OnlinePaymentsSettings.tsx:67,105,110,115`, `RuleOffers.tsx:30`, `RememberedChoices.tsx:67`, `AccountArchive.tsx:95`, `LoansView.tsx:268` | UI callers | Consumers of generated manifest/route; they do not create commands. |
| `src/server/commands/reviewManifest.ts:31`; `src/tests/fixtures/registeredCommands.ts`; `src/tests/fixtures/sec13PinnedCommandPolicy.ts` | Registered/pinned command fixtures | Test baselines/consumers; not owners. |

### Search used

- Definition search: `rg -n "name: '[a-z][a-z0-9]*\\.[a-z][a-z0-9]*'" src/server/commands src/server/services/accountArchiveService.ts src/server/services/rememberedDecisions.ts src/extensions --glob '*.ts'` plus the `stockCommand('inventory.adjust'|'inventory.count')` helper calls. After removing the non-command example `receipt.jpg` (`attachments.ts:196`), every definition resolves to one unique name; the 270 names in `src/lib/commandManifests.generated/*.ts` match the 270 names and lines in Appendix A (including the two `stockCommand` helper names and the three service-located commands).
- Registry consumers: `rg -n "commandRegistry|createDefaultCommandRegistry|extensionRegistry.commands" src/server src/lib src/services` finds only the owner, routes, auth, OpenAPI, assistant/agent policy, review/sandbox and ingestion paths.
- Policy check: `agentOperations.ts` names `sandbox.review` and `reports.read`, which are not book commands (scope guard and partner operation); all other dotted names in that file exist in the 270-name manifest. `reviewManifest.ts` policy names all exist in the manifest.

### Appendix A — every command definition and line

Format: `area.action@line` in the defining file.

| File | Command names at lines |
|---|---|
| `src/extensions/loans/loansCommands.ts` | loan.payment@34 |
| `src/extensions/verticalAccounting/verticalAccountingCommands.ts` | lease.capitalize@53, revenue.recognize@157 |
| `src/server/commands/account.ts` | account.makerecoverycodes@23, account.userecoverycode@79, account.setnotificationemail@157 |
| `src/server/commands/alerts.ts` | alerts.update@28 |
| `src/server/commands/apiKeys.ts` | apikey.provision@62, apikey.revoke@160, apikey.rename@220, user.aikeyset@273, user.aikeyremove@318, apikey.revokepersonal@367 |
| `src/server/commands/assets.ts` | asset.dispose@54, asset.undispose@90, asset.transfer@128, asset.undotransfer@158, asset.placeservice@189, asset.undoplaceservice@219, asset.costaddition@274 |
| `src/server/commands/attachments.ts` | document.save@64, document.remove@228 |
| `src/server/commands/audit.ts` | auditlog.append@43 |
| `src/server/commands/autoRules.ts` | autorule.create@124, autorule.update@167, autorule.delete@194, autorule.group@220, autorule.recordhits@262 |
| `src/server/commands/bankFeeds.ts` | bank.reconnect@20 |
| `src/server/commands/billingCompute.ts` | billing.recordcompute@54 |
| `src/server/commands/bootstrap.ts` | user.provision@38, workspace.create@111 |
| `src/server/commands/budgetControl.ts` | workspace.budgetcontrol@13 |
| `src/server/commands/budgetEditors.ts` | workspace.budgeteditors@22 |
| `src/server/commands/budgets.ts` | budget.save@62, budget.delete@129 |
| `src/server/commands/chartAccounts.ts` | chartaccount.update@100, chartaccount.create@223, chartaccount.delete@314, chartaccount.register@410 |
| `src/server/commands/clientQueries.ts` | query.ask@31, query.reply@74, query.close@113 |
| `src/server/commands/consolidation.ts` | consolidation.verify@148, consolidation.posteliminations@620 |
| `src/server/commands/contactBalances.ts` | customer.balance@125, vendor.balance@135 |
| `src/server/commands/correctCurrency.ts` | workspace.correctcurrency@58 |
| `src/server/commands/customers.ts` | customer.create@116, customer.update@166, warranty.update@292 |
| `src/server/commands/deepAudit.ts` | audit.deep@12 |
| `src/server/commands/dimensions.ts` | workspace.dimensionnode@279, workspace.dimensionaxes@345, workspace.dimensionnodesmigrate@420, workspace.dimensionnodes@489 |
| `src/server/commands/documentAdjustments.ts` | invoice.writeoff@35, invoice.writeoffreverse@74, bill.spread@117, bill.spreadundo@147, invoice.spread@178, invoice.spreadundo@208 |
| `src/server/commands/documentPost.ts` | document.post@29 |
| `src/server/commands/documents.ts` | invoice.create@422, bill.create@423, creditnote.create@469, vendorcredit.create@470, invoice.update@472, bill.update@473, creditnote.update@474, vendorcredit.update@475, invoice.delete@477, bill.delete@478, creditnote.delete@479, vendorcredit.delete@480 |
| `src/server/commands/employees.ts` | employee.create@120, employee.update@176 |
| `src/server/commands/entityProfiles.ts` | savedlist.entityprofiles@21 |
| `src/server/commands/entryLinks.ts` | entrylink.create@28, entrylink.remove@83 |
| `src/server/commands/estimates.ts` | estimate.save@84, estimate.status@164, estimate.convert@505, estimate.dropship@725 |
| `src/server/commands/factSources.ts` | savedlist.facts@20 |
| `src/server/commands/floMemory.ts` | assistant.setmemory@29, assistant.forgetmemory@59 |
| `src/server/commands/groups.ts` | groups.create@82, groups.update@152, groups.delete@213, groups.share@267, groups.unshare@326, groups.setlinemerges@379, groups.keeprates@443, groups.closestatus@510, groups.closeperiod@548 |
| `src/server/commands/importMaps.ts` | workspace.importmap@70, workspace.restoremaps@119 |
| `src/server/commands/integrations.ts` | integration.sync@87, integration.retryexception@175, integration.dismissexception@257, integration.stripeconnectstart@360, integration.stripeconnectrefresh@449, integration.stripeaccounts@522, integration.gmailconnectstart@585, integration.gmailconnectrefresh@657, integration.gmaildisconnect@703 |
| `src/server/commands/inventoryFlow.ts` | inventory.stockpolicy@62, inventory.deliver@161, inventory.return@198, inventory.undodelivery@234, inventory.transfer@280, inventory.stockclosing@323, inventory.landedcost@402, inventory.landedcostundo@444, inventory.consignmentmove@486 |
| `src/server/commands/inventoryItems.ts` | inventoryitem.save@180, inventoryitem.field@257, inventoryitem.delete@301, inventory.categoryrename@367 |
| `src/server/commands/inventoryStock.ts` | inventory.cogs@54, inventory.adjust@225, inventory.count@232, inventory.revalue@266 |
| `src/server/commands/invites.ts` | invite.accept@55 |
| `src/server/commands/journalEdit.ts` | journal.edit@42, journal.delete@153 |
| `src/server/commands/journalIntercompany.ts` | journal.intercompany@258 |
| `src/server/commands/journalReverse.ts` | journal.reverse@52 |
| `src/server/commands/ledger.ts` | journal.create@68 |
| `src/server/commands/ledgerBulk.ts` | journal.bulk@51 |
| `src/server/commands/moveCurrency.ts` | workspace.movecurrency@133, workspace.reopenmoved@243 |
| `src/server/commands/notifications.ts` | notification.read@29 |
| `src/server/commands/numbering.ts` | numbering.update@37 |
| `src/server/commands/payments.ts` | payment.receive@138, payment.creditapply@237, payment.creditrefund@282, payment.creditsautoapply@325, payment.deposit@375, payment.apply@415, payment.void@462 |
| `src/server/commands/payroll.ts` | payroll.run@66, payroll.undo@120, payroll.posting@148, payroll.approval@180, payroll.approve@210, payroll.reject@246, payroll.import@298 |
| `src/server/commands/periods.ts` | period.yearclose@96, period.balancesrebuild@194, period.fxrevaluation@238, period.fxrevaluationundo@285, period.close@335, period.reopen@386, period.unlock@420, period.relock@451, period.signoff@498, period.closesteps@543, period.depreciation@593 |
| `src/server/commands/plainRecords.ts` | record.save@115, record.delete@188 |
| `src/server/commands/presence.ts` | presence.beat@40, presence.leave@74 |
| `src/server/commands/projects.ts` | project.delete@44, project.restore@108, project.create@182 |
| `src/server/commands/reconciliations.ts` | reconciliations.reconcile@79, reconciliations.clear@145, reconciliations.bankline@209, reconciliations.complete@258, reconciliations.banklinepay@332, reconciliations.banklinesplit@418, reconciliations.bankrules@493 |
| `src/server/commands/records.ts` | record.fields@98 |
| `src/server/commands/returns.ts` | rma.request@29, rma.move@87 |
| `src/server/commands/rulePatterns.ts` | autorule.learn@48, autorule.reset@146 |
| `src/server/commands/ruleRecording.ts` | autorule.recordalone@32 |
| `src/server/commands/savedLists.ts` | savedlist.allocationrules@80, savedlist.pricelists@105, savedlist.salesreps@130, savedlist.taxprofiles@155, savedlist.roledashboard@179, savedlist.approvaldelegate@203, savedlist.paymenttype@230, savedlist.customergroup@254 |
| `src/server/commands/scheduledWork.ts` | workspace.scheduledwork@32 |
| `src/server/commands/sellerBilling.ts` | seller.provisionclient@78, seller.saveplan@197, seller.meteringpreview@286, seller.meteringrun@338 |
| `src/server/commands/stages.ts` | stages.define@16, stages.move@56 |
| `src/server/commands/support.ts` | support.ticket@73, support.message@138, support.status@195 |
| `src/server/commands/supportThreads.ts` | support.reply@73, support.platformstatus@118, support.tags@148 |
| `src/server/commands/tagAndTax.ts` | tag.change@31, tax.file@72 |
| `src/server/commands/tasks.ts` | tasks.create@38, tasks.status@119, tasks.remove@178 |
| `src/server/commands/time.ts` | time.log@63, time.update@106, time.remove@169, time.move@200, time.invoice@276, time.rates@330 |
| `src/server/commands/transactionHousekeeping.ts` | transaction.reset@43, dimensions.migrate@115 |
| `src/server/commands/transactions.ts` | journal.recategorize@37, journal.batchupdate@89 |
| `src/server/commands/userPreferences.ts` | user.preferences@84 |
| `src/server/commands/vendorPortal.ts` | vendor.portallinkcreate@26, vendor.portallinkrevoke@85 |
| `src/server/commands/vendorUploads.ts` | vendorupload.accept@63, vendorupload.reject@156 |
| `src/server/commands/vendors.ts` | vendor.create@70, vendor.update@132 |
| `src/server/commands/watches.ts` | watches.create@14, watches.remove@60 |
| `src/server/commands/webhooks.ts` | webhook.create@128, webhook.update@228, webhook.delete@292, webhook.rotatesecret@324, webhook.test@366, webhook.replay@403 |
| `src/server/commands/workspaceAdmin.ts` | workspace.applytemplate@56, workspace.importrecords@110, workspace.undoimport@163, workspace.updaterole@208, workspace.invite@307, workspace.scheduledeletion@384, workspace.savetemplate@453 |
| `src/server/commands/workspaceApi.ts` | workspace.addmember@22, workspace.removemember@80, workspace.restorebackup@129, workspace.apicreate@142 |
| `src/server/commands/workspaceHousekeeping.ts` | account.merge@45, account.mergepreview@75, contact.merge@99, contact.delete@143, journaltemplate.save@192, journaltemplate.remove@242, security.twostep@284, security.twoperson@314, portal.linkcreate@351, portal.linkrevoke@381, estimate.signlink@407, workspace.branding@444, reportschedule.preview@493, reportschedule.send@517, workspace.brandingprofiles@558 |
| `src/server/commands/workspaceInvites.ts` | workspace.revokeinvite@34 |
| `src/server/commands/workspaceLifecycle.ts` | workspace.canceldeletion@24 |
| `src/server/commands/workspaceSettings.ts` | workspace.modules@37, workspace.openingbalances@86, workspace.setupcomplete@150, workspace.retention@187, workspace.nextnumber@243, workspace.standardcosting@297 |
| `src/server/commands/workspaceSettingsPanel.ts` | workspace.settings@119 |
| `src/server/commands/worldEliminations.ts` | consolidation.postworldeliminations@111 |
| `src/server/services/accountArchiveService.ts` | account.importarchive@346 |
| `src/server/services/rememberedDecisions.ts` | assistant.forgetremembered@261, assistant.makerule@299 |

## 4. Partners (external assistants / connected apps)

### Real owners

| What is owned | Real owner (file:line) | Why it is the owner |
|---|---|---|
| Shared partner contract: versions, operations, defaults, prohibited list, MCP tool names, reports, work kinds, source default/pattern, limits and error codes | `src/lib/agentPartnerContract.ts:1-6` (states it is the one shared contract), `:8-29`, `:32-43`, `:48-60`, `:78-112`, `:138-140`, `:170-179` | Browser-safe single contract used by server validation, settings UI and generated artifacts. |
| Grant consent, token issue/exchange, refresh, revocation, budget and live context | `src/server/auth/agentGrant.ts:36-38` collections, `:177-222` token/PKCE helpers, `:240-267` consent schema/defaults, `:331` (`consentAgentGrant`), `:437` (`revokeAgentGrant`), `:521` (`exchangeAgentGrantCode`), `:592` (`refreshAgentGrantToken`), `:610` (`assertAgentGrantUsable`), `:628` (`resolveAgentGrantContext`), `:689` (`consumeAgentGrantBudget`), `:774` (`createAgentAuthenticate`) | One grant/token owner; all partner routes/MCP use its context and checks. |
| Dynamic OAuth client registration, metadata and consent decision | `src/server/auth/agentOAuth.ts:25,62,85,99` (`registerOAuthClient`), `:124`, `:144`, `:177` (`authorizeOAuthClient`), `:222`, `:237` | One OAuth door; creates grants only by calling `consentAgentGrant`/`agentGrant.ts` and reads contract operations at `:172,193-206`. |
| Connection keys | `src/server/auth/connectionKey.ts:26-33` input schemas, `:36` (`createConnectionKey`) | One connection-key door; uses `PARTNER_KEY_OPERATIONS`, `PARTNER_SOURCES_DEFAULT`, `PARTNER_WORK_KINDS` and creates a grant through the grant owner. |
| Partner HTTP/API/OAuth routes | `src/server/routes/agentRoutes.ts:156` (`registerAgentRoutes`), `:160` (MCP handler), `:216-240` OAuth endpoints, `:267-389` partner surface routes, `:399-400` mounts under `/api/v1/agent/v1`; `server.ts:110` before workspace router | Route surface only; calls contract/grant/partner service; no separate operation implementation. |
| Remote MCP translation | `src/server/integrations/mcpAdapter.ts:1-9` (thin translation over same partner service), `:30`, `:115-135`, `:138-225`, `:240`, `:312-345` | Translates MCP tools to the same partner service; `MCP_TOOL_NAMES = PARTNER_MCP_TOOL_NAMES`; no second operation path. |
| Partner policy and plan mapping | `src/server/services/partnerPolicy.ts:22-85` | Derives allowed operations from contract, role, grant/token scope, plan, policy and sandbox admission. |
| Shared partner operations/service | `src/server/services/agentPartner.ts:1-8`, `:98` (`partnerCapabilities`), `:131` (`runPartnerOperation`), `:199` (`partnerReadReport`), `:431` (`proposePartnerBill`), `:572` (`statusViewOf`), `:586` (`partnerLimits`); supporting services `agentPartnerEvidence.ts`, `agentBooks.ts`, `agentPrepare.ts`, `agentQuestions.ts`, `agentOverview.ts`, `agentRunsOfApps.ts`, `agentWorkRequests.ts`, `agentSupportReports.ts` | One service layer used by both HTTP and MCP. `agentOperations.ts:1-8` is the shared C boundary for tool reads/drafts; partner writes still go to the review sandbox. |
| Generated partner artifacts | `scripts/generate-commands.ts:320-370` (`renderPartnerArtifacts`) and `:713-715` writes `sdk/partner-contract.generated.json`, `sdk/partner-contract-fixtures.generated.json`, `sdk/partner-client.generated.ts` | Generated only from `agentPartnerContract.ts`; never hand-edited as an owner. |

### Every naming place

| file:line | What it names / does | Role |
|---|---|---|
| `src/lib/agentPartnerContract.ts:8-29` | contract versions, token/key prefixes, API/MCP/OAuth paths, TTLs, grant days, policy version | **Owner constants**. |
| `src/lib/agentPartnerContract.ts:32-43` | ten `PARTNER_OPERATIONS` entries (names, versions, methods, paths, write flag, descriptions) | **Owner operation list**; names at `:45-46`, defaults at `:48`, key-filtered list at `:50`, explicit list at `:60`, always list at `:53`. |
| `src/lib/agentPartnerContract.ts:78-112` | `PARTNER_WORK_KINDS`, `PARTNER_MCP_TOOL_NAMES`, `PARTNER_PROHIBITED_OPERATIONS`, `PARTNER_REPORTS`, report names | **Owner work/MCP/report lists**. |
| `src/lib/agentPartnerContract.ts:138-140,142-179` | partner sources, budgets, page/evidence limits, headers, error codes and capability shapes (`:423-426`) | **Owner limits/contract shapes**. |
| `src/server/auth/agentGrant.ts:25-32,235-267,348-380,409,472,516,582,655,764` | validates/derives grants from contract; token claims; key scopes | **Grant owner**; no independent operation list. |
| `src/server/auth/agentOAuth.ts:19-21,77,172,193-206,218-250` | OAuth metadata/scopes/registration | OAuth owner; reads contract lists. |
| `src/server/auth/connectionKey.ts:21-28,45-49` | connection-key operations/work/sources | Connection-key owner; reads contract. |
| `src/server/routes/agentRoutes.ts:55-59,105-109,156-400,422` | version check, capability/operations, OAuth, partner routes, grants listing | Route consumer. |
| `src/server/integrations/mcpAdapter.ts:17-30,115-225,240,312-345` | MCP tools and server info | Translation consumer. |
| `src/server/services/partnerPolicy.ts:4-17,22-85` | plan operations, write checks, derivation | Policy consumer. |
| `src/server/services/agentPartner.ts:31-36,98-109,131,199,286,431,552-590` | capabilities, operations, reports, proposals, status, limits | Shared service consumer/enforcer. |
| `src/server/services/agentPartnerEvidence.ts:17,88,211-224` | evidence source pattern/grant check, submit | Evidence consumer. |
| `src/server/services/agentWorkRequests.ts:45,126,233,251,273,293,324,369` | work requests/schedules and grant token claims | Work-request service; reads contract/grant. |
| `src/server/services/agentOperations.ts:42-44,173,395,679` | partner plan/report checks and shared read/draft tools | C operation boundary; not partner creation. |
| `src/server/services/agentBooks.ts`, `agentPrepare.ts`, `agentQuestions.ts`, `agentOverview.ts`, `agentRunsOfApps.ts`, `agentSupportReports.ts`, `partnerRecording.ts`, `partnerRecordView.ts`, `agentPartnerErrors.ts`, `agentWaiting.ts` | partner reads/drafts/questions/runs/recording/errors | Supporting services using the owner contract/grant; no independent partner registry. |
| `src/components/platform/settings/ConnectedAppsPanel.tsx:23-24,93-95,138,157-158,338`; `ConnectionKeyCard.tsx:10,22,28,45,85`; `OAuthAuthorizePage.tsx:67,110,126`; `WorkKindChoices.tsx:3,11,16` | consent/key/OAuth UI reads contract operations/work kinds/sources | UI consumers. |
| `scripts/generate-commands.ts:10-22,320-370,713-715` | publishes filtered partner contract/fixtures/client | Generator only; imports contract. |
| `sdk/partner-contract.generated.json`, `sdk/partner-contract-fixtures.generated.json`, `sdk/partner-client.generated.ts` | generated copies of contract | Generated artifacts; never an owner. |
| `src/tests/agent-partner-contract.test.ts`, `agent-partner-routes.test.ts`, `agent-mcp.test.ts`, `agent-grant-auth.test.ts`, `outside-assistant-c-e-postgres.test.ts`, `outside-assistant-books-postgres.test.ts`, `partner-correction-own-work-postgres.test.ts`, `partner-record-limits-postgres.test.ts` | contract/route/MCP/grant/partner behaviour tests | Tests are consumers, not owners. |

### Search used

`rg -n "PARTNER_OPERATIONS|PARTNER_OPERATION_NAMES|PARTNER_SOURCES_DEFAULT|PARTNER_MCP_TOOL_NAMES|PARTNER_WORK_KINDS" src scripts --glob '!src/tests/**'` finds the contract, grant/OAuth/connection-key owners, routes/MCP, policy/services, UI consumers, and the generator. No second definition list. `rg -n "PARTNER_SOURCE_PATTERN|PARTNER_SOURCES_DEFAULT"` shows all grant/evidence source handling imports the contract default/pattern.

## 5. Retirement proof and decisions

### Retired in this PR

**None.** I found no redundant source, model, command or partner creation path that I could remove while proving no caller, test or security baseline depends on it. The candidates below were checked against the whole code and the covering tests; all remain, with the reason recorded.

### Candidate 1 — legacy direct-Gemini model branches in `src/server/services/aiBackendService.ts`

- **What looks redundant:** `processTask` has branches for `strategic-analysis`, `generate-forecast`, `analyze-trends`, `parse-query`, `parse-magic-entry`, `parse-statement`, `parse-personal-tax-profile`, `parse-business-blueprint`, `build-auto-rule` and others that name hard-coded model strings (`:41,92,137,178,206,236,298,341,377,491,517`). The live route admits only `parse-receipt` and `read-document` (`src/server/routes/aiRoutes.ts:16,58-59`), and those two use `routedOcrModelClient` at `aiBackendService.ts:271-274`.
- **Whole-code caller search:** `rg -n "processTask\\(" src scripts` returns only:
  - `src/server/routes/aiRoutes.ts:69` (only OCR tasks reach it);
  - `src/tests/e51-attachment-ocr-search.test.tsx:299` (`read-document`/`parse-receipt` mock path);
  - `src/tests/cr4-ocr-provider.test.ts:22,26,33` (OCR only);
  - `src/tests/cmd1-protocol-boundaries.test.ts:319` (mocks the method and checks legacy route refusal at `:347-350`).
  `rg -n "AIBackendService" src scripts` finds only `aiRoutes.ts:8,69`, the three tests above, `auto-rule-schema.test.ts:50` (imports the module), `f27-retry-backoff.test.ts:213` (checks retry wrapper text), `security-sec13l-outbound-and-sql-surfaces.test.ts:87` (outbound-call pin) and comments. Client callers in `src/services/aiService.ts:112-238` still call legacy tasks from UI (`MagicEntry.tsx:136`, `StatementImporter.tsx:301,375`, `AICommandCenter.tsx:61`, `AICustomBlueprint.tsx:62`, `RulesSettings.tsx:377`), but the route refuses them and the UI falls back locally.
- **Tests covering the candidates:** `cmd1-protocol-boundaries.test.ts:310-350` (OCR admitted; `strategic-analysis`, `generate-forecast`, `parse-statement` refused without a model call or charge; classification remains available); `f27-retry-backoff.test.ts:209-221` (requires `withModelRetry(tracedClient(` in `aiBackendService.ts` and the disabled brain route); `security-sec13l-outbound-and-sql-surfaces.test.ts:87` pins **11** outbound call sites in `aiBackendService.ts`; `cr4-ocr-provider.test.ts` and `e51-attachment-ocr-search.test.tsx` cover the OCR branch.
- **Decision: left.** Removing the branches would lower a security-reviewed outbound-call baseline and change the reviewed AI/trace/retry file; the project rule forbids weakening a baseline or skipping/rewriting that security evidence without independent review. The legacy tasks are already refused at the route. Migrating/removing the whole legacy service and its client fallbacks needs a separate security-reviewed change, not this map.

### Candidate 2 — disabled `/api/v1/brain/analyze` legacy route

- **Caller search:** `rg -n "brain/analyze" src` finds `src/server/routes/brainRoutes.ts:15`, API Hub documentation/caller UI (`ApiHubArchitecture.tsx:49`, `useApiHubModel.ts:370,545`, `ApiHubCoreDocs.tsx:64,152-172`) and tests (`security-sec13i-reports-analytics-and-devapi-routes.test.ts:123`, `security-sec13j-all-commands-and-boundaries.test.ts:329`, `cmd1-protocol-boundaries.test.ts:372`). `rg -n "brain/classify" src` additionally finds live classification callers, so the route file cannot be removed as a unit.
- **Tests covering it:** `cmd1-protocol-boundaries.test.ts:372-380` asserts `LEGACY_AI_UNAVAILABLE`; `server-polish-827.test.ts:42` and `f27-retry-backoff.test.ts:216-220` pin the disabled model-call path; authz/security route tests still exercise the route.
- **Decision: left.** It is still a named API contract and tested refusal; removing it would delete a public route and its test coverage, not a proven-unused duplicate.

### Candidate 3 — dedicated per-command HTTP routes and guest transport maps

- **Caller search:** `rg -n "commandRegistry" src/server src/lib src/services` finds the owner (`defaultRegistry.ts`), shared route (`commandRoutes.ts`), executor/auth (``apiAuthenticate.ts``), OpenAPI, assistant/agent policy, review/sandbox and ingestion paths. Dedicated routes import command definitions and call `executeCommand`/`previewCommand` (examples in the command table above); UI components call `runNamedCommand('/api/v1/commands/...')` or dedicated routes. `rg -n "guestCommandTransport" src` finds `commandTransportService.ts:190,340` and `useEntityOperations.ts:32`; `GuestCommandTransport` is the sample-workspace local path (`src/lib/commandTransport.ts:169-202`).
- **Tests covering them:** command/route suites (`src/tests/commands.test.ts`, `cmd1-command-contract.test.ts`, `cmd1-protocol-boundaries.test.ts`, `commands-generated.test.ts`, `security-sec13j-all-commands-and-boundaries.test.ts`), plus `agent-operations-boundary.test.ts` for the assistant policy and the existing UI/guest tests. All 270 definitions match the generated manifests; policy sets in `agentOperations.ts` and `reviewManifest.ts` resolve to existing commands (only the synthetic `sandbox.review` scope guard and partner operation `reports.read` are non-commands).
- **Decision: left.** The dedicated routes and guest handlers have live UI/test callers and are execution adapters, not duplicate command definitions. No command definition is duplicated outside the barrels/extension registry (the two service-located definitions and extension commands are imported into the barrels; Appendix A lists all of them).

### Candidate 4 — integration provider list entries without a full connection adapter

- **What looks redundant:** `INTEGRATION_PROVIDERS` contains `quickbooks`, `xero`, `shopify`, `gocardless`, `plaid`, `csv_import` and `custom`; only `stripe` and `gmail` currently have both a connection creator and sync adapter in `src/server/commands/integrations.ts:30-31`. Plaid uses bank feeds (`plaidIngest.ts:39,130,213,259`), CSV open-item import uses external links (`openItemImportService.ts:92,124`), and others have webhook/signature support or are reserved provider labels.
- **Caller search:** `rg -n "INTEGRATION_PROVIDERS" src scripts` returns only `connectionVault.ts:5-17`, `inboundWebhookGateway.ts:6,68-70` and `src/tests/i1319-addability-docs.test.ts:35` (asserts the addability doc names the owner constants). `rg -n "collection\\('integrationConnections'\\)" src --glob '!src/tests/**'` shows creates only through `upsertIntegrationConnection`; `accountMergeService.ts:126` updates metadata only. `rg -n "provider: '(plaid|csv_import|quickbooks|xero|shopify|gocardless)'" src/server` finds only the Plaid ingest and CSV link sources above.
- **Tests covering them:** `i1319-addability-docs.test.ts`, `int1-gateway-sync-and-ingestion.test.tsx`, `evt1-commands-and-int1-foundation.test.tsx`, `security-sec13ab-admin-and-public-routes.test.ts`, `i1316-phase0-hardening.test.ts`, `dedup-1228-integration-ownership.test.ts` and the addability doc contract.
- **Decision: left.** These are validated provider labels and compatibility paths, not unused code. Removing labels would change the webhook allow-list and the documented addability contract; adding/retiring a real adapter needs its own migration evidence.

### Candidate 5 — `agentOperations.ts` policy command sets

- **Caller search:** `rg -n "STEP_AREAS|EXTRA_STEPS|HIGH_RISK_STEPS|STEP_DENIED|SNAPSHOT_UNDO_DENIED" src` finds only `agentOperations.ts` (definitions and `admittedStep`/`draftableCommands` consumers); tests in `agent-operations-boundary.test.ts`, `flo-tool-boundary.test.ts`, `flo15-policy-layout-steps.test.ts` and related Flo suites cover the policy. All dotted command names in the file except `sandbox.review` (`:173`, synthetic period-lock scope guard) and `reports.read` (`:395`, partner operation) exist in the 270-name registry manifest.
- **Decision: left.** This is the section C policy owner (which commands Flo may draft/deny and risk overrides), not a command-creation list. Replacing the explicit policy sets with generated data would change permission policy and needs its own approved change.

### Candidate 6 — partner contract/generator copies

- **Caller search:** contract exports are read by the owners/consumers listed in section 4; generated `sdk/partner-*.generated.*` files are written only by `scripts/generate-commands.ts:713-715` and read by external samples/tests. No server route or MCP handler reads the generated JSON as its source of truth; routes/MCP import `src/lib/agentPartnerContract.ts`.
- **Tests covering them:** `agent-partner-contract.test.ts`, `agent-mcp.test.ts`, `agent-partner-routes.test.ts`, `outside-assistant-c-e-postgres.test.ts` and the SDK tests.
- **Decision: left.** Generated artifacts are published outputs, not an alternate owner. No duplicate partner operation or grant door was found.

### Why no source/model/command/partner was added or changed

H07 is the door and clean-up. This PR adds only this evidence map. It does not touch permissions, role checks, limits, generated baselines, security pins, tests or timeouts.

## Verification for this PR

Changed file: `docs/H07-EVIDENCE.md` only. No code or test was changed, so no unit suite was widened. `npm run ready` ran the 24 whole-documentation guard tests: **164 passed, 0 failed; 3 skipped because no test database is configured**. `git diff --check` passed. Typecheck/ESLint are skipped for a documentation-only change by `scripts/ready.mjs`; the PR's CI runs the normal set.

