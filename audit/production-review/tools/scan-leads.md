# Automated lead scan — production files not reviewed by the 2026-11-22 audit

Files scanned: 2083 (1996 code, 66 migrations).

| Rule | Leads |
|---|---|
| S1 fixed /100 or *100 on a cents value (currency-unaware scale) | 68 |
| S2 Math.round(x * 100) from a float amount | 41 |
| S3 money ?? / || fallback to a second field | 12 |
| S4 SQL text built with ${} interpolation | 96 |
| S5 toISOString().slice(0, 10) (UTC day, can be yesterday/tomorrow locally) | 47 |
| S6 new Date("YYYY-MM-DD"-like) parse of a stored date | 6 |
| S7 .sort() with no comparator | 3 |
| S8 dangerouslySetInnerHTML / eval / new Function | 2 |
| S9 empty catch block | 0 |
| S10 Math.random in server or id/token code | 23 |
| S11 parseFloat on a money value | 21 |
| S12 floating money sum (reduce with + on amount / 100) | 0 |
| M1 table created with no ENABLE ROW LEVEL SECURITY anywhere | 2 |
| M2 policy USING (true) / WITH CHECK (true) | 1 |
| M3 SECURITY DEFINER without a fixed search_path | 2 |
| M4 grant to anon/public | 0 |

## S5 toISOString().slice(0, 10) (UTC day, can be yesterday/tomorrow locally)

- `scripts/check-dependency-audit.ts:157` — `export function parseAuditAllowlist(rawJson: string, todayIso = new Date().toISOString().slice(0, 10)): AuditAllowlistEntry[] {`
- `scripts/check-rule-sources.ts:17` — `const today = new Date().toISOString().slice(0, 10);`
- `scripts/load-test.ts:107` — ``Measured ${new Date().toISOString().slice(0, 10)} on the local test database (PostgreSQL 16, no network), one workspace with ${count.toLocaleString('en-US')} e`
- `scripts/load/post-invoice.js:38` — `date: new Date().toISOString().slice(0, 10),`
- `scripts/load/post-invoice.js:39` — `dueDate: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString().slice(0, 10),`
- `scripts/rule-pack-diff.ts:35` — `const today = new Date().toISOString().slice(0, 10);`
- `scripts/scorecard.ts:10` — `const today = new Date().toISOString().slice(0, 10);`
- `scripts/tax-table-validation.ts:13` — `return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v;`
- `src/lib/assetMaintenance.ts:16` — `return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;`
- `src/lib/calendarDate.ts:301` — `return d.toISOString().split('T')[0];`
- `src/lib/cashForecast13Week.ts:125` — `return new Date(`${ymd}T00:00:00Z`).toISOString().slice(0, 10) === ymd;`
- `src/lib/commentThreads.ts:109` — `const day = (d: Date) => d.toISOString().slice(0, 10);`
- `src/lib/commentThreads.ts:115` — `return at.toISOString().slice(0, 10);`
- `src/lib/customFields.ts:31` — `return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;`
- `src/lib/editableValues.ts:58` — `const bad = field === 'date' ? !value || (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== valu`
- `src/lib/editableValues.ts:59` — `: Boolean(value) && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value);`
- `src/lib/excelExport.ts:140` — `return d.toISOString().slice(0, 10);`
- `src/lib/expectedBills.ts:30` — `const fromDayNumber = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);`
- `src/lib/migrationImport.ts:35` — `return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;`
- `src/lib/ownerAdvisor.ts:43` — `return new Date(ms + Math.round(days) * 86_400_000).toISOString().slice(0, 10);`
- `src/lib/partyPeriodSummary.ts:12` — `const previousDay = new Date(new Date(`${period.startDate}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0,10);`
- `src/lib/paymentMethodFlows.ts:33` — `return !Number.isNaN(time.getTime()) && time.toISOString().slice(0, 10) === day ? day : null;`
- `src/lib/practiceAutomation.ts:463` — `asOfDateIso = new Date().toISOString().slice(0, 10),`
- `src/lib/recurringEstimates.ts:106` — `const expiry = new Date(Date.parse(`${date}T00:00:00Z`) + validityDays * DAY_MS).toISOString().slice(0, 10);`
- `src/lib/registrationThresholdWatch.ts:148` — `return new Date(Date.parse(`${day}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);`
- `src/lib/registrationThresholdWatch.ts:169` — `const startDate = new Date(Date.parse(`${priorAnniversary}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);`
- `src/lib/reportCustomPeriod.ts:3` — `const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number(value.slice(0, 4)) >= 1900 && Number(value.slice(0, 4)) <= 2999 && new Date(`${valu`
- `src/lib/statementScope.ts:15` — `const realDay = (s: string) => DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;`
- `src/lib/tax/gsaPerDiemImport.ts:86` — `if (new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) {`
- `src/lib/tax/usFilingCalendar.ts:112` — `const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);`
- `src/lib/warehouseRecordUtils.ts:27` — `return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;`
- `src/server/commands/consolidation.ts:38` — `const effectiveDate = input.asOfDate || new Date().toISOString().slice(0, 10);`
- `src/server/commands/periods.ts:40` — `return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;`
- `src/server/commands/periods.ts:48` — `return new Date(base + 86400000).toISOString().slice(0, 10);`
- `src/server/jobs/standaloneScheduler.ts:26` — `const today = now.toISOString().slice(0, 10);`
- `src/server/reports/reportOpening.ts:24` — `export const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);`
- `src/server/routes/accountRoutes.ts:143` — `res.setHeader('Content-Disposition', `attachment; filename="${BRAND.fileSlug}-archive-${new Date().toISOString().slice(0, 10)}.json"`);`
- `src/server/routes/balanceRoutes.ts:81` — `const snapshot = big ? await freshSnapshot(db, workspaceId, new Date().toISOString().slice(0, 10)) : null;`
- `src/server/routes/balanceRoutes.ts:90` — `const validDate = (d: string) => DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;`
- `src/server/routes/brainRoutes.ts:157` — `: callCostCents(trace.model, new Date().toISOString().slice(0, 10), promptTokens, outputTokens);`
- `src/server/routes/consolidationRoutes.ts:42` — `: new Date().toISOString().slice(0, 10);`
- `src/server/routes/externalDataRoutes.ts:72` — `const recent = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);`
- `src/server/services/aiGateway.ts:60` — `const cost = callCostCents(req.model, new Date().toISOString().slice(0, 10), inputTokens, outputTokens, cachedInputTokens);`
- `src/server/services/balanceService.ts:113` — `const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);`
- `src/server/services/balanceService.ts:759` — `const before = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);`
- `src/server/services/budgetGuard.ts:52` — `const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);`
- `src/server/services/pdfService.ts:146` — `const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : new Date().toISOString().slice(0, 10);`

## S8 dangerouslySetInnerHTML / eval / new Function

- `scripts/codemod-table-to-grid.ts:73` — `[/dangerouslySetInnerHTML/, 'raw HTML in a cell'],`
- `src/components/platform/settings/EmailSettings.tsx:220` — `<div className="text-sm" dangerouslySetInnerHTML={{ __html: preview.html }} />`

## S7 .sort() with no comparator

- `scripts/receipt-fixtures.mjs:92` — `return globSync(pattern).sort().find(hit => existsSync(hit)) || null;`
- `scripts/rule-pack-diff.ts:28` — `const files = fs.readdirSync(SNAPSHOT_DIR).filter(f => f.endsWith('.json')).sort();`
- `scripts/validate-tax-tables.ts:15` — `const files = (await readdir(directory, { recursive: true })).map(file => file.replaceAll('\\', '/')).filter(file => file.endsWith('.ts') && !file.endsWith('.d.`

## S10 Math.random in server or id/token code

- `sdk/ledgerflowClient.ts:69` — `const randomKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`); // NOSONAR: S2245 — non-cryp`
- `src/components/forensics/Vault.tsx:116` — `const generatedId = `doc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;`
- `src/components/hr/DeductionsCell.tsx:78` — `id: `ded_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,`
- `src/components/inventory/StockRevalueDialog.tsx:23` — `const newRequestId = () => `reval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;`
- `src/components/ledger/BankLineActionDialog.tsx:37` — `const newSplit = () => ({ key: Math.random().toString(36).slice(2), accountId: '', amount: '', description: '' });`
- `src/components/platform/settings/RulesSettings.tsx:142` — `id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,`
- `src/components/platform/settings/RulesSettings.tsx:205` — `id: editingRule ? editingRule.id : `rule_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,`
- `src/components/platform/settings/ScheduledReportsSettings.tsx:85` — `const schedule: ScheduledReport = { id: `sr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, report, frequency, recipients: parseRecipients`
- `src/components/reporting/LandedCostPostPanel.tsx:30` — `const newAllocationId = () => `lc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;`
- `src/components/reporting/VendorQuotesCompareView.tsx:122` — `id: `vq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,`
- `src/components/reporting/WorkOrdersView.tsx:79` — `id: `wo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,`
- `src/lib/algorithms/monte-carlo.ts:98` — `while(u === 0) u = Math.random();`
- `src/lib/algorithms/monte-carlo.ts:99` — `while(v === 0) v = Math.random();`
- `src/lib/commentService.ts:19` — `id: `comment_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,`
- `src/lib/projectTemplates.ts:130` — `id: `task-${idx + 1}-${Math.random().toString(36).slice(2, 8)}`,`
- `src/lib/retryUtils.ts:38` — `const jitter = delay * 0.2 * (Math.random() * 2 - 1);`
- `src/lib/serverAction.ts:41` — `const idempotencyKey = `${key}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`;`
- `src/lib/serverAction.ts:82` — `const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
- `src/lib/utils.ts:196` — `const delay = baseDelayMs * Math.pow(2, attempt - 1) + Math.random() * 200;`
- `src/server/commands/support.ts:146` — `const messageId = `${input.ticketId}-${now}-${Math.random().toString(36).slice(2, 8)}`;`
- `src/server/services/shardedCounterService.ts:6` — `const shardId = Math.floor(Math.random() * 10);`
- `src/services/strategicEngine.ts:336` — `const u = 1 - Math.random();`
- `src/services/strategicEngine.ts:337` — `const v = 1 - Math.random();`

## S11 parseFloat on a money value

- `src/components/banking/TransferModal.tsx:71` — `if (!fromAccountId || !toAccountId || !amount || Number.parseFloat(amount) <= 0) {`
- `src/components/banking/TransferModal.tsx:300` — `disabled={saving || !fromAccountId || !toAccountId || !amount || Number.parseFloat(amount) <= 0}`
- `src/components/common/DocumentLineEditor.tsx:458` — `const quantity = Number.parseFloat(event.target.value || '0');`
- `src/components/finance/TaxManager.tsx:124` — `<input aria-label={`Part ${n + 1} rate (%)`} type="number" step="0.001" min="0" max="100" value={p.rate} onChange={e => setPart(p.key, { rate: Number.parseFloat`
- `src/components/ledger/MagicEntry.tsx:227` — `onChange={(e) => setParsed({...parsed, amount: Math.round(Number.parseFloat(e.target.value || '0') * 100)})}`
- `src/components/ledger/TransactionGridBody.tsx:345` — `onChange={(e) => onFilterApplied({ ...filterCriteria, minAmount: e.target.value ? Number.parseFloat(e.target.value) : undefined })}`
- `src/components/ledger/TransactionGridBody.tsx:359` — `onChange={(e) => onFilterApplied({ ...filterCriteria, maxAmount: e.target.value ? Number.parseFloat(e.target.value) : undefined })}`
- `src/components/platform/ApiHubSandbox.tsx:150` — `onChange={(e) => setFieldAmountCents(Number.parseFloat(e.target.value) || 0)}`
- `src/components/platform/settings/RulesSettings.tsx:201` — `const amountThresh = formAmountThreshold ? Number.parseFloat(formAmountThreshold) : undefined;`
- `src/components/platform/settings/RulesSettings.tsx:249` — `const amountThresh = formAmountThreshold ? Number.parseFloat(formAmountThreshold) : undefined;`
- `src/components/purchases/BillModal.tsx:554` — `onChange={(e) => { setRateTyped(true); const rate = Number.parseFloat(e.target.value || '1'); setBill({ ...bill, exchangeRate: rate, metadata: { ...bill.metadat`
- `src/components/sales/ReceivePaymentModal.tsx:394` — `value={dayRate ?? ''} onChange={e => { setRateTyped(true); setDayRateSource('typed'); const n = Number.parseFloat(e.target.value); setDayRate(Number.isFinite(n)`
- `src/components/transactions/SplitEditor.tsx:194` — `onChange={(e) => updateLine(idx, { quantity: Number.parseFloat(e.target.value) || 1 })}`
- `src/components/transactions/TransactionEditModalView.tsx:337` — `onChange={(e) => setExchangeRate(Number.parseFloat(e.target.value) || 1.0)}`
- `src/lib/algorithms/vendor-concentration.ts:83` — `'Share %': Number.parseFloat(((totalSpend - topNSpend) / totalSpend * 100).toFixed(1)),`
- `src/server/routes/metricsAuditRoutes.ts:78` — `grossMarginPercentage: totalRevenueCents > 0 ? Number.parseFloat(((totalRevenueCents - totalExpenseCents) / totalRevenueCents * 100).toFixed(2)) : null`
- `src/server/routes/metricsAuditRoutes.ts:107` — `expenseToIncomeRatioPercentage: totalRevenueCents > 0 ? Number.parseFloat((totalExpenseCents / totalRevenueCents * 100).toFixed(2)) : 0`
- `src/server/routes/metricsAuditRoutes.ts:126` — `const grossMargin = grossProfitCents !== null && totalRevenueCents > 0 ? Number.parseFloat((grossProfitCents / totalRevenueCents * 100).toFixed(2)) : null;`
- `src/server/routes/metricsAuditRoutes.ts:148` — `const savingsRate = totalRevenueCents > 0 ? Number.parseFloat((netCashCents / totalRevenueCents * 100).toFixed(2)) : 0;`
- `src/server/routes/metricsAuditRoutes.ts:156` — `runwayMonthsRemaining: monthlyBurnRate > 0 ? Number.parseFloat((totalAssetsCents / monthlyBurnRate).toFixed(1)) : null`
- `src/server/services/deepAuditWorker.ts:91` — `const concentrationRatio = Number.parseFloat((maxClientIncome / totalIncomeCents).toFixed(4));`

## S4 SQL text built with ${} interpolation

- `src/components/commercial/PricingPage.tsx:103` — `id={`btn-select-tier-${tier.id}`}`
- `src/components/common/DocumentLineEditor.tsx:278` — `placeholder={`Select ${displayDimensionName(dim)}...`}`
- `src/components/common/PartyRowActions.tsx:84` — `aria-label={`Delete ${party.name}`} title="Delete (only when nothing refers to it)">`
- `src/components/finance/TaxManager.tsx:186` — `if (!safeConfirm(`Delete the tax "${rate?.name || ''}"? Invoices and bills that used it keep their amounts.`)) return;`
- `src/components/finance/TaxManager.tsx:417` — `{canEdit && <button type="button" aria-label={`Delete tax ${rate.name}`} onClick={() => { void onDeleteTaxRate(rate.id); }} className="text-[var(--muted)] hover`
- `src/components/forensics/Vault.tsx:501` — `aria-label={`Delete document ${docItem.name}`}`
- `src/components/forensics/Vault.tsx:746` — `<AsyncButton aria-label={`Delete document ${selectedDoc.name}`}`
- `src/components/inventory/Inventory.tsx:572` — `aria-label={`Delete ${item.name}`}`
- `src/components/inventory/inventoryColumns.tsx:346` — `aria-label={`Delete ${item.name}`}`
- `src/components/ledger/AskLoop.tsx:87` — `toast.error(`Failed to update transaction: ${(err as Error)?.message || 'Double-entry integrity check failed'}`);`
- `src/components/ledger/RecurringTransactionsView.tsx:58` — `if (!window.confirm(`Delete the schedule "${rule.description}"? Invoices and entries it already created stay.`)) return;`
- `src/components/ledger/RecurringTransactionsView.tsx:241` — `aria-label={`Delete ${rule.description}`} title="Delete">`
- `src/components/ledger/SandboxReviewView.tsx:223` — `<input type="checkbox" aria-label={`Select ${step.preview.title}`} checked={selected.has(step.id)} onChange={e => toggle(step.id, e.target.checked)} />`
- `src/components/ledger/StatementImporter.tsx:596` — `aria-label={`Select ${tx.description} on ${formatDate(tx.date)}`}`
- `src/components/planning/BudgetManager.tsx:235` — `aria-label={`Delete budget for ${b.targetId}`}`
- `src/components/platform/ApiHubView.tsx:155` — `{docLang === 'curl' ? `curl -X DELETE "https://api.ledgerflow.io/api/v1/transactions/api-1701234567-abcd?workspaceId=${currentWorkspace?.id || 'ws_123'}" \\`
- `src/components/platform/settings/BlueprintSettings.tsx:371` — `aria-label={`Delete category mapping rule for ${categoryKey}`}`
- `src/components/platform/settings/RulesSettingsView.tsx:335` — `aria-label={`Delete rule ${rule.name}`}`
- `src/components/projects/ProjectsView.tsx:184` — `aria-label={`Delete project ${project.name}`}`
- `src/components/purchases/PurchaseOrdersView.tsx:215` — `if (!window.confirm(`Delete purchase order ${po.poNumber}? This can't be undone.`)) return;`
- `src/components/purchases/PurchaseOrdersView.tsx:467` — `aria-label={`Delete ${po.poNumber}`}`
- `src/components/sales/ReceivePaymentModal.tsx:190` — `toast.error(`Please select a ${direction === 'received' ? 'Customer' : 'Vendor'}`);`
- `src/components/sales/ReceivePaymentModal.tsx:502` — `{contactId ? `No open ${direction === 'received' ? 'invoices' : 'bills'} found for this contact.` : `Select a ${direction === 'received' ? 'customer' : 'vendor'`
- `src/components/sales/Sales.tsx:614` — `selectRowLabel={inv => `Select invoice ${inv.number || ''}`.trim()}`
- `src/components/transactions/SplitEditor.tsx:298` — `placeholder={`Type or select ${axis.name.toLowerCase()}`}`
- `src/components/transactions/TransactionEditModalView.tsx:500` — `placeholder={`Type or select ${dim.name.toLowerCase()}`}`
- `src/components/transactions/TransactionRow.tsx:175` — `<input aria-label={`Select transaction ${tx.description}`}`
- `src/components/ui/SavedViewsManagerModal.tsx:654` — `if (confirm(`Delete saved view "${view.name}"?`)) {`
- `src/components/ui/SavedViewsManagerModal.tsx:659` — `aria-label={`Delete view ${view.name}`}`
- `src/hooks/transactionActions/workspaceActions.ts:43` — `if (!safeConfirm(`Delete "${name}"? Everything in it (entries, invoices, bills, contacts, files) will be deleted in ${graceDays} days. Until then an owner can k`
- `src/lib/algorithms/expense-velocity.ts:150` — `insights.push(`Detected ${recentSpikes} day(s) where expense outflow spiked more than ${inputs['spikeThresholdPct'] ?? 50}% above the trailing ${windowDays}-day`
- `src/lib/tax/ilWithholdingDefaults.ts:64` — `note: `the regulation reaches a payment to a supplier for a service or an asset where the payer keeps double-entry books; ${APPROVAL_WINS}; ${BASE_QUESTION}`,`
- `src/lib/tax/ilWithholdingDefaults.ts:78` — `note: `only where the payer claims the rent as an expense; ${APPROVAL_WINS}; ${BASE_QUESTION}`,`
- `src/lib/tax/profile.ts:151` — `for (const k of ['county', 'city', 'district', 'postalCode'] as const) if (!text(p[k], 80)) return `${where}: the ${k === 'postalCode' ? 'postal code' : k} is 1`
- `src/lib/tax/profile.ts:175` — `const rp = placeProblem(r.place, `${where}, registration ${r.number}`);`
- `src/lib/tax/profile.ts:176` — `if (rp || !r.place) return rp || `${where}: registration ${r.number} needs its place`;`
- `src/lib/tax/profile.ts:177` — `if (r.filing !== undefined && !FREQUENCIES.includes(r.filing)) return `${where}: registration ${r.number} has an unknown filing frequency`;`
- `src/lib/tax/profile.ts:178` — `for (const d of [r.validFrom, r.validTo]) if (d !== undefined && !YMD.test(String(d))) return `${where}: registration ${r.number} has a date that is not YYYY-MM`
- `src/lib/tax/profile.ts:179` — `if (r.validFrom && r.validTo && r.validFrom > r.validTo) return `${where}: registration ${r.number} ends before it starts`;`
- `src/server/auth/supabaseAuth.ts:108` — ``select id, coalesce(data->>'name', '') as name from ${db.tableSource('workspaces')}`
- `src/server/auth/supabaseAuth.ts:271` — ``select ${USER_COLUMNS} from auth.users where id = $1::uuid and deleted_at is null`, [uid]);`
- `src/server/auth/supabaseAuth.ts:280` — ``select ${USER_COLUMNS} from auth.users where lower(email) = $1 and deleted_at is null order by created_at limit 1`,`
- `src/server/commands/autoRules.ts:180` — `return { title: `Update rule ${String(input.data.name || current.name || input.id)}`, lines: Object.keys(input.data).sort((a, b) => a.localeCompare(b)) };`
- `src/server/commands/autoRules.ts:206` — `return { title: `Delete rule ${String(current.name || input.id)}`, lines: ['No ledger entries are changed.'] };`
- `src/server/commands/chartAccounts.ts:336` — `title: `Delete the account ${String(account?.code || '')} ${String(account?.name || '')}`,`
- `src/server/commands/customers.ts:178` — `title: `Update customer ${String(input.data.name || customer.name || input.id)}`,`
- `src/server/commands/documents.ts:265` — `? `Update an existing ${name} and let the server rebuild or preserve its ledger entries; do not use this command to apply or refund a credit.``
- `src/server/commands/documents.ts:266` — `: `Delete a ${name} and let the server reverse its live ledger entries; do not use this command to void or write off a document.`;`
- `src/server/commands/groups.ts:224` — `title: `Delete the group “${String(data.name || input.groupId)}”`,`
- `src/server/commands/journalEdit.ts:110` — `audit(input, result) { const partial = result.partial; return { action: partial ? 'TRANSACTION_UPDATED_PARTIAL' : 'TRANSACTION_UPDATED', entityType: 'transactio`
- `src/server/commands/journalEdit.ts:143` — `async preview(ctx, input) { const doc = await ctx.db.collection('transactions').doc(input.id).get(); if (!doc.exists || doc.data()?.workspaceId !== ctx.workspac`
- `src/server/commands/periods.ts:106` — `throw new PeriodCloseError(409, `Cannot lock the year: ${trapped} draft ${trapped === 1 ? 'entry is' : 'entries are'} dated inside it and would never be postabl`
- `src/server/commands/plainRecords.ts:191` — `return { title: `Delete ${input.collection}`, lines: [String(record.name || record.number || input.id)] };`
- `src/server/commands/projects.ts:70` — `title: `Delete the project “${String(row?.name || input.id)}”`,`
- `src/server/commands/supportThreads.ts:54` — `toEmail: String(opener.email), subject: `Support Update: ${ticket.subject}`, ticketSubject: ticket.subject, messageBody: body,`
- `src/server/commands/time.ts:117` — `return { title: `Update time entry for ${entry.date}`, lines: [String(merged.description || entry.description), `${String(merged.minutes)} minutes`] };`
- `src/server/commands/vendors.ts:132` — `title: `Update vendor ${String(input.data.name || vendor.name || input.id)}`,`
- `src/server/commands/workspaceHousekeeping.ts:151` — `return { title: `Delete the ${input.side} ${input.id}`, lines: ['Only a contact that nothing refers to can be deleted', 'If anything refers to it, the answer sa`
- `src/server/db/pg/commandStage.ts:138` — ``select id, workspace_id from public.${quoteIdent(collectionId)} where id = any($1::text[])`, [ids]);`
- `src/server/db/pg/sandboxHousekeeping.ts:18` — `const res = await db.pool.query(`delete from sandbox."${table.replaceAll('"', '""')}"`
- `src/server/db/pg/sandboxReviewStore.ts:90` — `await runner.query(`delete from sandbox.${quoteIdent(id)} where sandbox_id = sandbox.active_id()`);`
- `src/server/db/pg/sandboxReviewStore.ts:96` — `const sums = sources.map(source => `select coalesce(sum(pg_column_size(to_jsonb(r))), 0) as n from ${source} r where sandbox_id = sandbox.active_id()`);`
- `src/server/db/pg/sandboxReviewStore.ts:97` — `const { rows: [row] } = await runner.query<{ bytes: string }>(`select sum(n) as bytes from (${sums.join(' union all ')}) sizes`);`
- `src/server/db/pg/sql.ts:124` — `return `(jsonb_typeof(${j}) = 'array' and exists (select 1 from jsonb_array_elements(${p.add(JSON.stringify(list))}::jsonb) e where ${j} @> jsonb_build_array(e)`
- `src/server/db/pg/sql.ts:175` — `return clauses.length ? ` where ${clauses.join(' and ')}` : '';`
- `src/server/db/pg/sql.ts:181` — `return ` order by ${parts.join(', ')}`;`
- `src/server/db/pg/writes.ts:58` — `if (Object.keys(fields).length === 0) throw invalid(`update() on ${ref.path} needs at least one field`);`
- `src/server/db/pg/writes.ts:81` — `case 'set': return `insert into ${table} as t (id, data) values ($1, ${op.fresh}) on conflict (id) do update set data = ${op.merge?.('t.data') ?? 'excluded.data`
- `src/server/db/pg/writes.ts:82` — `case 'create': return `insert into ${table} (id, data) values ($1, ${op.fresh})`;`
- `src/server/db/pg/writes.ts:83` — `case 'update': return `update ${table} set data = ${op.patch('data')} where id = $1`;`
- `src/server/db/pg/writes.ts:84` — `case 'delete': return `delete from ${table} where id = $1`;`
- `src/server/middleware/planCapacity.ts:285` — `db.pool.query(`select count(*)::int as n from ${db.tableSource('transactions')} where workspace_id = $1`, [workspaceId]),`
- `src/server/middleware/planCapacity.ts:395` — `await client.query(`insert into ${db.tableSource('billingLedgerTraces')} (id, data) values ($1, $2::jsonb)`, [id, JSON.stringify(row)]);`
- `src/server/services/accountMergeService.ts:39` — ``select id from ${db.tableSource(table)} where workspace_id = $1 and position($2 in data::text) > 0`,`
- `src/server/services/assetReminderService.ts:17` — ``select id, data from ${db.tableSource('assets')}`
- `src/server/services/authSessionService.ts:40` — ``select s.id::text as id, s.created_at${extra.map(c => `, s.${c}${c === 'ip' ? '::text' : ''} as ${c}`).join('')}`
- `src/server/services/balanceService.ts:778` — ``select distinct substr(data->>'date', 1, 4) as y from ${db.tableSource('transactions')}`
- `src/server/services/bookAlertService.ts:80` — `const parts = BOOK_TABLES.map(t => `select count(*) as n, max(updated_at) as at from ${db.tableSource(t)} where workspace_id = $1`);`
- `src/server/services/bookAlertService.ts:81` — `const { rows } = await db.pool.query(`select sum(n)::bigint as n, max(at) as at from (${parts.join(' union all ')}) changes`, [workspaceId]);`
- `src/server/services/bookAlertService.ts:108` — `const { rows } = await db.pool.query(`select 1 from ${db.tableSource('transactions')} where workspace_id = $1 limit 1`, [workspaceId]);`
- `src/server/services/bookAlertService.ts:124` — `const { rows } = await db.pool.query(`select 1 from ${db.tableSource('budgets')} where workspace_id = $1 and data->>'targetType' = 'account' limit 1`, [workspac`
- `src/server/services/entryLinkService.ts:29` — ``select id, data from ${db.tableSource('documents')} where workspace_id = $1 and data->>'kind' = $2 and (data->>'a' = $3 or data->>'b' = $3) order by data->>'cr`
- `src/server/services/entryLinkService.ts:40` — ``select id from ${db.tableSource('transactions')} where workspace_id = $1 and id = any($2::text[])`,`
- `src/server/services/ledgerHealthService.ts:50` — `const parts = Object.values(SOURCES).filter(s => existing.has(s.table)).map(s => `select count(*) as n, max(updated_at) as at from ${db.tableSource(s.table)} wh`
- `src/server/services/ledgerHealthService.ts:51` — `const { rows } = await db.pool.query(`select sum(n)::bigint as n, max(at) as at from (${parts.join(' union all ')}) changes`, [workspaceId]);`
- `src/server/services/mentionService.ts:20` — `message: `${input.where}: ${input.text.length > 200 ? `${input.text.slice(0, 199)}…` : input.text}`,`
- `src/server/services/moduleService.ts:102` — `const rows = await db.readRows<{ n: number }>(`select count(*)::int as n from ${db.tableSource(table)} where workspace_id = $1${where ? ` and ${where}` : ''}`, `
- `src/server/services/notificationEmailService.ts:56` — ``select id, data from ${db.tableSource('users')} where data->>'notificationEmail' = 'daily'`);`
- `src/server/services/practiceService.ts:21` — `const { rows } = await db.pool.query(`select workspace_id as id, count(*)::int as n from ${db.tableSource(table)} where workspace_id = any($1) and ${where} grou`
- `src/server/services/practiceService.ts:59` — ``select b.workspace_id as id, count(*)::int as n from ${db.tableSource('bills')} b`
- `src/server/services/practiceService.ts:68` — ``select distinct on (workspace_id) workspace_id as id, data->>'nextOccurrence' as date, data->>'description' as description from ${db.tableSource('recurring')}`
- `src/server/services/stageService.ts:34` — ``select data->'record'->>'id' as rid, data->>'stage' as stage from ${db.tableSource('documents')} where workspace_id = $1 and data->>'kind' = 'recordStage' and `
- `src/server/services/tagService.ts:83` — ``select d.id from ${db.tableSource(table)} d`
- `src/server/services/timeService.ts:39` — ``select id, data from ${db.tableSource('documents')} where workspace_id = $1 and data->>'kind' = $2 ${all ? '' : `and data->>'person' = $3`} order by data->>'da`
- `src/server/services/watchService.ts:34` — ``select updated_at from ${db.tableSource(table)} where id = $1 and workspace_id = $2`,`
- `src/server/services/watchService.ts:137` — ``select id, data from ${db.tableSource('documents')} where data->>'kind' = $1`, [WATCH_KIND],`

## S2 Math.round(x * 100) from a float amount

- `src/components/common/CategoryWhyPopover.tsx:52` — `const pct = Math.round(rawConf * 100);`
- `src/components/finance/TaxReserveWidget.tsx:382` — `{formatCurrency(item.annualCost * 100)}/yr ({formatCurrency(Math.round(((item.annualCost * 100) / item.periodDays) * 30))}/mo)`
- `src/components/forensics/DocumentEntanglement.tsx:96` — `{Math.round(parsedData.confidenceScore * 100)}% Confidence`
- `src/components/ledger/InboxView.tsx:301` — `Suggested rule from verified history: &ldquo;{connectedSignals.inducedRules[0].condition}&rdquo; → {connectedSignals.inducedRules[0].targetAccount} ({Math.round`
- `src/components/migration/QBOMigrationWizard.tsx:208` — `if (typeof val === 'number') return Math.round(val * 100);`
- `src/components/migration/QBOMigrationWizard.tsx:217` — `let cents = Math.round(numVal * 100);`
- `src/components/planning/CashFlowPredictor.tsx:83` — `annualBaseSalaryCents: Math.max(0, Math.round(hireSalaryDollars * 100)),`
- `src/components/platform/settings/AISettings.tsx:70` — `<label htmlFor="matching-threshold" className="block text-sm font-semibold">Matching confidence: {Math.round(threshold * 100)}%</label>`
- `src/components/platform/settings/UsagePanel.tsx:185` — `style={percentWidthStyle(Math.round(share * 100))}`
- `src/components/reporting/BackordersReportView.tsx:16` — `const qty = (n: number) => String(Math.round(n * 100) / 100);`
- `src/components/reporting/CashForecast13WeekView.tsx:26` — `return Math.round(amount * 100);`
- `src/components/reporting/GoodsNotBilledReportView.tsx:17` — `const qty = (n: number) => String(Math.round(n * 100) / 100);`
- `src/components/reporting/InventoryTurnoverReportView.tsx:12` — `const qty = (n: number) => String(Math.round(n * 100) / 100);`
- `src/components/reporting/LandedCostPreviewReportView.tsx:47` — `return Number.isFinite(num) ? Math.round(num * 100) : -1;`
- `src/components/reporting/UsNexusWatchReportView.tsx:105` — `const share = year.ratio === null ? '' : ` (${Math.round(year.ratio * 100)}%)`;`
- `src/lib/algorithms/allocation-preview.ts:71` — `Math.abs(value * 100 - Math.round(value * 100)) > 1e-7`
- `src/lib/algorithms/allocation-preview.ts:76` — `return Math.round(value * 100);`
- `src/lib/algorithms/localized-forensics.ts:90` — `if (roundNumDensity > 0.4) reasons.push(`${Math.round(roundNumDensity * 100)}% round-number invoices`);`
- `src/lib/algorithms/rule-induction.ts:105` — `confidence: Math.round(r.confidence * 100)`
- `src/lib/algorithms/rule-induction.ts:119` — `rules[0] ? `Strongest rule: IF description contains "${rules[0].condition}" THEN classify as "${rules[0].targetAccount}" (Confidence: ${Math.round(rules[0].conf`
- `src/lib/algorithms/tax-set-aside.ts:56` — `const estimatedTaxCents = Math.round(estimatedTax * 100);`
- `src/lib/allocationRules.ts:34` — `const hundredths = (n: number) => Math.round(n * 100);`
- `src/lib/backorders.ts:12` — `const round2 = (n: number) => Math.round(n * 100) / 100;`
- `src/lib/deliveries.ts:55` — `const round2 = (n: number) => Math.round(n * 100) / 100;`
- `src/lib/estimateLines.ts:24` — `const hundredths = (n: number) => Math.round(n * 100) / 100;`
- `src/lib/freeInvoice.ts:97` — `if (used.some(l => Math.abs(l.quantity * 100 - Math.round(l.quantity * 100)) > 1e-6)) return 'Quantities can have at most 2 decimals.';`
- `src/lib/milestoneBilling.ts:41` — `cumulative += Math.round(m.percent * 100);`
- `src/lib/milestones.ts:22` — `if (!(m.percent > 0) || m.percent > 100 || Math.round(m.percent * 100) / 100 !== m.percent) return `"${m.label}": a percentage above 0, at most 100, two decimal`
- `src/lib/milestones.ts:26` — `if (Math.round(total * 100) > 10000) return `The milestones add up to ${Math.round(total * 100) / 100}%: at most 100%`;`
- `src/lib/priceLists.ts:51` — `if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 || d >= 100 || Math.round(d * 100) / 100 !== d) return `"${name}": the discount is a percentage above`
- `src/lib/ptoAccrual.ts:30` — `const hours = (n: number) => Math.round(n * 100) / 100;`
- `src/lib/salesReps.ts:47` — `if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0 || p > 100 || Math.round(p * 100) / 100 !== p) return `"${name}": the commission is a percentage abov`
- `src/lib/salesReps.ts:56` — `if (typeof gp !== 'number' || !Number.isFinite(gp) || gp < 0 || gp > 100 || Math.round(gp * 100) / 100 !== gp) {`
- `src/lib/timeEntries.ts:102` — `quantity: Math.round(e.minutes / 60 * 100) / 100,`
- `src/lib/unbilledGoods.ts:57` — `const round2 = (n: number) => Math.round(n * 100) / 100;`
- `src/lib/warehouseRecords.ts:134` — `validRmaLine(line) && Math.round(line.quantity * 100) / 100 === line.quantity,`
- `src/lib/warehouseRecords.ts:201` — `if (Math.round(line.quantity * 100) / 100 !== line.quantity) return `${line.description}: use no more than two decimal places.`;`
- `src/lib/warehouseRecords.ts:229` — `const units = Math.round(line.quantity * 100);`
- `src/lib/warehouseRecords.ts:239` — `const sold = Math.round(line.soldQuantity * 100);`
- `src/lib/warehouseRecords.ts:240` — `const requested = Math.round(line.quantity * 100);`
- `src/services/auditor.ts:132` — `duplicateCandidates.push({ id: t.id, reason: `Pattern similarity (${Math.round(similarity * 100)}%) with ${prev.id}` });`

## S3 money ?? / || fallback to a second field

- `src/components/finance/CreditNotesView.tsx:72` — `const usable = (c: CreditNote | VendorCredit) => (c.status === 'open' || c.status === 'partially_applied') && (c.remainingCents ?? c.amountCents) > 0;`
- `src/components/inventory/inventoryColumns.tsx:128` — `const trueCost = item.trueCostCents ?? item.unitCostCents;`
- `src/components/transactions/SplitEditor.tsx:113` — `const p = patch.unitPriceCents ?? merged.unitPriceCents ?? 0;`
- `src/lib/algorithms/cash-conversion-cycle.ts:22` — `accountBalances[acc.id] = hasTransactions ? openingDebitCents(acc) : (acc.balanceCents ?? acc.openingBalanceCents ?? 0);`
- `src/lib/creditEdits.ts:7` — `return credit.status === 'open' && (credit.remainingCents ?? credit.amountCents) === credit.amountCents;`
- `src/lib/israeliAnnualPartySummary.ts:244` — `const whtCents = Number(pRec.withheldCents || pRec.withholdingTaxCents || (pRec.metadata as Record<string, unknown> | undefined)?.withholdingTaxCents) || 0;`
- `src/lib/projectTemplates.ts:117` — `budgetCents: Math.max(0, Math.round(Number(spec.budgetCents ?? p.budgetCents) || 0)),`
- `src/lib/quoteVersions.ts:155` — `} else if (was.quantity !== line.quantity || was.unitPriceCents !== line.unitPriceCents || was.amountCents !== line.amountCents) {`
- `src/server/commands/purchaseOrderApprovalGuard.ts:20` — `const p = Number(l.unitPriceCents ?? l.unitCostCents) || 0;`
- `src/server/services/deepAuditWorker.ts:99` — `const directCost = item.unitCostCents || item.costCents || 0;`
- `src/server/services/deepAuditWorker.ts:100` — `const salePrice = item.unitPriceCents || item.priceCents || 1;`
- `src/services/aiService.ts:154` — `if (resolved.category || resolved.project || resolved.minAmountCents || resolved.maxAmountCents || resolved.startDate || resolved.isAuditQuery) {`

## S1 fixed /100 or *100 on a cents value (currency-unaware scale)

- `src/components/finance/TaxReserveWidget.tsx:122` — `const safeDailyDollars = Math.max(0, autopilotSafeToSpendCents / 100 / daysToPayday);`
- `src/components/forensics/ForensicAudit.tsx:54` — `const amount = Math.abs(t.totalAmountCents) / 100;`
- `src/components/intelligence/AICommandCenter.tsx:65` — `if (criteria.minAmountCents !== undefined) filter.minAmount = criteria.minAmountCents / 100;`
- `src/components/intelligence/AICommandCenter.tsx:66` — `if (criteria.maxAmountCents !== undefined) filter.maxAmount = criteria.maxAmountCents / 100;`
- `src/components/migration/QBOMigrationWizardView.tsx:144` — `{ header: "Debit ($)", headClassName: "p-2 font-semibold text-right", className: "p-2 text-right font-mono", cell: ({ item: r }) => (r.debitCents > 0 ? (r.debit`
- `src/components/migration/QBOMigrationWizardView.tsx:145` — `{ header: "Credit ($)", headClassName: "p-2 font-semibold text-right", className: "p-2 text-right font-mono", cell: ({ item: r }) => (r.creditCents > 0 ? (r.cre`
- `src/components/platform/SystemCommandCenter.tsx:388` — `return `$${(cents / 100).toFixed(2)}`;`
- `src/components/platform/WorkspacePolicyDialog.tsx:312` — `value={(formState.apiQuotaMonthlyLimitCents / 100).toFixed(2)}`
- `src/components/reporting/CustomerQuotesReportView.tsx:202` — `(r.amountCents / 100).toFixed(2),`
- `src/components/reporting/CycleCountReportView.tsx:183` — `row.unitCostCents / 100, row.counted === undefined ? '' : ((row.counted - row.expected) * row.unitCostCents) / 100,`
- `src/components/reporting/DeliveryNotesReportView.tsx:234` — `r.unitPriceCents !== undefined ? (r.unitPriceCents / 100).toFixed(2) : '',`
- `src/components/reporting/DeliveryNotesReportView.tsx:235` — `r.amountCents !== undefined ? (r.amountCents / 100).toFixed(2) : '',`
- `src/components/reporting/ExpensePolicyReportView.tsx:96` — `rows.map(row => [row.bill.date || '', row.claim?.submittedByName || row.bill.vendorName || '', row.claim?.state || '', row.account, row.bill.number || row.bill.`
- `src/components/reporting/LandedCostPreviewReportView.tsx:199` — `(line.unitCostCents / 100).toFixed(2),`
- `src/components/reporting/LandedCostPreviewReportView.tsx:200` — `(line.goodsCents / 100).toFixed(2),`
- `src/components/reporting/LandedCostPreviewReportView.tsx:201` — `(line.allocatedCents / 100).toFixed(2),`
- `src/components/reporting/LandedCostPreviewReportView.tsx:202` — `(line.landedCents / 100).toFixed(2),`
- `src/components/reporting/LandedCostPreviewReportView.tsx:203` — `(line.landedUnitCents / 100).toFixed(2),`
- `src/components/reporting/RegistrationThresholdWatchReportView.tsx:66` — `const money = (cents: number, code?: string) => code ? formatCurrency(cents, code) : `${(cents / 100).toFixed(2)} (base currency unknown)`;`
- `src/components/reporting/SalesTaxHolidaysReportView.tsx:139` — `{ header: reportText('r.per-item-cap', 'Per-item cap'), align: 'right', className: 'tabular-nums', cell: row => row.bands.map(band => <div key={band.id}>{(band.`
- `src/hooks/useAIActions.ts:100` — `if (result?.minAmountCents !== undefined) filter.minAmount = result.minAmountCents / 100;`
- `src/hooks/useAIActions.ts:101` — `if (result?.maxAmountCents !== undefined) filter.maxAmount = result.maxAmountCents / 100;`
- `src/lib/algorithms/asset-amortizer.ts:93` — `const assetBase = assetBaseCents / 100;`
- `src/lib/algorithms/currency-exposure.ts:53` — `netBaseAmount: Number.parseFloat((netCents / 100).toFixed(2))`
- `src/lib/algorithms/duplicate-detection.ts:107` — `const amt = Math.abs(t1.totalAmountCents) / 100;`
- `src/lib/algorithms/monte-carlo.ts:152` — ``Historical daily drift is ${muCents > 0 ? 'positive' : 'negative'} at $${(Math.abs(muCents)/100).toFixed(2)}/day with a volatility (1σ) of $${(sigmaCents/100).`
- `src/lib/algorithms/receipt-capture.ts:148` — `const money = result.currency ? `${result.currency} ${(result.totalCents / 100).toFixed(2)}` : (result.totalCents / 100).toFixed(2);`
- `src/lib/algorithms/recurrence.ts:117` — `amount: r.medianAmount / 100,`
- `src/lib/algorithms/shared-transaction-identity.ts:51` — `eliminatedAmountUSD: eliminatedCents / 100,`
- `src/lib/algorithms/subset-sum.ts:113` — `amount: c.amountCents / 100,`
- `src/lib/algorithms/tax-set-aside.ts:43` — `const netProfit = netProfitCents / 100;`
- `src/lib/algorithms/tax-set-aside.ts:120` — `{ name: 'Raw Cash', value: result.rawCashCents / 100 },`
- `src/lib/algorithms/tax-set-aside.ts:121` — `{ name: 'Tax Reserve', value: result.estimatedTaxCents / 100 },`
- `src/lib/algorithms/tax-set-aside.ts:122` — `{ name: 'Opex Buffer', value: result.recommendedReserveCents / 100 },`
- `src/lib/cashForecast13Week.ts:254` — `(week.inflowCents / 100).toFixed(2), (week.outflowCents / 100).toFixed(2),`
- `src/lib/cashForecast13Week.ts:255` — `(week.netCents / 100).toFixed(2), (week.closingCents / 100).toFixed(2),`
- `src/lib/consignmentStock.ts:108` — `r.name, r.sku, r.directionLabel, r.quantity, r.measurementUnit || '', r.unitCostCents / 100, r.valueCents / 100,`
- `src/lib/corporateCardImport.ts:238` — `amountText: (signedCents / 100).toFixed(2),`
- `src/lib/duplicateBills.ts:173` — `(pair.amountCents / 100).toFixed(2), pair.currency === 'HOME' ? '' : pair.currency,`
- `src/lib/expensePolicy.ts:143` — `const money = (cents: number) => (cents / 100).toFixed(2);`
- `src/lib/importAcceptance.ts:58` — `const money = (cents: number) => (cents / 100).toFixed(2);`
- `src/lib/incomingEvents.ts:65` — `const amount = typeof row.amountCents === 'number' ? ` (${(row.amountCents / 100).toFixed(2)})` : '';`
- `src/lib/ofx-exporter.ts:73` — `const amount = amountCents / 100;`
- `src/lib/ofx-exporter.ts:95` — `<BALAMT>${(account.balanceCents / 100).toFixed(2)}`
- `src/lib/quoteVersions.ts:170` — `const money = (cents: number) => `${(cents / 100).toFixed(2)}`;`
- `src/lib/quoteVersions.ts:227` — `(version.snapshot.amountCents / 100).toFixed(2),`
- `src/lib/receiptIngestion.ts:206` — `error: `Receipt item arithmetic mismatch on "${desc}": quantity (${line.quantity}) × unit price ($${(line.unitPriceCents / 100).toFixed(2)}) = $${(calculatedAmo`
- `src/lib/receiptIngestion.ts:220` — `error: `Receipt reconciliation mismatch: items sum ($${(itemsSum / 100).toFixed(2)}) - discount ($${(discountCents / 100).toFixed(2)}) + service charge ($${(ser`
- `src/lib/tax/gsaPerDiemImport.ts:180` — `throw new Error(`Row ${rowNo}: ${destination}, ${state} has two different M&IE rates ($${(existing.mieCents / 100).toFixed(2)} and $${(mieCents / 100).toFixed(2`
- `src/lib/tax/gsaPerDiemImport.ts:251` — `(l.mieCents / 100).toFixed(2),`
- `src/lib/tax/ilImportServices.ts:185` — `(row.amountCents / 100).toFixed(2), (row.vatOnBillCents / 100).toFixed(2),`
- `src/lib/tax/ilImportServices.ts:187` — `(row.referenceVatCents / 100).toFixed(2), row.currency, row.note,`
- `src/lib/tax/usSalesTaxHolidays.ts:251` — `const capWords = `${band.capInclusive ? 'at or below' : 'below'} ${(band.capCents / 100).toFixed(2)}`;`
- `src/lib/tax/usSalesTaxHolidays.ts:260` — `: `Over the cap for this band: the exemption reaches only items with a sales price ${capWords}, and this item is at ${(priceCents / 100).toFixed(2)}. The whole `
- `src/lib/tax/usSalesTaxHolidays.ts:270` — `return `${band.capInclusive ? 'at or below' : 'below'} ${(band.capCents / 100).toFixed(2)}`;`
- `src/lib/tax/usSalesTaxHolidays.ts:281` — `(band.capCents / 100).toFixed(2),`
- `src/lib/usQuarterJourney.ts:326` — `problems.push(`${unplaced.documentCount} US sale${unplaced.documentCount === 1 ? ' has' : 's have'} no state on the invoice or the customer, with ${(unplaced.ta`
- `src/lib/usQuarterJourney.ts:542` — `return changes.map(c => `box ${c.key}: filed ${(c.filedCents / 100).toFixed(2)}, now ${(c.nowCents / 100).toFixed(2)} (${(c.nowCents - c.filedCents) / 100 >= 0 `
- `src/lib/usQuarterJourney.ts:554` — `(r.grossSalesCents / 100).toFixed(2),`
- `src/lib/usQuarterJourney.ts:555` — `(r.exemptSalesCents / 100).toFixed(2),`
- `src/lib/usQuarterJourney.ts:556` — `(r.taxableSalesCents / 100).toFixed(2),`
- `src/lib/usQuarterJourney.ts:557` — `(r.taxCollectedCents / 100).toFixed(2),`
- `src/lib/vendor1099Readiness.ts:166` — `(row.paidCents / 100).toFixed(2), (row.thresholdCents / 100).toFixed(2), row.overThreshold ? 'Yes' : 'No',`
- `src/lib/xeroDocumentsImport.ts:375` — `problem = `the export's total is ${(cents[0] / 100).toFixed(2)} but its lines add up to ${(doc.totalCents / 100).toFixed(2)}`;`
- `src/server/routes/brainRoutes.ts:94` — `return `${t.date}: ${cleanDesc} | ${txAccounts(t)} ($${(t.totalAmountCents / 100).toFixed(2)})`;`
- `src/server/services/deepAuditWorker.ts:130` — `${arBleedLogs.slice(0, 5).map(l => `  - **${l.customerName}** (Inv #${l.invoiceId.substring(0,6)}): Aging **${l.daysOutstanding} days**, Implied Capital Loss Dr`
- `src/server/services/sandboxTools.ts:233` — `return { expression, cents, amount: cents / 100 };`
- `src/services/aiService.ts:128` — `points: transactions.map(t => ({ date: t.date, value: t.totalAmountCents / 100 })),`

## S6 new Date("YYYY-MM-DD"-like) parse of a stored date

- `src/components/purchases/billColumns.tsx:111` — `const isOverdue = b.dueDate && new Date(b.dueDate) < new Date() && b.status !== 'paid' && b.status !== 'void';`
- `src/lib/receiptMatcher.ts:26` — `const receiptDateMs = new Date(receipt.date).getTime();`
- `src/lib/receiptMatcher.ts:41` — `const txDateMs = new Date(tx.date).getTime();`
- `src/lib/transferEngine.ts:106` — `const dateA = new Date(txA.date).getTime();`
- `src/lib/transferEngine.ts:113` — `const dateB = new Date(txB.date).getTime();`
- `src/server/routes/metricsAuditRoutes.ts:52` — `const tDate = new Date(t.date);`

## M1 table created with no ENABLE ROW LEVEL SECURITY anywhere

- `supabase/migrations/20260924190000_init.sql:0` — `public`
- `supabase/migrations/20261117210000_assistant_sandbox_overlay.sql:0` — `sandbox`

## M2 policy USING (true) / WITH CHECK (true)

- `supabase/migrations/20261117210000_assistant_sandbox_overlay.sql:86` — `using (true)`

## M3 SECURITY DEFINER without a fixed search_path

- `supabase/migrations/20261117210000_assistant_sandbox_overlay.sql:148` — `security definer`
- `supabase/migrations/20261118130000_sandbox_live_read_boundary.sql:36` — `security definer`

## S9 empty catch block


## S12 floating money sum (reduce with + on amount / 100)


## M4 grant to anon/public

