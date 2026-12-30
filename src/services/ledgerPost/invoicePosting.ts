import { roundConverted } from '../../lib/currencyMinorUnits';
import { isCustomerDepositsAccount, isCustomersAccount, isIncomeAccount, isRetainageReceivableAccount, isSalesTaxAccount, resolveAccountRole, RETAINAGE_RECEIVABLE_KEYS, tradeFirst, RECEIVABLE_KEYS } from '../../lib/accountUtils';
import { postedControl } from '../../lib/postedControl';
import { BookCurrencyMissingError, bookCurrencyFrom } from '../../lib/bookCurrency';
import { type ChartAccount, Invoice } from '../../types';
import { calculateDocumentTax, cashPostedWithDocumentCents, depositAppliedCents } from '../../lib/documentMath';
import { spreadLabels, TransactionTemplates } from '../../kernel/templates/TransactionTemplates';
import { INVOICE_COGS_TYPE, costsAsPosted, planInvoiceCogs, salesComingBack, sameCostEntry } from '../invoiceCogs';
import {
  CONSIGNMENT_COGS_TYPE,
  ensureConsignmentAccruedAccount,
  planInvoiceConsignmentAccruals,
} from '../../lib/consignmentStock';
import { goodsLeaveWith } from '../../lib/deliveries';
import { getAccounts, getDimensionNodes, getTransactions, getWorkspaces, loadInventory, inBaseCurrency, verifyLockDate, findAccount, resolveAccount, lineAccounts, postTxsServerApi, postingToday, documentMinorRate, taxLineStamp, liveDocumentPostings, reversalEntries } from './postingCore';
import type { EntityMutation, LedgerPostContext } from './postingCore';
import { isOpeningBalanceEquity } from '../../lib/openingBalances';

/**
 * The book's currency for a document that names none of its own: the workspace's, or a refusal. A
 * document is never posted into dollars because nobody set the book's currency (CUR-1, #1081).
 */
function documentBookCurrency(workspace: { currency?: string } | undefined, documentCurrency?: string): string {
  const code = bookCurrencyFrom({ currency: documentCurrency || workspace?.currency });
  if (!code) throw new BookCurrencyMissingError();
  return code;
}

/** Income account eligible for an invoice, including rent and other explicitly selected income. */
export function isInvoiceSalesAccount(account: ChartAccount): boolean {
  if (account.isArchived || account.isActive === false || account.role === 'fx_rounding') return false;
  return resolveAccountRole(account) === 'revenue' && isIncomeAccount(account);
}

/** Imported charts can retain title-case account types. */
function isInvoiceReceivable(account: ChartAccount): boolean {
  return !account.isArchived && account.isActive !== false
    && isCustomersAccount({ ...account, type: account.type.toLowerCase() as ChartAccount['type'] });
}

/** A configured mapping must resolve to an eligible account, even when another account could be guessed. */
function invoiceControlAccounts(accounts: ChartAccount[], mappings: Record<string, string>, keys: string[],
  eligible: (account: ChartAccount) => boolean, label: string,
  mappedEligible: (account: ChartAccount) => boolean = eligible): ChartAccount[] {
  const mapped = keys.map(key => mappings[key.toLowerCase()]).find(Boolean);
  if (mapped && !accounts.some(account => account.id === mapped && mappedEligible(account))) {
    throw new Error(`The mapped ${label} account is missing or cannot be used for invoices. Review Workspace Settings.`);
  }
  const usable = accounts.filter(account => eligible(account) || (account.id === mapped && mappedEligible(account)));
  if (!usable.length) throw new Error(`Missing ${label} account. Set up ${label} in Chart of Accounts or Workspace Settings before recording an invoice.`);
  return usable;
}

/**
 * Post standard double-entry journal entries for an invoice.
 * Reverses prior postings instead of deleting them.
 */
export async function postInvoiceLedger(
  invoiceId: string, 
  invoiceData: Partial<Invoice>, 
  workspaceId: string, 
  uid: string, 
  entityMutation?: EntityMutation, 
  context?: LedgerPostContext
): Promise<{ cogsPendingReason?: string }> {
  if (!workspaceId || !invoiceId) return {};

  // an invoice spread over months (K-16) keeps its monthly entries: undo the spread before un-posting it
  const unposting = ['draft', 'rejected', 'void', 'cancelled'].includes(String(invoiceData.status || 'pending'));
  if (unposting && invoiceData.revenueSchedule?.id) {
    throw new Error('This invoice is spread over months: undo the spread first (Sales → Undo spread)');
  }

  const invoiceDate = invoiceData.date || postingToday(context);
  verifyLockDate(invoiceDate, context);

  const accounts = getAccounts(context);
  const workspaces = getWorkspaces(context);
  const currentWs = workspaces.find(w => w.id === workspaceId);
  const mappings = currentWs?.defaultAccountMappings || {};

  // 1. Reversing entries for the standing postings: never one already reversed, and never a
  // separate-lifecycle bad-debt write-off/recovery entry managed exclusively by badDebtService (A8-013)
  const today = postingToday(context);
  // goods that came back name the invoice too, but they are the credit note's own: undone with it, never with the invoice
  const existingTxs = liveDocumentPostings(
    getTransactions(context),
    t => t.metadata?.invoiceId === invoiceId && !t.metadata?.creditNoteId,
    { excludeTypes: new Set(['invoice-bad-debt-writeoff', 'invoice-bad-debt-recovery']) },
  );
  const txsToPost = reversalEntries(existingTxs, {
    uid, workspaceId, today, context,
    describe: () => `Reversal of prior invoice posting (Invoice ${invoiceData.number || invoiceId})`,
    metadata: () => ({ invoiceId, type: 'invoice-reversal' })
  });

  const status = invoiceData.status || 'pending';
  if (status === 'draft' || status === 'rejected' || status === 'void' || status === 'cancelled') {
    // If setting to draft, rejected, voided, or cancelled, reversing prior postings (if any) is sufficient
    // the document itself is saved with them; a new draft has nothing to reverse and is still saved
    if (txsToPost.length > 0 || entityMutation) {
      await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
    }
    return {};
  }

  const rawAmount = invoiceData.amountCents || 0;
  // BM-04: minor units of the document's currency → minor units of the books' (¥ has none, KWD three)
  const rate = documentMinorRate(invoiceData, workspaceId, context);
  const amount = roundConverted(rawAmount * rate);
  if (amount <= 0) {
    // corrected down to nothing: what stood in the books for it is taken back, as for a void
    if (invoiceData.revenueSchedule?.id) throw new Error('This invoice is spread over months: undo the spread first (Sales → Undo spread)');
    if (txsToPost.length > 0 || entityMutation) await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
    return {};
  }

  // saved again after payments or credits settled part of it: they stand on the account it was posted to, so it stays there
  const settledAt = Number(invoiceData.settledByRecordsCents) > 0
    ? postedControl(liveDocumentPostings(getTransactions(context), t => t.metadata?.invoiceId === invoiceId), accounts, invoiceData) : undefined;
  const arAccount = settledAt || resolveAccount(
    tradeFirst(invoiceControlAccounts(accounts, mappings, RECEIVABLE_KEYS, isInvoiceReceivable, 'Accounts Receivable (A/R)',
      a => !a.isArchived && a.isActive !== false && (isInvoiceReceivable(a) || (a.type.toLowerCase() === 'asset' && a.role === 'intercompany')))),
    mappings,
    RECEIVABLE_KEYS,
    isInvoiceReceivable,
    'Accounts Receivable (A/R)'
  );

  const revenueAccount = resolveAccount(
    invoiceControlAccounts(accounts, mappings, ['revenue', 'sales', 'income'], isInvoiceSalesAccount, 'Sales Revenue'),
    mappings,
    ['revenue', 'sales', 'income'],
    isInvoiceSalesAccount,
    'Sales Revenue'
  );

  const cashAccount = resolveAccount(
    accounts,
    mappings,
    ['cash', 'bank', 'checking'],
    a => resolveAccountRole(a) === 'cash',
    'Cash & Cash Equivalents'
  );

  const invoiceNum = invoiceData.number || invoiceId;
  const customer = invoiceData.customerName || 'Customer';

  const taxAmount = roundConverted(calculateDocumentTax(invoiceData) * rate);
  const discountAmount = roundConverted((invoiceData.discountCents || 0) * rate);
  const retainageAmount = roundConverted((invoiceData.retainageCents || 0) * rate);

  const taxAccount = taxAmount > 0 ? resolveAccount(
    accounts,
    mappings,
    ['tax payable', 'sales tax', 'tax liability', 'tax'],
    isSalesTaxAccount,
    'Sales Tax Payable'
  ) : null;

  const discountAccount = discountAmount > 0 ? resolveAccount(
    accounts,
    mappings,
    ['discount', 'sales discount'],
    a => a.type === 'expense' || (isIncomeAccount(a) && a.name.toLowerCase().includes('discount')),
    'Sales Discounts'
  ) : null;
  
  const retainageAccount = retainageAmount > 0 ? resolveAccount(
    accounts,
    mappings,
    RETAINAGE_RECEIVABLE_KEYS,
    isRetainageReceivableAccount,
    'Retainage Receivable'
  ) : null;
  
  // income accounts; Opening Balance Equity only for a customer's opening balance (BA-02)
  const docLines = lineAccounts(invoiceData.items, accounts, revenueAccount, a => isIncomeAccount(a) || isOpeningBalanceEquity(a));
  const accrualLines = TransactionTemplates.buildInvoiceLines({
    invoiceNumber: String(invoiceNum),
    customerName: customer,
    totalCents: amount,
    taxCents: taxAmount,
    discountCents: discountAmount,
    retainageCents: retainageAmount,
    exchangeRate: invoiceData.exchangeRate || 1,
    arAccount,
    revenueAccount,
    lineAccounts: docLines,
    taxAccount,
    taxStamp: taxLineStamp(invoiceData),
    discountAccount,
    retainageAccount
  });

  const accrualTx = {
    uid,
    workspaceId,
    date: invoiceDate,
    description: `Invoice ${invoiceNum} - ${customer}`,
    totalAmountCents: amount,
    currency: documentBookCurrency(currentWs, invoiceData.currency),
    exchangeRate: invoiceData.exchangeRate || 1,
    status: 'completed',
    type: 'actual',
    createdAt: new Date().toISOString(),
    metadata: {
      invoiceId,
      customerId: invoiceData.customerId,
      type: 'invoice-accrual'
    },
    lines: accrualLines
  };
  txsToPost.push(inBaseCurrency(accrualTx, workspaceId, context, invoiceData.metadata?.rateUsed as never));

  // 2.2 Deposit received in advance (AF-03): the money was booked to a Customer Deposits liability
  // when it came in; the invoice moves it against the receivable. Tax stays on the full invoice.
  const depositAmount = roundConverted(depositAppliedCents(invoiceData) * rate);
  if (depositAmount > 0) {
    const depositAccount = resolveAccount(
      accounts,
      mappings,
      ['customer deposits', 'deposits', 'customer advances'],
      isCustomerDepositsAccount,
      'Customer Deposits'
    );
    const description = `Deposit applied to Invoice ${invoiceNum} - ${customer}`;
    txsToPost.push(inBaseCurrency({
      uid,
      workspaceId,
      date: invoiceDate,
      description,
      totalAmountCents: depositAmount,
      currency: documentBookCurrency(currentWs, invoiceData.currency),
      exchangeRate: invoiceData.exchangeRate || 1,
      status: 'completed',
      type: 'actual',
      createdAt: new Date().toISOString(),
      metadata: { invoiceId, customerId: invoiceData.customerId, type: 'invoice-deposit' },
      // DIM-1: it carries the invoice lines' labels, as a payment does, so each one's receivable goes down by its share
      lines: spreadLabels([
        { accountId: depositAccount.id, accountName: depositAccount.name, amountCents: depositAmount, description, exchangeRate: rate },
        { accountId: arAccount.id, accountName: arAccount.name, amountCents: -depositAmount, description, exchangeRate: rate },
      ], docLines),
    }, workspaceId, context, invoiceData.metadata?.rateUsed as never));
  }

  // 2.5 Cost of goods sold for lines that sell inventory items (the server moves the stock). Where
  // deliveries ship the goods (BF-08 step 2) an invoice made from an order books none, unless it
  // already shipped its goods before the workspace switched (an edit keeps that). An invoice made
  // from no order has no order to deliver from, so it ships its own goods.
  const fromOrder = Boolean(invoiceData.metadata?.convertedFromEstimateId);
  const shipsGoods = goodsLeaveWith(currentWs) === 'invoice' || !fromOrder || existingTxs.some(t => t.metadata?.type === INVOICE_COGS_TYPE || t.metadata?.type === CONSIGNMENT_COGS_TYPE);
  // M-21 step 2: the standard each existing sale line was already posted at. Reposting an invoice
  // reverses its old cost-of-goods entries and rebuilds them; a line whose standard has since changed
  // must keep the basis it was posted at, or the repost would reprice it and leave Inventory out of step.
  const originalStandards = new Map<string, { itemId: string; cohorts: Array<{ standardCostCents: number; quantity: number }> }>();
  for (const tx of existingTxs) {
    const meta = tx.metadata as { type?: string; cogsForLineId?: string; inventoryItemId?: string; standardCostCents?: number; quantity?: number; standardQty?: number; standards?: Array<{ standardCostCents?: number; quantity?: number }> } | undefined;
    if (meta?.type === INVOICE_COGS_TYPE && typeof meta.cogsForLineId === 'string' && typeof meta.inventoryItemId === 'string') {
      // the accumulated basis of the line, as recorded by its most recent cost-of-goods entry: the
      // cohort list when present, or the single standard the entry posted at (the units it applies to
      // are the split recorded when a later edit added units at the then-current standard)
      const cohorts = Array.isArray(meta.standards)
        ? meta.standards.filter(c => typeof c?.standardCostCents === 'number' && Number.isFinite(c?.quantity) && (c?.quantity as number) > 0)
          .map(c => ({ standardCostCents: c.standardCostCents as number, quantity: c.quantity as number }))
        : (typeof meta.standardCostCents === 'number'
          ? [{ standardCostCents: meta.standardCostCents, quantity: typeof meta.standardQty === 'number' ? meta.standardQty : Number(meta.quantity) || 0 }]
          : []);
      if (cohorts.length > 0) originalStandards.set(meta.cogsForLineId, { itemId: meta.inventoryItemId, cohorts });
    }
  }
  const loadedInventory = shipsGoods ? await loadInventory(invoiceData, context) : [];
  const dimensionNodes = getDimensionNodes(context);
  const cogsAccount = findAccount(accounts, mappings, ['cogs', 'cost of goods sold', 'direct costs'], a => resolveAccountRole(a) === 'cogs');
  const cogs = !shipsGoods ? { entries: [], pendingReason: undefined } : planInvoiceCogs({
    invoiceId, invoice: invoiceData, date: invoiceDate, uid, workspaceId,
    baseCurrency: documentBookCurrency(currentWs),
    inventoryAccount: findAccount(accounts, mappings, ['inventory', 'stock', 'inventory asset'], a => resolveAccountRole(a) === 'inventory'),
    cogsAccount,
    items: loadedInventory,
    comingBack: salesComingBack(existingTxs),
    originalCosts: costsAsPosted(existingTxs),
    dimensionNodes,
    // M-21 step 2: a workspace posting at standard relieves the stock at the item's standard
    postAtStandard: Boolean(currentWs?.standardCosting?.enabled),
    originalStandards,
  });
  // when every cost entry would come out the same, the invoice keeps the ones it has: their stock moves and a later cost run
  // (EG-1) know the sale by them. One that changed, or whose cost was corrected since, and all are posted anew together
  const posted = existingTxs.filter(t => t.metadata?.type === INVOICE_COGS_TYPE);
  const free = new Set(posted.filter(t => !existingTxs.some(x => x.metadata?.correctsTxId === t.id)));
  const same = posted.length === cogs.entries.length && cogs.entries.every(entry => {
    const found = [...free].find(t => sameCostEntry(t, entry));
    return found !== undefined && free.delete(found);
  });
  const standing = new Set(same ? posted.map(t => t.id) : []);
  txsToPost.splice(0, txsToPost.length, ...txsToPost.filter(t => !standing.has(t.metadata?.reversesTxId as string)), ...(same ? [] : cogs.entries));
  if (shipsGoods && dimensionNodes.length > 0) {
    const { account: accruedAccount, created: accruedCreated } = ensureConsignmentAccruedAccount(accounts, workspaceId, uid);
    const consignmentAccruals = planInvoiceConsignmentAccruals({
      invoiceId,
      invoice: invoiceData,
      date: invoiceDate,
      uid,
      workspaceId,
      baseCurrency: documentBookCurrency(currentWs),
      cogsAccount: cogsAccount ? { id: cogsAccount.id, name: cogsAccount.name } : null,
      accruedAccount: { id: accruedAccount.id, name: accruedAccount.name },
      items: loadedInventory,
      nodes: dimensionNodes,
      originalAccruals: existingTxs.filter(tx => tx.metadata?.type === CONSIGNMENT_COGS_TYPE),
    });
    if (consignmentAccruals.length > 0) {
      if (accruedCreated && context?.accounts && !context.accounts.some(a => a.id === accruedAccount.id)) {
        context.accounts.push(accruedAccount);
      }
      for (const acc of consignmentAccruals) {
        txsToPost.push(acc.tx);
      }
    }
  }
  const wasPending = Boolean(invoiceData.metadata?.cogsPending);
  if (entityMutation && entityMutation.action !== 'delete' && (cogs.pendingReason || wasPending)) {
    entityMutation.data = { ...entityMutation.data, metadata: { ...(invoiceData.metadata || {}), cogsPending: Boolean(cogs.pendingReason) } };
  }

  // 3. Transaction 2: Payment Posting (DR Cash, CR A/R)
  if (status === 'paid' || status === 'partially_paid') {
    // Only what was marked paid on the document itself; payment records and credits post their own entries
    const paidAmtCents = roundConverted(cashPostedWithDocumentCents({ ...invoiceData, status }) * rate);
    if (paidAmtCents > 0) {
      const paymentDate = invoiceData.paymentDate || invoiceData.paidAt || today;
      const paymentTx = {
        uid,
        workspaceId,
        date: paymentDate,
        description: `Payment Received for Invoice ${invoiceNum} - ${customer}`,
        totalAmountCents: paidAmtCents,
        currency: documentBookCurrency(currentWs, invoiceData.currency),
        exchangeRate: invoiceData.exchangeRate || 1,
        status: 'completed',
        type: 'actual',
        createdAt: new Date().toISOString(),
        metadata: {
          invoiceId,
          customerId: invoiceData.customerId,
          type: 'invoice-payment'
        },
        lines: TransactionTemplates.buildPaymentLines({
          documentNumber: String(invoiceNum),
          entityName: customer,
          amountCents: paidAmtCents,
          exchangeRate: invoiceData.exchangeRate || 1,
          cashAccount,
          offsetAccount: arAccount,
          isReceipt: true,
          lineAccounts: docLines // DIM-1: the payment carries the invoice lines' labels
        })
      };
      txsToPost.push(inBaseCurrency(paymentTx, workspaceId, context, invoiceData.metadata?.rateUsed as never));
    }
  }

  // Atomic post via Server API
  await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
  return { cogsPendingReason: cogs.pendingReason };
}
