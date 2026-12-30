import { documentCurrency } from './bookCurrency';
import { currencyDigits, minorToMajor, openBooksCurrency } from './currencyMinorUnits';
import { AutoRule, ChartAccount, DimensionNode, Transaction, TransactionLine } from '../types';
import { lineLabel } from './canonicalLineDimensions';
import { lineLabelIsOneOf, withLineLabel } from './dimensionUtils';
import { resolveAccountRole } from './accountUtils';
import { isCashAccount, isPostable, isTransactionInDateRange, entryCurrencyTotal } from './txFilters';
import { shellWords } from '../locales/areas/shell-words';
import { buildPreviewPosting, type PreviewPosting } from '../areas/accounting/domain/postingPreview';

/**
 * Pure-math Rules Evaluation & Backfill Engine
 * Handles condition matching, action execution, dry-run simulation, and batch reprocessing.
 */

export const ruleGroupName = (rule: AutoRule): string => rule.groupName || 'General';

/** Missing group flags keep legacy rules enabled. A disabled member gates the whole group. */
export function disabledRuleGroups(rules: AutoRule[]): Set<string> {
  return new Set(rules.filter(rule => rule.groupIsActive === false).map(ruleGroupName));
}

export function sortRulesByPriority(rules: AutoRule[]): AutoRule[] {
  return [...rules].sort((a, b) => {
    const priorityA = a.priority ?? 100;
    const priorityB = b.priority ?? 100;
    return priorityA - priorityB;
  });
}

/**
 * Whether a condition limits anything, by the same tests `evaluateRuleCondition` applies: blank text, zero or
 * negative amounts and an empty date range are ignored there, so a condition made only of those matches every entry.
 */
export function hasEffectiveRuleCondition(cond: AutoRule['condition'] | undefined): boolean {
  if (!cond) return false;
  const text = (v: string | undefined) => typeof v === 'string' && v.trim().length > 0;
  const positive = (v: number | null | undefined) => typeof v === 'number' && v > 0;
  return text(cond.descriptionContains) || text(cond.descriptionStartsWith) || text(cond.vendor) || text(cond.project) || text(cond.category)
    || positive(cond.amountThreshold) || positive(cond.exactAmount) || positive(cond.minAmountCents) || positive(cond.maxAmountCents)
    || Boolean(cond.dateRange?.start || cond.dateRange?.end);
}

function normalizeDescriptionMatch(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function evaluateRuleCondition(rule: AutoRule, tx: Transaction, bookCurrency?: string): boolean {
  if (rule.isActive === false || rule.groupIsActive === false) return false;
  const cond = rule.condition;
  if (!cond) return false;

  const desc = (tx.description || '').toLowerCase();
  const payee = (tx.payee || '').toLowerCase();

  // 1. Description contains. The generated merchant key and source text use this same normalization,
  // so punctuation and Hebrew niqqud don't make an immediately-created rule miss its source transaction.
  if (cond.descriptionContains && cond.descriptionContains.trim().length > 0) {
    const searchTarget = cond.descriptionContains.trim().toLowerCase();
    const normalizedTarget = normalizeDescriptionMatch(searchTarget);
    const matches = normalizedTarget
      ? normalizeDescriptionMatch(tx.description || '').includes(normalizedTarget) || normalizeDescriptionMatch(tx.payee || '').includes(normalizedTarget)
      : desc.includes(searchTarget) || payee.includes(searchTarget);
    if (!matches) return false;
  }

  // 1b. Description starts with
  if (cond.descriptionStartsWith && cond.descriptionStartsWith.trim().length > 0) {
    const searchTarget = cond.descriptionStartsWith.trim().toLowerCase();
    if (!desc.startsWith(searchTarget) && !payee.startsWith(searchTarget)) {
      return false;
    }
  }

  // 2. Vendor / Payee match
  if (cond.vendor && cond.vendor.trim().length > 0) {
    const searchVendor = cond.vendor.trim().toLowerCase();
    if (!payee.includes(searchVendor) && !desc.includes(searchVendor)) {
      return false;
    }
  }

  // 3. Project match
  if (cond.project && cond.project.trim().length > 0) {
    const txProject = (tx.projectId || '').toLowerCase();
    const hasLineProject = tx.lines?.some(l => (lineLabel(l, 'project') || '').toLowerCase().includes(cond.project!.trim().toLowerCase()));
    if (!txProject.includes(cond.project.trim().toLowerCase()) && !hasLineProject) {
      return false;
    }
  }

  // 4. Category match
  if (cond.category && cond.category.trim().length > 0) {
    const targetCat = cond.category.trim().toLowerCase();
    const hasCat = tx.lines?.some(l => (l.category || '').toLowerCase().includes(targetCat) || (l.accountName || '').toLowerCase().includes(targetCat));
    if (!hasCat) return false;
  }

  // 5. Amount threshold (>= amount in dollars/cents)
  // a rule's limits are in the entry's own currency; a foreign entry's stored total is in the books'
  const books = bookCurrency || openBooksCurrency();
  const currency = tx.currency || books;
  const total = entryCurrencyTotal(tx, books);
  const amountDollars = minorToMajor(total, currency);
  if (cond.amountThreshold !== undefined && cond.amountThreshold !== null && cond.amountThreshold > 0) {
    if (amountDollars < cond.amountThreshold) return false;
  }

  // 6. Exact amount match (in dollars)
  if (cond.exactAmount !== undefined && cond.exactAmount !== null && cond.exactAmount > 0) {
    // compared in minor units: a fixed tolerance would cover nine fils in a three-decimal currency
    if (Math.round(cond.exactAmount * 10 ** currencyDigits(currency)) !== total) return false;
  }

  // 6b. Min / Max amount cents
  if (cond.minAmountCents !== undefined && cond.minAmountCents > 0) {
    if (total < cond.minAmountCents) return false;
  }
  if (cond.maxAmountCents !== undefined && cond.maxAmountCents > 0) {
    if (total > cond.maxAmountCents) return false;
  }

  // 7. Date range match
  if (cond.dateRange?.start || cond.dateRange?.end) {
    if (!isTransactionInDateRange(tx, cond.dateRange.start, cond.dateRange.end)) {
      return false;
    }
  }

  return true;
}

/** `nodes`: the workspace's label values, so a rule's class/location/project name is stored as its node (ARCH-2). */
export interface RuleActionContext { workspaceId: string; accounts: ChartAccount[]; currency?: string; nodes?: readonly DimensionNode[] }
export interface RuleRecategorization { id: string; bankAccountId: string; toAccountId: string; expectedUpdatedAt?: string }
export interface RuleActionResult { modifiedTx: Transaction; changes: string[]; recategorization?: RuleRecategorization; error?: string }

export const hasFinancialRuleAction = (rule: AutoRule): boolean => !!(rule.action?.targetAccountId || rule.action?.targetTransactionKind);

export const hasOrdinaryRuleAction = (rule: AutoRule): boolean => Object.entries(rule.action).some(([key, value]) =>
  !['targetAccountId', 'targetTransactionKind', 'bankAccountId', 'contactId', 'setAmountCents', 'deleteTransaction'].includes(key) && value !== undefined && value !== false && value !== '' && (!Array.isArray(value) || value.length > 0));

/** Preview the existing recategorize contract; money and the bank-side line never change. */
function previewFinancialAction(rule: AutoRule, tx: Transaction, context?: RuleActionContext): RuleActionResult {
  const refuse = (error: string): RuleActionResult => ({ modifiedTx: tx, changes: [], error });
  if (!context || tx.workspaceId !== context.workspaceId) return refuse(shellWords.t('rulesEngine.loadCurrentWorkspaceChartBefore'));
  if (hasOrdinaryRuleAction(rule)) return refuse(shellWords.t('rulesEngine.keepAccountTypeActionsSeparate'));
  if (tx.status === 'certified' || tx.isLocked || tx.type === 'reversal' || tx.eventId || tx.parentEventId ||
      ['invoiceId', 'billId', 'paymentId', 'loanId', 'payrollId', 'assetId'].some(key => tx.metadata?.[key])) {
    return refuse(shellWords.t('rulesEngine.entryLinkedDocumentLockedUse'));
  }
  if (tx.lines.length !== 2 || tx.lines.some(line => line.splitAllocations?.length || line.taxAmountCents || line.taxRate) || tx.taxAmountCents) {
    return refuse(shellWords.t('rulesEngine.accountTypeRulesSupportStandalone'));
  }
  if (tx.lines.some(line => !Number.isSafeInteger(line.amountCents)) || tx.lines[0].amountCents === 0 || tx.lines[0].amountCents !== -tx.lines[1].amountCents) {
    return refuse(shellWords.t('rulesEngine.entryNotBalancedPairInteger'));
  }
  const accounts = new Map(context.accounts.filter(account => account.workspaceId === context.workspaceId).map(account => [account.id, account]));
  const cashLines = tx.lines.filter(line => isCashAccount(accounts.get(line.accountId)));
  const bankId = rule.action.bankAccountId || (cashLines.length === 1 ? cashLines[0].accountId : undefined);
  const bank = bankId && accounts.get(bankId);
  const bankLine = tx.lines.find(line => line.accountId === bankId);
  if (!bank || !isCashAccount(bank) || !bankLine) return refuse(shellWords.t('rulesEngine.chooseBankAccountPreserveAutomatic'));
  const counter = tx.lines.find(line => line.accountId !== bank.id);
  if (!counter) return refuse(shellWords.t('rulesEngine.chooseDifferentCounterpartyAccount'));
  const target = accounts.get(rule.action.targetAccountId || counter.accountId);
  if (!target || target.isArchived || target.archived || target.id === bank.id) return refuse(shellWords.t('rulesEngine.chooseActiveDifferentAccountFrom'));
  const transfer = isCashAccount(target);
  const kind = rule.action.targetTransactionKind;
  if (kind === 'transfer' && !transfer) return refuse(shellWords.t('rulesEngine.transferNeedsExistingBankCash'));
  const targetRole = resolveAccountRole(target);
  if (kind === 'expense' && (transfer || !['expense', 'cogs'].includes(targetRole) || tx.type === 'income')) return refuse(shellWords.t('rulesEngine.expenseNeedsExistingExpenseCogs'));
  const currentCounter = accounts.get(counter.accountId);
  const unit = (account: ChartAccount) => documentCurrency(account, context);
  if (!currentCounter || unit(currentCounter) !== unit(target) || (transfer && unit(bank) !== unit(target))) return refuse(shellWords.t('rulesEngine.chooseAccountSameCurrencyRule'));
  const lines = tx.lines.map(line => {
    if (line.accountId === bank.id) return line;
    const moved = { ...line, accountId: target.id, accountName: target.name };
    if (transfer) moved.isTransfer = true;
    else delete moved.isTransfer;
    return moved;
  });
  const modifiedTx = { ...tx, lines };
  if (transfer) {
    modifiedTx.isTransfer = true;
    modifiedTx.transferDetails = bankLine.amountCents < 0 ? { fromAccountId: bank.id, toAccountId: target.id } : { fromAccountId: target.id, toAccountId: bank.id };
  } else {
    delete modifiedTx.isTransfer; delete modifiedTx.transferDetails;
    if (tx.metadata && 'isTransfer' in tx.metadata) {
      modifiedTx.metadata = { ...tx.metadata };
      delete modifiedTx.metadata.isTransfer;
    }
  }
  if (JSON.stringify(modifiedTx) === JSON.stringify(tx)) return { modifiedTx: tx, changes: [] };
  return { modifiedTx, changes: [`Counterparty account: ${target.name}`, transfer ? 'Classified as transfer' : 'Transfer classification cleared'],
    recategorization: { id: tx.id, bankAccountId: bank.id, toAccountId: target.id, ...(tx.updatedAt ? { expectedUpdatedAt: tx.updatedAt } : {}) } };
}

export function applyRuleAction(rule: AutoRule, tx: Transaction, context?: RuleActionContext): RuleActionResult {
  if (hasFinancialRuleAction(rule)) return previewFinancialAction(rule, tx, context);
  const changes: string[] = [];
  const act = rule.action;
  if (!act) return { modifiedTx: tx, changes };

  const labelsSet = new Set<'project' | 'class' | 'location'>();
  const updatedLines: TransactionLine[] = (tx.lines || []).map(line => {
    const newLine: TransactionLine = { ...line };

    if (act.targetCategory && line.category !== act.targetCategory) {
      newLine.category = act.targetCategory;
    }

    if (act.targetNodeId && line.accountId !== act.targetNodeId) {
      newLine.accountId = act.targetNodeId;
    }

    // ARCH-2: a label is compared by name and set through the line's map. Set on the old field alone, the ledger door
    // put the map's value back (the rule changed nothing); compared with the old field, which holds the node id since
    // step 1, a line already labelled looked different and was rewritten on every run.
    const labels: Array<['project' | 'class' | 'location', string | undefined]> = [
      ['project', act.targetProject], ['class', act.targetClass], ['location', act.targetLocation],
    ];
    for (const [id, target] of labels) {
      const name = target?.trim();
      if (!name || lineLabelIsOneOf(newLine, id, [name], context?.nodes)) continue;
      // The node lookup ignores case and accepts aliases ("retail" finds C1 "Retail"); a line already on that node
      // stays as it is.
      const next = withLineLabel(newLine, id, name, context?.nodes);
      if (lineLabel(next, id) === lineLabel(newLine, id)) continue;
      Object.assign(newLine, next);
      labelsSet.add(id);
    }

    if (act.targetDimensions) {
      newLine.dimensions = { ...(newLine.dimensions || {}), ...act.targetDimensions };
    }

    if (act.targetTags && act.targetTags.length > 0) {
      const existingTags = new Set(newLine.tags || []);
      act.targetTags.forEach(t => existingTags.add(t));
      newLine.tags = Array.from(existingTags);
    }

    if (act.addTags && act.addTags.length > 0) {
      const existingTags = new Set(newLine.tags || []);
      act.addTags.forEach(t => existingTags.add(t));
      newLine.tags = Array.from(existingTags);
    }

    if (act.removeTags && act.removeTags.length > 0) {
      const removeSet = new Set(act.removeTags);
      newLine.tags = (newLine.tags || []).filter(t => !removeSet.has(t));
    }

    return newLine;
  });

  const modifiedTx: Transaction = {
    ...tx,
    lines: updatedLines
  };

  // Transaction level updates
  if (act.flagForReview) {
    modifiedTx.status = 'flagged';
    changes.push('Flagged for review');
  }

  if (act.targetProject && tx.projectId !== act.targetProject) {
    modifiedTx.projectId = act.targetProject;
    changes.push(`Set project to "${act.targetProject}"`);
  }

  if (labelsSet.has('project') && !changes.some(c => c.startsWith('Set project to'))) changes.push(`Set project to "${act.targetProject!.trim()}"`);
  if (labelsSet.has('class')) changes.push(`Set class to "${act.targetClass!.trim()}"`);
  if (labelsSet.has('location')) changes.push(`Set location to "${act.targetLocation!.trim()}"`);

  if (act.descriptionPrefix && !modifiedTx.description.startsWith(act.descriptionPrefix)) {
    modifiedTx.description = `${act.descriptionPrefix}${modifiedTx.description}`;
    changes.push(`Prefixed description with "${act.descriptionPrefix}"`);
  }

  if (act.descriptionSuffix && !modifiedTx.description.endsWith(act.descriptionSuffix)) {
    modifiedTx.description = `${modifiedTx.description}${act.descriptionSuffix}`;
    changes.push(`Suffixed description with "${act.descriptionSuffix}"`);
  }

  if (act.setNotes) {
    // Notes are supported batch annotations; metadata carries server-owned
    // source/reversal lineage and must never be replaced by an automatic rule.
    modifiedTx.notes = act.setNotes;
    changes.push(`Added notes: "${act.setNotes}"`);
  }

  if (act.addTags && act.addTags.length > 0) {
    const existingTags = new Set(modifiedTx.tags || []);
    act.addTags.forEach(t => existingTags.add(t));
    modifiedTx.tags = Array.from(existingTags);
    changes.push(`Added tags: ${act.addTags.join(', ')}`);
  }

  if (act.removeTags && act.removeTags.length > 0) {
    const removeSet = new Set(act.removeTags);
    modifiedTx.tags = (modifiedTx.tags || []).filter(t => !removeSet.has(t));
    changes.push(`Removed tags: ${act.removeTags.join(', ')}`);
  }

  if (act.targetCategory) {
    changes.push(`Categorized to "${act.targetCategory}"`);
  }

  // setAmountCents is ignored: a rule never changes money. It rewrote the stated total without
  // the posted lines, so the entry and the ledger disagreed (L-177; the AI builder already dropped it).

  return { modifiedTx, changes };
}

export interface DryRunMatch {
  transactionId: string;
  txOriginal: Transaction;
  txModified: Transaction;
  matchedRule: AutoRule;
  changes: string[];
  recategorization?: RuleRecategorization;
  /** F-15: the exact lines this entry would carry after the rule, in the same shape as command previews. */
  posting?: PreviewPosting;
  outcomes?: Array<{ kind: 'health_warning' | 'posting' | 'other'; message: string }>;
}

export interface DryRunResult {
  matches: DryRunMatch[];
  errors: Array<{ transactionId: string; ruleId: string; message: string }>;
  summary: {
    totalScanned: number;
    totalMatched: number;
    rulesTriggered: Record<string, number>;
  };
}

/**
 * Dry-run test of rules against transaction ledger
 */
export function dryRunRules(rules: AutoRule[], transactions: Transaction[], context?: RuleActionContext): DryRunResult {
  const disabledGroups = disabledRuleGroups(rules);
  const sortedRules = sortRulesByPriority(rules.filter(r => r.isActive !== false && !disabledGroups.has(ruleGroupName(r))));
  const matches: DryRunMatch[] = [];
  const errors: DryRunResult['errors'] = [];
  const rulesTriggered: Record<string, number> = {};

  const postableTransactions = transactions.filter(t => isPostable(t));

  for (const tx of postableTransactions) {
    let currentTx = { ...tx };

    for (const rule of sortedRules) {
      if (evaluateRuleCondition(rule, currentTx, context?.currency)) {
        const { modifiedTx, changes, recategorization, error } = applyRuleAction(rule, currentTx, context);
        if (error) { errors.push({ transactionId: tx.id, ruleId: rule.id, message: error }); break; }
        if (changes.length > 0) {
          const posting = buildPreviewPosting([modifiedTx], {
            accounts: (context?.accounts || []) as unknown as Array<Record<string, unknown>>,
            currency: context?.currency || modifiedTx.currency,
            workspace: { currency: context?.currency || modifiedTx.currency },
            heldStatus: ['draft', 'pending', 'pending_approval'].includes(String(modifiedTx.status || '')) ? String(modifiedTx.status) : undefined,
          });
          const outcomes = [
            ...(modifiedTx.isFlagged ? [{ kind: 'health_warning' as const, message: 'The rule flags this entry for review; the health check will show it.' }] : []),
            { kind: 'posting' as const, message: 'This rule updates the existing entry; it does not create a new posting or move a draft into the books.' },
          ];
          matches.push({
            transactionId: tx.id,
            txOriginal: tx,
            txModified: modifiedTx,
            matchedRule: rule,
            changes,
            ...(recategorization ? { recategorization } : {}),
            ...(posting ? { posting } : {}),
            outcomes,
          });
          rulesTriggered[rule.id] = (rulesTriggered[rule.id] || 0) + 1;
          currentTx = modifiedTx;
        }

        if (rule.stopProcessingOnMatch) {
          break;
        }
      }
    }
  }

  return {
    matches,
    errors,
    summary: {
      totalScanned: postableTransactions.length,
      totalMatched: matches.length,
      rulesTriggered
    }
  };
}

/**
 * Execute rules on existing transactions and persist updates
 */
export async function executeRulesOnTransactions(
  rules: AutoRule[],
  transactions: Transaction[],
  onUpdateTx: (tx: Transaction) => Promise<void> | void,
  onRecordAudit?: (action: string, details: string) => Promise<void> | void
): Promise<{ processedCount: number; modifiedCount: number; updatedTransactions: Transaction[] }> {
  if (rules.some(hasFinancialRuleAction)) throw new Error('Account/type actions must use the validated recategorize service.');
  const dryRun = dryRunRules(rules, transactions);
  const updatedTransactions: Transaction[] = [];

  for (const match of dryRun.matches) {
    await onUpdateTx(match.txModified);
    updatedTransactions.push(match.txModified);

    if (onRecordAudit) {
      await onRecordAudit(
        'APPLY_AUTO_RULE',
        `Applied rule "${match.matchedRule.name || match.matchedRule.id}" to transaction ${match.transactionId}: ${match.changes.join(', ')}`
      );
    }
  }

  return {
    processedCount: dryRun.summary.totalScanned,
    modifiedCount: dryRun.matches.length,
    updatedTransactions
  };
}
