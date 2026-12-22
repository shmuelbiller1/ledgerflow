import { isIncomeAccount, resolveAccountRole } from '../../lib/accountUtils';
import { RETAINAGE_RECEIVABLE_KEYS, isRetainageReceivableAccount } from '../../lib/retainageAccount';
import { BookCurrencyMissingError, bookCurrencyFrom } from '../../lib/bookCurrency';
import { roundCents } from '../../lib/cents';
import { Invoice } from '../../types';
import { calculateDocumentTax, cashPostedWithDocumentCents, depositAppliedCents } from '../../lib/documentMath';
import { TransactionTemplates } from '../../kernel/templates/TransactionTemplates';
import { INVOICE_COGS_TYPE, planInvoiceCogs } from '../invoiceCogs';
import {
  CONSIGNMENT_COGS_TYPE,
  ensureConsignmentAccruedAccount,
  planInvoiceConsignmentAccruals,
} from '../../lib/consignmentStock';
import { goodsLeaveWith } from '../../lib/deliveries';
import { getAccounts, getDimensionNodes, getTransactions, getWorkspaces, loadInventory, inBaseCurrency, verifyLockDate, findAccount, resolveAccount, lineAccounts, postTxsServerApi, postingToday, documentMinorRate, taxLineStamp, liveDocumentPostings, reversalEntries } from './postingCore';
import type { EntityMutation, LedgerPostContext } from './postingCore';
import { isOpeningBalanceEquity } from '../../lib/openingBalances';

function documentBookCurrency(workspace: { currency?: string } | undefined, documentCurrency?: string): string {
  const code = bookCurrencyFrom({ currency: documentCurrency || workspace?.currency });
  if (!code) throw new BookCurrencyMissingError();
  return code;
}

export async function postInvoiceLedger(
  invoiceId: string, 
  invoiceData: Partial<Invoice>, 
  workspaceId: string, 
  uid: string, 
  entityMutation?: EntityMutation, 
  context?: LedgerPostContext
): Promise<{ cogsPendingReason?: string }> {
  if (!workspaceId || !invoiceId) return {};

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

  const arAccount = resolveAccount(
    accounts,
    mappings,
    ['ar', 'accounts receivable', 'receivables', 'receivable'],
    a => a.type === 'asset' && (a.category === 'Receivables' || a.name.toLowerCase().includes('receivable') || a.code === '1100'),
    'Accounts Receivable (A/R)'
  );

  const revenueAccount = resolveAccount(
    accounts,
    mappings,
    ['revenue', 'sales', 'income'],
    a => isIncomeAccount(a) || a.category === 'Revenue' || a.category === 'Sales',
    'Sales Revenue'
  );

  const cashAccount = resolveAccount(
    accounts,
    mappings,
    ['cash', 'bank', 'checking'],
    a => resolveAccountRole(a) === 'cash',
    'Cash & Cash Equivalents'
  );

  const today = postingToday(context);
  const existingTxs = liveDocumentPostings(
    getTransactions(context),
    t => t.metadata?.invoiceId === invoiceId,
    { excludeTypes: new Set(['invoice-bad-debt-writeoff', 'invoice-bad-debt-recovery']) },
  );
  const txsToPost = reversalEntries(existingTxs, {
    uid, workspaceId, today, context,
    describe: () => `Reversal of prior invoice posting (Invoice ${invoiceData.number || invoiceId})`,
    metadata: () => ({ invoiceId, type: 'invoice-reversal' })
  });

  const status = invoiceData.status || 'pending';
  if (status === 'draft' || status === 'rejected' || status === 'void' || status === 'cancelled') {
    if (txsToPost.length > 0 || entityMutation) {
      await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
    }
    return {};
  }

  const rawAmount = invoiceData.amountCents || 0;
  const rate = documentMinorRate(invoiceData, workspaceId, context);
  const amount = roundCents(rawAmount * rate);
  if (amount <= 0) { if (entityMutation) { await postTxsServerApi([], workspaceId, entityMutation, context); } return {}; }

  const invoiceNum = invoiceData.number || invoiceId;
  const customer = invoiceData.customerName || 'Customer';

  const taxAmount = roundCents(calculateDocumentTax(invoiceData) * rate);
  const discountAmount = roundCents((invoiceData.discountCents || 0) * rate);
  const retainageAmount = roundCents((invoiceData.retainageCents || 0) * rate);

  const taxAccount = taxAmount > 0 ? resolveAccount(
    accounts,
    mappings,
    ['tax payable', 'sales tax', 'tax liability', 'tax'],
    a => a.type === 'liability' && (a.name.toLowerCase().includes('tax') || a.category === 'Taxes'),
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

  const depositAmount = roundCents(depositAppliedCents(invoiceData) * rate);
  if (depositAmount > 0) {
    const depositAccount = resolveAccount(
      accounts,
      mappings,
      ['customer deposits', 'deposits', 'customer advances'],
      a => resolveAccountRole(a) === 'liability' && /deposit|advance|unearned|retainer/i.test(a.name || ''),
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
      lines: [
        { accountId: depositAccount.id, accountName: depositAccount.name, amountCents: depositAmount, description, exchangeRate: rate },
        { accountId: arAccount.id, accountName: arAccount.name, amountCents: -depositAmount, description, exchangeRate: rate },
      ],
    }, workspaceId, context, invoiceData.metadata?.rateUsed as never));
  }

  const fromOrder = Boolean(invoiceData.metadata?.convertedFromEstimateId);
  const shipsGoods = goodsLeaveWith(currentWs) === 'invoice' || !fromOrder || existingTxs.some(t => t.metadata?.type === INVOICE_COGS_TYPE || t.metadata?.type === CONSIGNMENT_COGS_TYPE);
  const originalStandards = new Map<string, { itemId: string; cohorts: Array<{ standardCostCents: number; quantity: number }> }>();
  for (const tx of existingTxs) {
    const meta = tx.metadata as { type?: string; cogsForLineId?: string; inventoryItemId?: string; standardCostCents?: number; quantity?: number; standardQty?: number; standards?: Array<{ standardCostCents?: number; quantity?: number }> } | undefined;
    if (meta?.type === INVOICE_COGS_TYPE && typeof meta.cogsForLineId === 'string' && typeof meta.inventoryItemId === 'string') {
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
    dimensionNodes,
    postAtStandard: Boolean(currentWs?.standardCosting?.enabled),
    originalStandards,
  });
  txsToPost.push(...cogs.entries);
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

  if (status === 'paid' || status === 'partially_paid') {
    const paidAmtCents = roundCents(cashPostedWithDocumentCents({ ...invoiceData, status }) * rate);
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
          lineAccounts: docLines
        })
      };
      txsToPost.push(inBaseCurrency(paymentTx, workspaceId, context, invoiceData.metadata?.rateUsed as never));
    }
  }

  await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
  return { cogsPendingReason: cogs.pendingReason };
}
