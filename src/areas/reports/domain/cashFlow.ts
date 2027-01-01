import type { ChartAccount } from '../../../types';

/** Where the other side of a cash entry belongs: equity and long-term debt are financing, fixed
 * assets and investments investing, everything else (income, costs, receivables, payables,
 * inventory, tax, short-term balances) operating. */
export type CashFlowSectionKey = 'operating' | 'investing' | 'financing';
export type CashFlowLineCategory =
  | 'fixed-asset-purchases' | 'fixed-asset-sales' | 'other-investing'
  | 'owner-contributions' | 'owner-drawings' | 'loan-received' | 'loan-repayments' | 'dividends'
  | 'operating';
export interface CashFlowLine {
  transactionId: string;
  date: string;
  description: string;
  amount: number;
  section: CashFlowSectionKey;
  category: CashFlowLineCategory;
  labelKey: string;
  accountName?: string;
  /** the cash line could not be placed from its counterpart, so it is shown under operating and marked */
  unplaced?: boolean;
  unplacedReason?: 'no-counterpart' | 'unknown-account' | 'residual';
}
export interface CashFlowCategoryLine {
  key: CashFlowLineCategory;
  labelKey: string;
  amount: number;
  lines: CashFlowLine[];
}
export interface CashFlowSectionResult {
  total: number;
  inflow: number;
  outflow: number;
  items: { name: string; amount: number }[];
  lines: CashFlowLine[];
  categories: CashFlowCategoryLine[];
}
export const CATEGORY_LABEL: Record<CashFlowLineCategory, string> = {
  'fixed-asset-purchases': 'cashFlowView.lineFixedAssetPurchases',
  'fixed-asset-sales': 'cashFlowView.lineFixedAssetSales',
  'other-investing': 'cashFlowView.lineOtherInvesting',
  'owner-contributions': 'cashFlowView.lineOwnerContributions',
  'owner-drawings': 'cashFlowView.lineOwnerDrawings',
  'loan-received': 'cashFlowView.lineLoanReceived',
  'loan-repayments': 'cashFlowView.lineLoanRepayments',
  'dividends': 'cashFlowView.lineDividends',
  'operating': 'cashFlowView.operatingActivities',
};
export const accountText = (acc: ChartAccount) => `${acc.category || ''} ${acc.subtype || ''} ${acc.name || ''}`.toLowerCase();
export const accountLabel = (acc: ChartAccount) => `${acc.code ? `${acc.code} ` : ''}${acc.name || accountText(acc)}`;
