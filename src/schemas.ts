import { optionalBool, integer, positiveInt, positiveNumber, nonempty, trimmedNonempty, id200, z } from './lib/validation';

// Zod construction is side-effect free. Keep each complete initializer in a pure factory so
// builds can omit unused schemas, including their nested field constructors and refinements.
// Validation still runs normally for every imported schema; no validation rules are removed.

// Zod schema instances are immutable; reuse identical field validators without widening rules.
const optionalText = z.string().optional();
const optionalNumber = z.number().optional();
const optionalFlag = optionalBool;
const optionalCents = integer.nonnegative().optional();
const nonnegativeCents = integer.nonnegative();
const positiveCents = positiveInt;
const optionalPositiveNumber = positiveNumber.finite().optional();
const optionalPercent = z.number().min(0).max(100).optional();
const optionalShortText = z.string().max(200).optional();
const optionalLongText = z.string().max(2000).optional();
const optionalNote = z.string().max(500).optional();
const optionalLabel = z.string().max(100).optional();
const optionalReason = z.string().max(1000).optional();
const optionalTags = z.array(z.string()).optional();
const optionalMetadata = z.record(z.string(), z.any()).optional();
const optionalRows = z.array(z.record(z.string(), z.any())).optional();
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalNonnegativeNumber = z.number().nonnegative().optional();
const optionalInteger = integer.optional();

/** EG-12 / OPEN-3141: the parts of a tax breakdown keep the provider's jurisdiction identity and level. */
const taxBreakdownPartSchema = /* @__PURE__ */ (() => z.object({
  name: z.string().max(100),
  rate: z.number().min(0).max(100),
  taxCents: integer,
  level: z.enum(['country', 'state', 'county', 'city', 'district']).optional(),
  code: z.string().max(100).optional(),
  ids: z.array(z.string().max(200)).max(20).optional(),
}))();
const taxBreakdownSchema = /* @__PURE__ */ (() => z.array(taxBreakdownPartSchema).max(10).optional())();

export const SplitAllocationSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  accountId: optionalText,
  projectId: optionalText,
  // whose share it is: left out here, a shared cost was saved with nobody's name on any part of it
  dimensions: optionalMetadata,
  weight: z.number().min(0).max(1),
  amountCents: integer.min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  description: optionalNote,
  notes: optionalNote,
}))();

export const TransactionLineSchema = /* @__PURE__ */ (() => z.object({
  accountId: nonempty,
  accountName: optionalText,
  amountCents: integer.min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  // BUG-07: explicit settled home units must survive server validation; dropping
  // them silently recalculates manually settled FX journals on metadata-only edits.
  baseAmountCents: integer.min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).optional(),
  // CL-01: a missing line rate must stay missing so every reader (lineAmount,
  // settleHomeCurrency, the ledger-integrity DB trigger) inherits the entry's
  // header rate. Defaulting to 1 here silently converted foreign entries 1:1
  // (¥1M @ 0.0067 stored as $10,000 instead of $6,700). An explicit 1 still
  // means "this line is already in the books' currency".
  exchangeRate: optionalPositiveNumber,
  description: optionalNote,
  class: optionalText,
  location: optionalText,
  project: optionalText,
  department: optionalText,
  dimensions: optionalMetadata,
  tags: optionalTags,
  splitAllocations: z.array(SplitAllocationSchema).optional(),
  taxRate: optionalPercent,
  taxAmountCents: integer.min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  /** EG-12: on an invoice's or bill's tax line, the tax code, treatment and parts the document used */
  taxCodeId: optionalShortText,
  taxTreatment: z.enum(['standard', 'zero_rated', 'exempt', 'reverse_charge', 'out_of_scope']).optional(),
  taxBreakdown: taxBreakdownSchema,
  /** EG-12: where the tax rate came from (for example OpenTaxRate), kept on the posted tax line */
  taxSource: optionalText,
  quantity: optionalPositiveNumber,
  unitPriceCents: optionalCents,
  /** F-7: on an expense line of a journal entry, the supplier this cost belongs to (optional). */
  vendorId: optionalShortText,
}))();

export const TransactionSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: z.string(),
  workspaceId: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format (YYYY-MM-DD)"),
  description: z.string().max(2000).default(''),
  totalAmountCents: integer.min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  currency: z.string().optional().default('USD'),
  originalCurrency: optionalText,
  exchangeRate: positiveNumber.finite().default(1),
  payee: optionalText,
  status: z.enum(['draft', 'pending', 'certified', 'void', 'reconciled', 'completed', 'failed', 'flagged', 'reviewed', 'overdue', 'approved']).default('pending'),
  type: z.enum(['actual', 'forecast', 'adjustment', 'reversal', 'journal', 'expense', 'income', 'bank_import']).default('actual'),
  lines: z.array(TransactionLineSchema).min(1).max(100),
  tags: z.array(z.string()).max(10).optional(),
  reference: optionalLabel,
  // labels on the whole entry, for the lines that carry none of their own
  dimensions: optionalMetadata,
  projectId: optionalText,
  classId: optionalText,
  locationId: optionalText,
  isCleared: z.boolean().default(false),
  createdAt: optionalText,
  updatedAt: optionalText,
  parentEventId: optionalText,
  eventId: optionalText,
  reversalEventId: optionalText,
  metadata: optionalMetadata,
}))();

export const ChartAccountSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  name: z.string().min(2).max(100),
  code: z.string().regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  type: z.enum(['asset', 'liability', 'equity', 'income', 'expense', 'cost_of_goods', 'revenue', 'other_income', 'other_expense']),
  category: optionalLabel,
  subtype: optionalText,
  taxCategory: optionalText,
  currency: optionalText,
  balanceCents: integer.default(0),
  description: optionalNote,
  parentId: z.string().nullable().optional(),
  openingBalanceCents: integer.default(0),
  isActive: optionalFlag,
  tags: optionalTags,
}))();

export const WorkspaceSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: z.string(),
  name: z.string().min(2).max(100),
  isClosed: z.boolean().default(false),
  lockDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  fiscalYearEnd: optionalText,
  fiscalYearStartMonth: integer.min(1).max(12).optional(),
  taxRounding: z.enum(['half_up', 'half_even', 'down']).optional(),
  fiscalYearStartDay: integer.min(1).max(28).optional(),
  currency: z.string().default('USD'),
  admins: z.record(z.string(), z.boolean()).optional(),
  createdAt: optionalText,
}))();

export const BankMappingRequestSchema = /* @__PURE__ */ (() => z.object({
  transactions: z.array(z.object({
    id: z.string(),
    description: z.string(),
    amountCents: integer,
  exchangeRate: optionalNumber,
  })),
  workspaceId: z.string(),
  context: optionalText,
}))();

export const WorkspaceIdSchema = /* @__PURE__ */ (() => z.object({
  workspaceId: nonempty
}))();

export const ReportRangeSchema = /* @__PURE__ */ (() => WorkspaceIdSchema.extend({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).optional()
}))();

// --- Enterprise Math API Schemas ---
export const DepreciationRequestSchema = /* @__PURE__ */ (() => z.object({
  type: z.enum(['straight_line', 'declining_balance', 'double_declining_balance', 'sum_of_years_digits']),
  costCents: positiveCents,
  salvageValueCents: nonnegativeCents,
  usefulLifePeriods: positiveCents,
  depreciationRate: z.number().min(0).max(1).optional(),
  multiplier: positiveNumber.max(5).optional(),
  currentPeriod: positiveInt.optional()
}).refine(data => data.salvageValueCents <= data.costCents, {
  message: "salvageValueCents cannot exceed costCents"
}))();

export const ValuationRequestSchema = /* @__PURE__ */ (() => z.object({
  equityCents: optionalCents,
  debtCents: optionalCents,
  costOfEquity: optionalNonnegativeNumber,
  costOfDebt: optionalNonnegativeNumber,
  taxRate: optionalPercent,
  forecastedFCFF: z.array(z.number()).max(100, "Max forecast periods is 100").optional(),
  wacc: optionalNumber,
  terminalGrowthRate: z.number().min(-0.5).max(0.5).optional(),
  workingCapital: optionalNumber,
  retainedEarnings: optionalNumber,
  ebit: optionalNumber,
  mktValueEquity: optionalNumber,
  totalLiabilities: optionalNumber,
  totalAssets: optionalNumber,
  sales: optionalNumber,
}))();

export const TemporalMathRequestSchema = /* @__PURE__ */ (() => z.object({
  type: z.enum(['tax', 'currency']),
  amountCents: integer,
  exchangeRate: optionalPositiveNumber,
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date format (YYYY-MM-DD)"),
  timeSeries: z.array(z.object({
    validFrom: z.string(),
    validTo: z.union([z.string(), z.null()]),
    value: z.number()
  })).max(1000, "Max time series elements is 1000")
}))();

export const KPIRequestSchema = /* @__PURE__ */ (() => z.object({
  netProfitCents: optionalNumber,
  investmentCostCents: optionalNumber,
  discountRate: z.number().gt(-1).optional(),
  initialInvestmentCents: optionalNumber,
  cashFlowsCents: z.array(z.number()).max(100, "Max cashFlow elements is 100").optional(),
  revenueCents: optionalNumber,
  cogsCents: optionalNumber,
  fixedCostsCents: optionalNumber,
  variableCostPerUnitCents: optionalNumber,
  pricePerUnitCents: optionalNumber,
  currentAssetsCents: optionalNumber,
  currentLiabilitiesCents: optionalNumber,
  inventoryCents: optionalNumber,
  totalLiabilitiesCents: optionalNumber,
  totalEquityCents: optionalNumber
}))();

export const AmortizationRequestSchema = /* @__PURE__ */ (() => z.object({
  principalCents: nonnegativeCents,
  annualInterestRate: z.number().nonnegative(),
  totalPeriods: positiveCents,
  paymentsPerYear: positiveInt.optional()
}))();

export const InventoryWACRequestSchema = /* @__PURE__ */ (() => z.object({
  currentQty: nonnegativeCents,
  currentValueCents: nonnegativeCents,
  incomingQty: nonnegativeCents,
  incomingValueCents: nonnegativeCents
}))();

export const InventoryEOQRequestSchema = /* @__PURE__ */ (() => z.object({
  annualDemand: nonnegativeCents,
  costPerOrderCents: nonnegativeCents,
  holdingCostPerUnitCents: nonnegativeCents
}))();

export const BankLineUpdateSchema = /* @__PURE__ */ (() => z.object({
  // OPEN-148: 'reconciled' is set only by completing a reconciliation, never by a client update
  status: z.enum(['matched', 'unmatched', 'excluded', 'pending', 'ignored']).optional(),
  matchedTransactionId: z.string().nullable().optional(),
  /** entries shown with the matched one (a posting and its reversal) that the same match reconciled */
  matchedCompanionTransactionIds: z.array(z.string().min(1)).max(20).nullable().optional(),
  ruleId: z.string().nullable().optional(),
  category: optionalShortText,
  notes: optionalReason,
  isReviewed: optionalFlag,
  confidence: z.number().min(0).max(1).optional(),
  // MA12: trust flags stamped when the line's suggestion is accepted — read by the practice no-touch rate
  acceptedUnchanged: optionalFlag,
  humanEdited: optionalFlag,
}).strict())();

/** A bank statement line sent with an import (POST /api/v1/transactions/bulk); the server adds workspace and user. */
export const BankLineImportSchema = /* @__PURE__ */ (() => z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,127}$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  description: z.string().max(1000).default(''),
  amountCents: integer.refine(Number.isSafeInteger),
  reference: optionalShortText,
  status: z.enum(['pending', 'matched']).default('pending'),
  matchedTransactionId: z.string().nullable().optional(),
  accountId: optionalShortText,
  /** EG-9: the statement line's source fingerprint (generateImportIdentity); the server keeps one line per fingerprint */
  importIdentity: nonempty.max(300).optional(),
  /** B-5: the file and row the browser says the line came from (as sent, never checked against a file) */
  importFile: trimmedNonempty.max(200).optional(),
  importRow: integer.min(1).max(1_000_000).optional(),
}).strict())();

/** Discount, retainage and tax fields shared by invoices and bills (src/areas/tax/domain/taxCodes.ts, documentMath.ts). */
const documentTaxFields = {
  discountCents: optionalCents,
  retainageCents: optionalCents,
  depositCents: optionalCents,
  taxInclusive: optionalFlag,
  taxCents: optionalCents,
  salesTaxCents: optionalCents,
  taxVersion: z.literal(2).optional(),
  lineSumCents: optionalInteger,
  taxCodeId: optionalShortText,
  taxTreatment: z.enum(['standard', 'zero_rated', 'exempt', 'reverse_charge', 'out_of_scope']).optional(),
  taxBreakdown: taxBreakdownSchema,
  pricesIncludeTax: optionalFlag,
};

/** A credit note / vendor credit carries the tax of the document it credits (L-118). */
const creditTaxFields = {
  taxAmountCents: optionalCents,
  taxInclusive: optionalFlag,
  taxVersion: z.literal(2).optional(),
  taxTreatment: documentTaxFields.taxTreatment,
};

export const InvoiceSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  customerId: optionalText,
  customerName: optionalShortText,
  vendorId: optionalText,
  number: optionalLabel,
  amountCents: optionalCents,
  amountPaidCents: optionalCents,
  settledByRecordsCents: optionalCents,
  currency: z.string().max(10).optional(),
  exchangeRate: optionalPositiveNumber,
  status: z.enum(['draft', 'pending', 'paid', 'partially_paid', 'overdue', 'sent', 'approved', 'rejected', 'invoiced', 'void', 'cancelled']),
  date: optionalText,
  dueDate: optionalText,
  paymentToken: optionalText,
  numberNormalized: optionalText,
  notes: optionalLongText,
  taxRate: optionalPercent,
  taxAmountCents: optionalCents,
  lines: optionalRows,
  items: optionalRows,
  tags: optionalTags,
  metadata: optionalMetadata,
  isLocked: optionalFlag,
  lockedAt: optionalText,
  reversalEventId: optionalText,
  // Fields the invoice form saves that were silently dropped before (L-114)
  type: z.enum(['standard', 'recurring', 'progress', 'estimate', 'quote', 'change-order', 'time-materials']).optional(),
  recurringInterval: z.enum(['monthly', 'weekly', 'yearly']).optional(),
  paymentTerms: z.string().max(50).optional(),
  progressPercentage: optionalPercent,
  milestone: optionalShortText,
  paymentDate: optionalText,
  paidAt: optionalText,
  posted: optionalFlag,
  /** Invoice approval (BE-04): the signature or the note that sent it back (src/lib/invoiceApproval.ts). */
  approval: z.object({
    state: z.enum(['awaiting', 'approved', 'rejected']),
    thresholdCents: nonnegativeCents,
    requestedAt: z.string().max(60).optional(),
    requestedBy: optionalShortText,
    decidedAt: z.string().max(60).optional(),
    decidedBy: optionalShortText,
    note: optionalNote,
  }).strict().optional(),
  ...documentTaxFields,
}))();

export const BillSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  vendorId: nonempty,
  vendorName: optionalShortText,
  number: optionalLabel,
  amountCents: nonnegativeCents,
  exchangeRate: optionalPositiveNumber,
  taxAmountCents: optionalCents,
  taxRate: optionalPercent,
  receiptUrl: z.string().url().or(z.string().max(500)).optional(),
  splits: optionalRows,
  projectId: optionalText,
  issueDate: optionalText,
  date: optionalText,
  numberNormalized: optionalText,
  duplicateDate: optionalText,
  dueDate: z.string(),
  status: z.enum(['draft', 'pending', 'approved', 'paid', 'partially_paid', 'overdue', 'unpaid', 'void', 'rejected', 'cancelled']),
  tags: optionalTags,
  metadata: optionalMetadata,
  reversalEventId: optionalText,
  isLocked: optionalFlag,
  lockedAt: optionalText,
  paymentToken: optionalText,
  amountPaidCents: optionalCents,
  settledByRecordsCents: optionalCents,
  // Fields the bill form saves that were silently dropped before (L-114)
  currency: z.string().max(10).optional(),
  paymentDate: optionalText,
  paidAt: optionalText,
  selfAssessedTaxCents: optionalCents,
  posted: optionalFlag,
  ...documentTaxFields,
}))();

export const OrderSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  customerId: optionalText,
  customerName: optionalShortText,
  orderNumber: optionalLabel,
  number: optionalLabel,
  amountCents: nonnegativeCents,
  status: z.enum(['draft', 'pending', 'shipped', 'cancelled', 'fulfilled', 'completed', 'paid']),
  date: optionalText,
  items: optionalRows,
  lines: optionalRows,
  notes: optionalLongText,
  metadata: optionalMetadata,
}))();

export const ProjectSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  name: id200,
  description: optionalLongText,
  type: z.enum(['book', 'event', 'campaign', 'general']).optional(),
  status: z.enum(['active', 'completed', 'archived']),
  pipelineStage: z.enum(['planning', 'in_progress', 'review', 'completed', 'archived']).optional(),
  budgetCents: optionalCents,
  costCodes: optionalRows,
  laborBuckets: optionalRows,
  materialsBuckets: optionalRows,
  subcontractCosts: optionalRows,
  dimensions: optionalTags,
  tags: optionalTags,
  metadata: optionalMetadata,
  // #924: each partner's share is a real percentage, and the shares cannot add up to more than the whole
  splitRules: z.array(z.object({
    partnerId: id200,
    partnerName: optionalShortText,
    percentage: z.number().finite().gt(0).max(100),
  }).passthrough()).max(100).optional()
    .refine(rules => !rules || rules.reduce((sum, rule) => sum + rule.percentage, 0) <= 100 + 1e-9, { message: 'The split rules add up to more than 100%.' }),
}))();

export const AdminUserUpdateSchema = /* @__PURE__ */ (() => z.object({
  role: z.enum(["client", "admin"]).optional(),
  customLimit: z.number().nonnegative().nullable().optional(),
  computeCreditLimit: z.number().nonnegative().nullable().optional()
}).strict())();

export const AdminWorkspaceUpdateSchema = /* @__PURE__ */ (() => z.object({
  plan: z.enum(["sandbox", "starter", "pro", "enterprise"]).optional(),
  concurrentUserLimit: optionalNonnegativeNumber,
  maxSeats: optionalNonnegativeNumber,
  computeCreditBalance: optionalNonnegativeNumber,
  apiQuotaMonthlyLimitCents: optionalNonnegativeNumber,
  creditCostMultiplier: positiveNumber.optional(),
  quotaCentsMultiplier: positiveNumber.optional(),
  bypassBilling: optionalFlag,
  customKeyCreditCharge: optionalNonnegativeNumber,
  customKeyCentsCharge: optionalNonnegativeNumber,
  freeWorkspaceTxCap: optionalNonnegativeNumber,
}).strict())();

export const AdminGlobalConfigSchema = /* @__PURE__ */ (() => z.object({
  creditCostMultiplier: positiveNumber,
  quotaCentsMultiplier: positiveNumber,
  bypassBilling: z.boolean(),
  customKeyCreditCharge: z.number().nonnegative(),
  customKeyCentsCharge: z.number().nonnegative(),
  maxRegistrationLimit: z.number().nonnegative(),
  freeWorkspaceTxCap: z.number().nonnegative(),
}).strict())();

/**
 * #1335 B5: the workspace policy defaults an admin may set globally. Strictly the operational
 * limit/pricing fields only — plan (the paid subscription), computeCreditBalance (balances),
 * maxSeats (seats) and the grant ledger are deliberately NOT here, so a defaults apply can
 * never overwrite an individual's subscription, balance, seats or grants.
 */
export const AdminWorkspaceDefaultsSchema = /* @__PURE__ */ (() => z.object({
  concurrentUserLimit: optionalNonnegativeNumber,
  apiQuotaMonthlyLimitCents: optionalNonnegativeNumber,
  creditCostMultiplier: positiveNumber.optional(),
  quotaCentsMultiplier: positiveNumber.optional(),
  customKeyCreditCharge: optionalNonnegativeNumber,
  customKeyCentsCharge: optionalNonnegativeNumber,
  freeWorkspaceTxCap: optionalNonnegativeNumber,
}).strict())();

/** B5: preview the edited defaults before any workspace is changed. */
export const AdminWorkspaceDefaultsPreviewSchema = /* @__PURE__ */ (() => z.object({
  defaults: AdminWorkspaceDefaultsSchema,
  startAfter: z.string().max(200).optional(),
}).strict())();

/** B5: apply the defaults to a chosen set of workspaces (the safe-preview targets). */
export const AdminWorkspaceDefaultsApplySchema = /* @__PURE__ */ (() => z.object({
  defaults: AdminWorkspaceDefaultsSchema,
  workspaceIds: z.array(z.string().min(1)).min(1).max(100)
    .transform(ids => [...new Set(ids)]),
}).strict())();

export const ReceiptLineItemSchema = /* @__PURE__ */ (() => z.object({
  description: z.string().min(1, "Line description is required").max(500),
  amountCents: z.number().int("amountCents must be an integer").min(0),
  category: z.string().min(1, "Category is required").max(500),
  quantity: positiveNumber.finite(),
  unitPriceCents: z.number().int("unitPriceCents must be an integer").min(0),
  tags: optionalTags
}))();

export const ReceiptPayloadSchema = /* @__PURE__ */ (() => z.object({
  vendorName: z.string().min(1, "Vendor name is required").max(200),
  date: optionalText,
  totalAmountCents: z.number().int("totalAmountCents must be an integer").min(0),
  taxAmountCents: z.number().int("taxAmountCents must be an integer").min(0),
  tipAmountCents: z.number().int("tipAmountCents must be an integer").min(0),
  discountAmountCents: z.number().int("discountAmountCents must be an integer").min(0).optional().default(0),
  serviceChargeAmountCents: z.number().int("serviceChargeAmountCents must be an integer").min(0).optional().default(0),
  roundingAdjustmentCents: z.number().int("roundingAdjustmentCents must be an integer").optional().default(0),
  categorySuggestion: z.string().min(1, "Category suggestion is required").max(500),
  lines: z.array(ReceiptLineItemSchema)
}))();

export const ErrorTelemetrySchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  workspaceId: z.string().max(128).default('unassigned'),
  userId: z.string().max(128).optional(),
  userEmail: z.string().max(256).optional(),
  message: z.string().max(2000),
  stack: z.string().max(4000).optional(),
  componentStack: optionalLongText,
  url: optionalReason,
  userAgent: optionalNote,
  appVersion: z.string().max(50).optional(),
  release: z.string().max(50).optional(),
  source: z.enum(['frontend', 'backend', 'api']).default('frontend'),
  severity: z.enum(['error', 'warning', 'fatal']).default('error'),
  metadata: z.record(z.string().max(64), z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]))
    .refine(value => Object.keys(value).length <= 20 && JSON.stringify(value).length <= 4096, 'metadata is too large').optional(),
  ticketId: z.string().max(128).optional(),
  createdAt: optionalText
}))();

export const PaymentAllocationSchema = /* @__PURE__ */ (() => z.object({
  documentId: nonempty,
  documentType: z.enum(['invoice', 'bill']),
  amountCents: positiveCents
}))();

export const PaymentSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  direction: z.enum(['received', 'made']),
  contactId: nonempty,
  contactName: optionalShortText,
  date: isoDay,
  amountCents: positiveCents,
  currency: z.string().optional().default('USD'),
  exchangeRate: optionalPositiveNumber,
  method: z.enum(['cash', 'check', 'bank_transfer', 'card', 'other']),
  reference: optionalShortText,
  depositAccountId: nonempty,
  allocations: z.array(PaymentAllocationSchema),
  unappliedCents: nonnegativeCents,
  status: z.enum(['draft', 'posted', 'void']).default('posted'),
  createdAt: optionalText,
  updatedAt: optionalText
}))();

export const EstimateSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  customerId: nonempty,
  customerName: optionalShortText,
  number: optionalLabel,
  amountCents: positiveCents,
  date: isoDay,
  expiryDate: optionalText,
  status: z.enum(['draft', 'sent', 'accepted', 'declined', 'expired', 'converted']).default('draft'),
  convertedInvoiceId: optionalText,
  lines: z.array(z.object({
    description: nonempty,
    quantity: positiveNumber,
    unitPriceCents: nonnegativeCents,
    amountCents: nonnegativeCents,
    dimensions: z.record(z.string(), z.string()).optional()
  })),
  notes: optionalLongText,
  createdAt: optionalText,
  updatedAt: optionalText
}))();

export const CreditNoteSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  customerId: nonempty,
  customerName: optionalText,
  number: optionalText,
  invoiceId: optionalText,
  /** TB-4: the credited invoice line this credit belongs to, so its labels land only there. */
  invoiceLineId: id200.optional(),
  /** TB-4: explicit credit lines with an account and labels; used instead of spreading over the invoice. */
  lines: z.array(z.object({
    description: optionalText,
    quantity: optionalPositiveNumber,
    rateCents: optionalCents,
    amountCents: nonnegativeCents,
    accountId: optionalText,
    dimensions: z.record(z.string(), z.string()).optional(),
  })).max(500).optional(),
  amountCents: positiveCents,
  remainingCents: optionalCents,
  date: isoDay,
  reason: optionalReason,
  status: z.enum(['draft', 'open', 'applied', 'partially_applied', 'void']).default('open'),
  currency: optionalText, // none is the books' own, as on an invoice
  exchangeRate: optionalPositiveNumber,
  tags: optionalTags,
  metadata: optionalMetadata,
  ...creditTaxFields,
  // BF-06: goods the customer sent back, per stock line of the credited invoice
  returnedGoods: z.array(z.object({
    invoiceLineId: id200,
    itemId: id200,
    quantity: positiveNumber.finite(),
  }).strict()).max(500).optional(),
}))();

export const VendorCreditSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: z.string(),
  vendorId: nonempty,
  vendorName: optionalText,
  number: optionalText,
  billId: optionalText,
  amountCents: positiveCents,
  remainingCents: optionalCents,
  date: isoDay,
  reason: optionalReason,
  status: z.enum(['draft', 'open', 'applied', 'partially_applied', 'void']).default('open'),
  currency: optionalText, // none is the books' own, as on an invoice
  exchangeRate: optionalPositiveNumber,
  tags: optionalTags,
  metadata: optionalMetadata,
  ...creditTaxFields,
  accountId: optionalText,
  // BF-07: stock sent back to the vendor, by line of the credited bill
  returnedGoods: z.array(z.object({
    billLine: nonnegativeCents, itemId: id200,
    quantity: positiveNumber.finite(), valueCents: nonnegativeCents,
  })).max(500).optional(),
}))();

export const AutoRuleConditionSchema = /* @__PURE__ */ (() => z.object({
  vendor: optionalText,
  project: optionalText,
  category: optionalText,
  descriptionContains: optionalText,
  descriptionStartsWith: optionalText,
  amountThreshold: optionalNumber,
  exactAmount: optionalNumber,
  minAmountCents: optionalInteger,
  maxAmountCents: optionalInteger,
  dateRange: z.object({ start: z.string(), end: z.string() }).optional(),
}).strict())();

export const AutoRuleActionSchema = /* @__PURE__ */ (() => z.object({
  targetNodeId: optionalText,
  contactId: optionalShortText,
  targetProject: optionalText,
  targetCategory: optionalText,
  targetClass: optionalText,
  targetLocation: optionalText,
  targetDimensions: z.record(z.string(), z.string()).optional(),
  targetTags: optionalTags,
  flagForReview: optionalFlag,
  descriptionPrefix: optionalText,
  descriptionSuffix: optionalText,
  setNotes: optionalText,
  addTags: optionalTags,
  removeTags: optionalTags,
  setAmountCents: optionalInteger,
  deleteTransaction: optionalFlag,
}).strict())();

export const AutoRuleSchema = /* @__PURE__ */ (() => z.object({
  id: optionalText,
  uid: optionalText,
  workspaceId: optionalText,
  name: optionalText,
  groupName: optionalText,
  condition: AutoRuleConditionSchema,
  action: AutoRuleActionSchema,
  confidence: z.number().min(0).max(1).default(1),
  isHardened: z.boolean().default(true),
  priority: optionalInteger,
  isActive: z.boolean().default(false),
  stopProcessingOnMatch: optionalFlag,
  hitCount: optionalInteger,
  lastTriggeredAt: optionalText,
  createdBy: z.enum(['user', 'ai', 'system']).optional(),
  createdAt: optionalText,
}).strict())();

export type ValidatedTransaction = z.infer<typeof TransactionSchema>;
export type ValidatedChartAccount = z.infer<typeof ChartAccountSchema>;
export type ValidatedWorkspace = z.infer<typeof WorkspaceSchema>;
export type ValidatedTransactionLine = z.infer<typeof TransactionLineSchema>;
