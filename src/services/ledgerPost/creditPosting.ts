import { roundConverted } from '../../lib/currencyMinorUnits';
import { billedAccounts, isVendorCreditAccount } from '../../lib/creditEdits';
import { postedControl } from '../../lib/postedControl';
import { roundCents } from '../../lib/cents';
import { calculateDocumentTax } from '../../lib/documentMath';
import { planReturnEntries, returnableLines, returnProblem } from '../../lib/salesReturns';
import { isCustomersAccount, isIncomeAccount, isPurchaseTaxAccount, isSalesTaxAccount, isSuppliersAccount, resolveAccountRole, tradeFirst, RECEIVABLE_KEYS } from '../../lib/accountUtils';
import type { ChartAccount, CreditNote, VendorCredit } from '../../types';
import { lineAmount } from '../../lib/txFilters';
import { formatMoney } from '../../lib/moneyFormat';
import { BookCurrencyMissingError, bookCurrencyFrom } from '../../lib/bookCurrency';
import { getAccounts, getTransactions, getWorkspaces, inBaseCurrency, verifyLockDate, resolveAccount, postTxsServerApi, findAccount, getInvoices, postingToday, documentMinorRate, liveDocumentPostings, reversalEntries } from './postingCore';
import { BILL_ACCRUAL_TYPE, type BillStockLine } from '../../lib/billStock';
import { creditsOfSellers } from '../../areas/tax/domain/tax/profile';
import { isBillTaxLine, purchaseTaxClaimable, TAX_ADJUSTMENT_TYPE } from '../../lib/tax/purchaseTax';
import { validStandardCost } from '../../lib/standardCostSettings';
import { accountOf, creditEntryLines, lineLabels, sharesLike, sharesOver, wholeInvoice, type LabelShare } from './creditLabels';
import type { EntityMutation, LedgerPostContext, PostableTransaction } from './postingCore';
import { chosenCreditSourceLine, creditInvoiceLineId, creditLinesCountProblem } from '../../areas/accounting/domain/creditSource';

/**
 * The book's currency for a credit note or vendor credit that names none of its own: the workspace's,
 * or a refusal — a credit must never be posted as dollars because nobody set the book's currency.
 */
function creditBookCurrency(workspace: { currency?: string } | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new BookCurrencyMissingError();
  return code;
}

/**
 * Post double-entry journal entries for a Customer Credit Note.
 */
export async function postCreditNoteLedger(
  creditNoteId: string, 
  creditNoteData: Partial<CreditNote>, 
  workspaceId: string, 
  uid: string, 
  entityMutation?: EntityMutation, 
  context?: LedgerPostContext
) {
  if (!workspaceId || !creditNoteId) return;

  const cnDate = creditNoteData.date || postingToday(context);
  verifyLockDate(cnDate, context);
  const linesProblem = creditLinesCountProblem(creditNoteData as Record<string, unknown>);
  if (linesProblem) throw new Error(linesProblem);

  const accounts = getAccounts(context);
  const workspaces = getWorkspaces(context);
  const currentWs = workspaces.find(w => w.id === workspaceId);
  const mappings = currentWs?.defaultAccountMappings || {};

  // the credited invoice's own account first, so the credit and what it settles meet on one account
  const ofInvoice = liveDocumentPostings(getTransactions(context), t => Boolean(creditNoteData.invoiceId) && t.metadata?.invoiceId === creditNoteData.invoiceId);
  const arAccount = postedControl(ofInvoice, accounts) || resolveAccount(
    tradeFirst(accounts),
    mappings,
    RECEIVABLE_KEYS,
    isCustomersAccount,
    'Accounts Receivable (A/R)'
  );

  const salesReturnAccount = resolveAccount(
    accounts,
    mappings,
    ['revenue', 'sales', 'income', 'sales returns'],
    a => isIncomeAccount(a) || a.category === 'Revenue',
    'Sales Returns / Revenue'
  );

  // Reversals of prior CN postings
  const today = postingToday(context);
  const txsToPost = reversalEntries(liveDocumentPostings(getTransactions(context), t => t.metadata?.creditNoteId === creditNoteId), {
    uid, workspaceId, today, context,
    describe: () => `Reversal of prior credit note posting (CN ${creditNoteId})`,
    metadata: (prevTx) => ({
      creditNoteId,
      type: 'credit-note-reversal',
      // a returned-goods entry's reversal names its invoice too (BF-06)
      ...(prevTx.metadata?.invoiceId ? { invoiceId: prevTx.metadata.invoiceId } : {})
    })
  });

  // A draft has no financial effect: saving one posts nothing, and taking an issued credit back to draft reverses
  // its posting like a void does (audit F1, 5 Nov). Only issuing it (open) posts it.
  if (creditNoteData.status === 'void' || creditNoteData.status === 'draft') {
    // A credit already applied to invoices/bills or refunded can't be voided (that would undo money that moved)
    if (typeof creditNoteData.remainingCents === 'number' && creditNoteData.remainingCents < (creditNoteData.amountCents || 0)) {
      throw new Error(creditNoteData.status === 'void'
        ? 'This credit has been applied or refunded and can no longer be voided.'
        : 'This credit has been applied or refunded and can no longer go back to draft.');
    }
    if (txsToPost.length > 0 || entityMutation) {
      await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
    }
    return;
  }

  const rawAmount = creditNoteData.amountCents || 0;
  // BM-04: minor units of the document's currency → minor units of the books'
  const rate = documentMinorRate(creditNoteData, workspaceId, context);
  const amount = roundConverted(rawAmount * rate);
  if (amount <= 0) {
    // corrected down to nothing: what stood in the books for it is taken back, as for a void
    if (txsToPost.length > 0 || entityMutation) await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
    return;
  }
  // The credited invoice's share of tax comes off tax payable too (L-118)
  const cnTax = creditNoteData.taxVersion === 2 ? Math.min(amount, roundConverted((creditNoteData.taxAmountCents || 0) * rate)) : 0;
  const cnTaxAccount = cnTax > 0 ? resolveAccount(
    accounts,
    mappings,
    ['tax payable', 'sales tax', 'tax liability', 'tax'],
    isSalesTaxAccount,
    'Sales Tax Payable'
  ) : null;

  // the credit takes back what the invoice posted, from the accounts and labels the invoice posted it to: goods that
  // came back are their own invoice line's (at its price), the rest of the credit is shared over the invoice's lines,
  // as its tax and its payments are. A line with no income account, or a credit with no invoice, uses the default;
  // an account the workspace chose for sales returns takes them all.
  const returnsTo = findAccount(accounts, mappings, ['sales returns'], () => false);
  const net = amount - cnTax;
  const credited = getInvoices(context).find(i => i.id === creditNoteData.invoiceId);
  const invoiced = (credited?.items || []).map((l, index) => ({ id: creditInvoiceLineId(l, index), quantity: l.quantity, amountCents: l.amountCents, dimensions: l.dimensions, account: returnsTo ?? accountOf(l, accounts, isIncomeAccount) }));
  const chosenLineId = typeof creditNoteData.invoiceLineId === 'string' && creditNoteData.invoiceLineId ? creditNoteData.invoiceLineId : undefined;
  const chosenSource = chosenLineId ? chosenCreditSourceLine(credited as never, creditNoteData as Record<string, unknown>) : undefined;
  const chosen = chosenSource ? {
    id: chosenLineId,
    quantity: chosenSource.quantity,
    amountCents: chosenSource.amountCents,
    dimensions: chosenSource.dimensions,
    account: returnsTo ?? accountOf(chosenSource, accounts, isIncomeAccount),
  } : undefined;
  if (chosenLineId && !chosen) throw new Error('The chosen invoice line was not found on the credited invoice. Choose a line of that invoice or give the credit its own lines.');
  const rawLines = Array.isArray(creditNoteData.lines) ? creditNoteData.lines : [];
  const rawTax = creditNoteData.taxVersion === 2 ? Math.min(rawAmount, Math.max(0, Math.round(Number(creditNoteData.taxAmountCents) || 0))) : 0;
  const rawNet = Math.max(0, rawAmount - rawTax);
  let statedLines: Array<{ amountCents: number; dimensions?: Record<string, string>; account?: { id: string; name: string } }> = [];
  if (rawLines.length > 0) {
    const normalized = rawLines.map(line => ({ line, rawAmount: Number(line.amountCents) || 0 }));
    if (normalized.some(({ rawAmount: cents }) => cents < 0)) throw new Error('Credit line amounts cannot be negative.');
    if (!normalized.some(({ rawAmount: cents }) => cents > 0)) throw new Error('Give the credit at least one line with a positive amount.');
    const suppliedTotal = normalized.reduce((sum, { rawAmount: cents }) => sum + cents, 0);
    let rawLineNets: number[];
    if (suppliedTotal === rawNet) rawLineNets = normalized.map(({ rawAmount: cents }) => cents);
    else if (rawTax > 0 && suppliedTotal === rawAmount) rawLineNets = sharesOver(normalized.map(({ line, rawAmount: cents }) => ({ ...line, amountCents: cents })), rawNet).map(share => share.cents);
    else {
      const currency = creditNoteData.currency || creditBookCurrency(currentWs);
      throw new Error(`The credit lines add up to ${formatMoney(suppliedTotal, currency)}, but this credit is ${formatMoney(rawNet, currency)} before tax. Correct the lines or the total.`);
    }
    const converted = rawLineNets.map(cents => roundConverted(cents * rate));
    let residual = net - converted.reduce((sum, cents) => sum + cents, 0);
    for (let guard = 0; residual !== 0 && guard < converted.length + 1; guard += 1) {
      let largest = -1;
      converted.forEach((cents, index) => { if (cents > 0 && (largest < 0 || cents > converted[largest])) largest = index; });
      if (largest < 0) break;
      if (residual > 0) { converted[largest] += residual; residual = 0; }
      else { const take = Math.min(converted[largest], -residual); converted[largest] -= take; residual += take; }
    }
    if (residual !== 0) throw new Error('The credit lines could not be converted to the books currency.');
    const prepared = normalized.map(({ line }, index) => {
      const suppliedAccountId = typeof line.accountId === 'string' && line.accountId.trim() !== '';
      const account = suppliedAccountId ? accountOf(line, accounts, isIncomeAccount) : undefined;
      if (suppliedAccountId && !account) throw new Error('Choose an income account of these books for the credit line, or leave accountId out for the default sales account.');
      return { rawNet: rawLineNets[index], amountCents: converted[index], dimensions: lineLabels(line), account: account ?? returnsTo ?? salesReturnAccount };
    });
    statedLines = prepared.filter(line => line.rawNet > 0 && line.amountCents > 0).map(({ rawNet: _rawNet, ...line }) => line);
  }
  const priced = (creditNoteData.returnedGoods || []).filter(g => g.quantity > 0).map(g => {
    const line = invoiced.find(l => l.id === g.invoiceLineId);
    const units = Number(line?.quantity) || 0;
    return { amountCents: units > 0 ? roundConverted((Number(line?.amountCents) || 0) * rate * g.quantity / units) : 0, dimensions: line?.dimensions, account: line?.account };
  });
  const goodsCents = Math.min(net, priced.reduce((s, g) => s + g.amountCents, 0));
  const whole = statedLines.length || chosen ? undefined : wholeInvoice(ofInvoice.find(t => t.metadata?.type === 'invoice-accrual'), accounts, cnTaxAccount?.id, { net, tax: cnTax }, invoiced);
  const netShares: LabelShare[] = statedLines.length > 0
    ? statedLines.map(line => ({ cents: line.amountCents, ...(line.dimensions ? { dimensions: line.dimensions } : {}), ...(line.account ? { account: line.account } : {}) }))
    : chosen ? sharesOver([chosen], net)
    : whole?.net ?? [...(goodsCents > 0 ? sharesOver(priced, goodsCents) : []), ...(net > goodsCents ? sharesOver(invoiced, net - goodsCents) : [])];

  const cnTx = {
    uid,
    workspaceId,
    date: cnDate,
    description: `Credit Note ${creditNoteData.number || creditNoteId}: ${creditNoteData.customerName || 'Customer'}`,
    totalAmountCents: amount,
    currency: creditNoteData.currency || creditBookCurrency(currentWs),
    exchangeRate: creditNoteData.exchangeRate || 1,
    status: 'completed',
    type: 'actual',
    createdAt: new Date().toISOString(),
    metadata: {
      creditNoteId,
      customerId: creditNoteData.customerId,
      type: 'credit-note-issuance'
    },
    lines: creditEntryLines([
      { account: salesReturnAccount, description: 'Sales Return / Discount', shares: netShares },
      ...(cnTax > 0 && cnTaxAccount ? [{ account: cnTaxAccount, description: 'Sales tax reversed by the credit', shares: whole && !chosen ? whole.tax : netShares.length ? sharesLike(netShares, cnTax, -1) : [{ cents: cnTax }] }] : []),
    ], { account: arAccount, description: 'Accounts Receivable Credit' })
  };
  txsToPost.push(inBaseCurrency(cnTx, workspaceId, context, creditNoteData.metadata?.rateUsed as never));

  // BF-06: goods the customer sent back go back into stock, at the cost they left at
  const goods = (creditNoteData.returnedGoods || []).filter(g => g.quantity > 0);
  if (goods.length > 0) {
    const invoice = getInvoices(context).find(i => i.id === creditNoteData.invoiceId);
    if (!invoice) throw new Error('Returned goods need the credited invoice: link the credit note to it, or open Sales and try again.');
    // the credit note's own earlier returns are reversed above, so they don't count against it
    const lines = returnableLines(invoice, getTransactions(context), creditNoteId);
    const problem = returnProblem(goods, lines);
    if (problem) throw new Error(problem);
    // M-21 step 2: under standard-cost posting a sale relieved stock at the standard it had then. If the
    // item's standard has changed since (it could be, once the stock sold down to zero), bringing the
    // units back at the old sale cost and relieving them again at the new standard leaves Inventory out of
    // step. A sale that predates the standard costs the same mismatch, so the check applies to every sale
    // whose carrying value differs from the current standard — not only to sales posted at a standard.
    // The check also applies when the workspace has since turned standard-cost posting off: the return
    // would restore the units at the sale's recorded cost while a resale relieves them at the item's
    // actual cost, leaving Inventory out of step with the active basis. Refuse the incompatible return
    // before it changes stock.
    {
      const itemsById = new Map((context?.inventory || []).map(i => [i.id, i]));
      for (const g of goods) {
        const line = lines.find(l => l.invoiceLineId === g.invoiceLineId);
        if (!line) continue;
        // the check is about a basis mismatch, which only exists for sales relieved at a standard: when
        // the workspace posts at standard (whatever the sale's basis), or when this sale itself was
        // posted at a standard while the workspace has since turned the setting off. A plain actual-cost
        // sale in a moving-average workspace has no basis to mismatch — its cost is whatever the average
        // was — so the return posts at the sale cost as before.
        if (!currentWs?.standardCosting?.enabled && !line.saleStandard) continue;
        // an item the context did not load (the sample-workspace path) is not a changed basis:
        // without the item there is nothing to compare against, so the return posts as before
        const item = itemsById.get(g.itemId);
        // the basis the units would be relieved at now: the standard while the workspace posts at
        // standard, the item's actual unit cost once it no longer does
        const currentStandard = item ? validStandardCost(item.standardCostCents) : null;
        const activeBasis = currentWs?.standardCosting?.enabled ? currentStandard : (item ? validStandardCost(item.unitCostCents) : null);
        // M-21 step 2: compare what the sold units would cost at the active basis against what the sale
        // actually cost (a one-cent allowance for the sale total's own rounding). Comparing the rounded
        // per-unit cost instead would refuse valid returns of fractional quantities, where the rounding
        // alone makes the per-unit figure differ from the standard.
        if (activeBasis !== null && line.saleTotalCents !== undefined && Math.abs(Math.round(line.sold * activeBasis) - line.saleTotalCents) > 1) {
          const basis = currentWs?.standardCosting?.enabled ? 'standard cost' : 'carrying cost';
          throw new Error(`The ${basis} of ${line.description || g.itemId} changed since it was sold, so returning it at the sale's cost would leave Inventory out of step. Revalue the stock before recording this return.`);
        }
      }
    }
    const inventoryAccount = findAccount(accounts, mappings, ['inventory', 'stock', 'inventory asset'], a => resolveAccountRole(a) === 'inventory');
    const cogsAccount = findAccount(accounts, mappings, ['cogs', 'cost of goods sold', 'direct costs'], a => resolveAccountRole(a) === 'cogs');
    if (!inventoryAccount || !cogsAccount) throw new Error('Returned goods need an Inventory account and a Cost of Goods Sold account in the chart of accounts.');
    txsToPost.push(...planReturnEntries({
      creditNote: { id: creditNoteId, number: creditNoteData.number, invoiceId: creditNoteData.invoiceId, date: cnDate, returnedGoods: goods, customerId: creditNoteData.customerId },
      lines, uid, workspaceId, baseCurrency: creditBookCurrency(currentWs), inventoryAccount, cogsAccount,
    }) as PostableTransaction[]);
  }

  await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
}

/**
 * Post double-entry journal entries for a Vendor Credit.
 */
export async function postVendorCreditLedger(
  vendorCreditId: string, 
  vendorCreditData: Partial<VendorCredit>, 
  workspaceId: string, 
  uid: string, 
  entityMutation?: EntityMutation, 
  context?: LedgerPostContext
) {
  if (!workspaceId || !vendorCreditId) return;

  const vcDate = vendorCreditData.date || postingToday(context);
  verifyLockDate(vcDate, context);

  const accounts = getAccounts(context);
  const workspaces = getWorkspaces(context);
  const currentWs = workspaces.find(w => w.id === workspaceId);
  const mappings = currentWs?.defaultAccountMappings || {};

  const ofBill = liveDocumentPostings(getTransactions(context), t => Boolean(vendorCreditData.billId) && t.metadata?.billId === vendorCreditData.billId);
  const apAccount = postedControl(ofBill, accounts) || resolveAccount(
    tradeFirst(accounts),
    mappings,
    ['ap', 'accounts payable', 'payables', 'payable'],
    isSuppliersAccount,
    'Accounts Payable (A/P)'
  );

  const chosen = vendorCreditData.accountId ? accounts.find(a => a.id === vendorCreditData.accountId) : undefined;
  const expenseAccount = chosen ?? resolveAccount(
    accounts,
    mappings,
    ['expense', 'purchase rebates', 'cogs'],
    a => a.type === 'expense' || a.category === 'Expense' || a.category === 'COGS',
    'Purchase Rebates / Expense'
  );

  // Reversals of prior VC postings
  const today = postingToday(context);
  const txsToPost = reversalEntries(liveDocumentPostings(getTransactions(context), t => t.metadata?.vendorCreditId === vendorCreditId), {
    uid, workspaceId, today, context,
    describe: () => `Reversal of prior vendor credit posting (VC ${vendorCreditId})`,
    metadata: () => ({ vendorCreditId, type: 'vendor-credit-reversal' })
  });

  // A draft has no financial effect: saving one posts nothing, and taking an issued credit back to draft reverses
  // its posting like a void does (audit F1, 5 Nov). Only issuing it (open) posts it.
  if (vendorCreditData.status === 'void' || vendorCreditData.status === 'draft') {
    // A credit already applied to invoices/bills or refunded can't be voided (that would undo money that moved)
    if (typeof vendorCreditData.remainingCents === 'number' && vendorCreditData.remainingCents < (vendorCreditData.amountCents || 0)) {
      throw new Error(vendorCreditData.status === 'void'
        ? 'This credit has been applied or refunded and can no longer be voided.'
        : 'This credit has been applied or refunded and can no longer go back to draft.');
    }
    if (txsToPost.length > 0 || entityMutation) {
      await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
    }
    return;
  }

  const bill = (context?.bills || []).find(b => b.id === vendorCreditData.billId);
  const billed = billedAccounts(bill?.splits);
  if (vendorCreditData.accountId && (!chosen || !isVendorCreditAccount(chosen, billed))) throw new Error('Choose an expense or cost of goods account of these books, or an asset the credited bill bought, for the vendor credit.');

  const rawAmount = vendorCreditData.amountCents || 0;
  // BM-04: minor units of the document's currency → minor units of the books'
  const rate = documentMinorRate(vendorCreditData, workspaceId, context);
  const amount = roundConverted(rawAmount * rate);
  if (amount <= 0) {
    // corrected down to nothing: what stood in the books for it is taken back, as for a void
    if (txsToPost.length > 0 || entityMutation) await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
    return;
  }
  // The credited bill's share of input tax is no longer reclaimable (L-118). It goes back the way the bill posted it:
  // tax that was part of the bill's cost comes off the cost, not off the tax owed
  // (a bill corrected by a tax adjustment, or one that had no tax and so shows neither way, follows today's rule)
  const untaxed = Boolean(bill) && calculateDocumentTax(bill!) === 0;
  const billEntry = untaxed || ofBill.some(t => t.metadata?.type === TAX_ADJUSTMENT_TYPE) ? undefined : ofBill.find(t => t.metadata?.type === BILL_ACCRUAL_TYPE);
  const taxApart = billEntry ? (billEntry.lines || []).some(line => isBillTaxLine(line.description)) : purchaseTaxClaimable(currentWs, creditsOfSellers([vendorCreditData], context?.bills)[0]);
  const vcTax = vendorCreditData.taxVersion === 2 && taxApart ? Math.min(amount, roundConverted((vendorCreditData.taxAmountCents || 0) * rate)) : 0;
  const vcTaxAccount = vcTax > 0 ? resolveAccount(
    accounts,
    mappings,
    ['tax paid', 'input tax', 'tax asset', 'tax', 'tax expense'],
    isPurchaseTaxAccount,
    'Tax Paid'
  ) : null;

  // BF-07: stock sent back to the vendor comes off Inventory (at the bill line's cost) instead of the
  // expense, and the entry says which units leave stock (the server takes them out)
  const goods = (vendorCreditData.returnedGoods || []).filter(g => g.quantity > 0);
  const goodsBase = goods.map(g => roundConverted(g.valueCents * rate));
  const goodsTotal = goodsBase.reduce((s, c) => s + c, 0);
  if (goodsTotal > amount - vcTax) throw new Error('The goods sent back are worth more than the credit (before tax): raise the credit, or send back fewer');
  const inventoryAccount = goods.length ? findAccount(accounts, mappings, ['inventory', 'stock', 'inventory asset'], a => resolveAccountRole(a) === 'inventory') : null;
  if (goods.length && !inventoryAccount) throw new Error('Add an Inventory account (an asset) to the chart of accounts to send stock back to a vendor');
  // M-21 step 2: with standard-cost posting on, the stock came in at its standard, so what goes back comes
  // off Inventory at the standard carrying value and the difference reverses the variance the receipt booked
  const standardizing = Boolean(currentWs?.standardCosting?.enabled);
  const itemsById = new Map((context?.inventory || []).map(i => [i.id, i]));
  const carriedValues = goods.map(g => {
    if (!standardizing) return roundConverted(g.valueCents * rate);
    const standard = validStandardCost(itemsById.get(g.itemId)?.standardCostCents);
    return standard !== null ? roundCents(g.quantity * standard) : roundConverted(g.valueCents * rate);
  });
  const carriedTotal = carriedValues.reduce((s, c) => s + c, 0);
  let varianceAccount: { id: string; name: string } | null = null;
  if (standardizing && goods.length) {
    const found = accounts.find(a => a.id === currentWs?.standardCosting?.varianceAccountId);
    if (!found) throw new Error('The purchase-price variance account set in Workspace Settings is not in the chart of accounts.');
    varianceAccount = found;
  }
  const rebate = amount - vcTax - goodsTotal;
  // the credit carries the labels of the bill it credits: goods go back from their own bill line, the rest is shared
  // over the bill's lines and their expense accounts (a stock or asset line's share uses the default expense account); the units leave the location the bill brought them to
  const labelsOf = (g: { billLine?: number }) => lineLabels(bill?.splits?.[g.billLine ?? -1]);
  const received = liveDocumentPostings(getTransactions(context), t => Boolean(bill) && t.metadata?.billId === bill!.id)
    .filter(t => t.metadata?.type === BILL_ACCRUAL_TYPE).flatMap(t => (t.metadata?.stockIn as BillStockLine[] | undefined) || []);
  const placeOf = (g: { billLine?: number }) => received.find(r => r.line === g.billLine)?.locationId;
  const rebatesTo = findAccount(accounts, mappings, ['purchase rebates'], () => false);
  // SF-11: what the bill and its other credits left on an asset; a credit never takes more off it than that
  const otherCredits = new Set(context?.otherCreditsOfBill || []);
  const ofBillNow = [...ofBill, ...liveDocumentPostings(getTransactions(context), t => otherCredits.has(String(t.metadata?.vendorCreditId)))];
  const leftOn = (id: string) => ofBillNow.reduce((sum, t) => sum + (t.lines || []).filter(l => l.accountId === id).reduce((s, l) => s + lineAmount(l, t, creditBookCurrency(currentWs)), 0), 0);
  if (chosen?.type === 'asset' && rebate > leftOn(chosen.id)) {
    const books = creditBookCurrency(currentWs);
    throw new Error(`The credited bill has ${formatMoney(Math.max(0, leftOn(chosen.id)), books)} left on "${chosen.name}": lower the credit, or choose another account for it.`);
  }
  const follows = (usable: (a: ChartAccount) => boolean) => sharesOver(bill?.splits?.map(s => ({ amountCents: s.amountCents, dimensions: s.dimensions, account: chosen ?? rebatesTo ?? (s.itemId || s.landedCost ? undefined : accountOf(s, accounts, usable)) })), rebate);
  const costOnly = (a: ChartAccount) => a.type === 'expense';
  const likeTheBill = rebate !== 0 ? follows(a => costOnly(a) || (a.type === 'asset' && isVendorCreditAccount(a, billed))) : [];
  const full = new Set(chosen ? [] : [...billed].filter(id => accounts.some(a => a.id === id && a.type === 'asset')
    && likeTheBill.reduce((sum, share) => sum + (share.account?.id === id ? share.cents : 0), 0) > leftOn(id)));
  const rebateShares = full.size ? follows(a => costOnly(a) || (a.type === 'asset' && !full.has(a.id) && isVendorCreditAccount(a, billed))) : likeTheBill;
  const minus = (shares: LabelShare[]) => shares.map(s => ({ ...s, cents: -s.cents }));

  const vcTx = {
    uid,
    workspaceId,
    date: vcDate,
    description: `Vendor Credit ${vendorCreditData.number || vendorCreditId}: ${vendorCreditData.vendorName || 'Vendor'}`,
    totalAmountCents: amount,
    currency: vendorCreditData.currency || creditBookCurrency(currentWs),
    exchangeRate: vendorCreditData.exchangeRate || 1,
    status: 'completed',
    type: 'actual',
    createdAt: new Date().toISOString(),
    metadata: {
      vendorCreditId,
      vendorId: vendorCreditData.vendorId,
      type: 'vendor-credit-issuance',
      // DIM-2 phase 2: each line sent back names the bill line it came in on (and the bill, under its own key so the
      // entry is never mistaken for the bill's own)
      // M-21 step 2: stockOut carries the standard value the books relieve at, and — only when it differs —
      // the actual value the return's stock move must use to keep the moving-average basis (the receipt's actual cost)
      ...(goods.length ? { stockOut: goods.map((g, i) => ({ itemId: g.itemId, quantity: g.quantity, valueCents: carriedValues[i], ...(carriedValues[i] !== goodsBase[i] ? { actualValueCents: goodsBase[i] } : {}), ...(Number.isSafeInteger(g.billLine) ? { billLine: g.billLine } : {}), ...(placeOf(g) ? { locationId: placeOf(g) } : {}) })) } : {}),
      ...(goods.length && vendorCreditData.billId ? { returnsFromBillId: vendorCreditData.billId } : {}),
    },
    lines: creditEntryLines([
      ...(carriedTotal > 0 && inventoryAccount ? [{ account: inventoryAccount, description: 'Stock sent back to the vendor', shares: goods.map((g, i) => ({ cents: -carriedValues[i], dimensions: labelsOf(g) })) }] : []),
      // the receipt's variance (actual − standard) goes back, line by line: two that cancel out still belong to two labels
      ...(varianceAccount ? [{ account: varianceAccount, description: 'Purchase price variance reversed on stock sent back to the vendor', shares: goods.map((g, i) => ({ cents: carriedValues[i] - goodsBase[i], dimensions: labelsOf(g) })), more: { exchangeRate: rate } }] : []),
      ...(rebate !== 0 ? [{ account: expenseAccount, description: 'Purchase Rebate / Expense Discount', shares: minus(rebateShares) }] : []),
      ...(vcTax > 0 && vcTaxAccount ? [{ account: vcTaxAccount, description: 'Input tax reversed by the credit', shares: minus(sharesLike([...goods.map((g, i) => ({ cents: goodsBase[i], dimensions: labelsOf(g) })), ...rebateShares], vcTax)) }] : []),
    ], { account: apAccount, description: 'Accounts Payable Reduction', first: true })
  };
  txsToPost.push(inBaseCurrency(vcTx, workspaceId, context, vendorCreditData.metadata?.rateUsed as never));

  await postTxsServerApi(txsToPost, workspaceId, entityMutation, context);
}
