import { CORE_BUSINESS_TEMPLATES } from './businessTemplatesCore';
import { INDUSTRY_BUSINESS_TEMPLATES } from './businessTemplatesIndustry';
import { EXTENDED_BUSINESS_TEMPLATES } from './businessTemplatesExtended';
import { GENERAL_BUSINESS_TEMPLATES } from './businessTemplatesGeneral';
import { ChartAccount, DashboardSchema } from '../types';
import { isCustomersAccount, isSalesTaxAccount, isSuppliersAccount } from './accountUtils';
import { hasBankFees, hasOwnerDraws } from '../areas/setup/domain/chartGaps';

export interface BusinessTemplate {
  id: string;
  name: string;
  description: string;
  accounts: Partial<ChartAccount>[];
  topology: Partial<DashboardSchema>;
}

export const DEFAULT_EQUITY_ACCOUNTS: Partial<ChartAccount>[] = [
  { code: '3000', name: "Owner's Equity", type: 'equity', category: 'Equity' },
  { code: '3100', name: 'Retained Earnings', type: 'equity', category: 'Equity' },
  { code: '3200', name: 'Opening Balance Equity', type: 'equity', category: 'Equity' },
];

export const DEFAULT_ROUNDING_ACCOUNT: Partial<ChartAccount> = {
  code: '8999',
  name: 'Foreign Exchange Gain/Loss & Rounding',
  type: 'expense',
  category: 'Rounding Differences',
  subtype: 'rounding',
  role: 'fx_rounding'
};

type TemplateAccount = Partial<ChartAccount>;

/**
 * What every business needs to save an invoice, a bill or a document with tax: posting refuses a document when the
 * chart has none of these (services/ledgerPost). Each is added only to a list with no account that posting would use,
 * under the first of its numbers that the list leaves free.
 */
const DOCUMENT_ACCOUNTS: ReadonlyArray<{ codes: string[]; account: TemplateAccount; there: (a: TemplateAccount) => boolean }> = [
  {
    codes: ['1200', '1100', '1190', '1290'],
    account: { name: 'Accounts Receivable', type: 'asset', category: 'Receivables' },
    there: a => isCustomersAccount(a as ChartAccount),
  },
  {
    codes: ['2000', '2010', '2090'],
    account: { name: 'Accounts Payable', type: 'liability', category: 'Payables' },
    there: a => isSuppliersAccount(a as ChartAccount),
  },
  {
    codes: ['2100', '2110', '2190'],
    account: { name: 'Sales Tax Payable', type: 'liability', category: 'Tax' },
    there: a => isSalesTaxAccount(a as ChartAccount),
  },
];

function ensureTemplateAccounts(accounts: Partial<ChartAccount>[]): Partial<ChartAccount>[] {
  const existingCodes = new Set(accounts.map(a => a.code));
  
  const enriched = [...accounts];
  for (const { codes, account, there } of DOCUMENT_ACCOUNTS) {
    if (enriched.some(there)) continue;
    const code = codes.find(c => !existingCodes.has(c));
    if (!code) throw new Error(`No free number for ${account.name}`);
    enriched.push({ code, ...account });
    existingCodes.add(code);
  }
  if (!existingCodes.has('3000')) {
    enriched.push({ code: '3000', name: "Owner's Equity", type: 'equity', category: 'Equity' });
  }
  if (!existingCodes.has('3100')) {
    enriched.push({ code: '3100', name: 'Retained Earnings', type: 'equity', category: 'Equity' });
  }
  if (!existingCodes.has('3200')) {
    enriched.push({ code: '3200', name: 'Opening Balance Equity', type: 'equity', category: 'Equity' });
    existingCodes.add('3200');
  }
  // Step 4: common accounts every business needs; added once, under a free number, when the list lacks them
  if (!enriched.some(hasBankFees)) {
    const code = ['6800', '6900', '6950', '6700'].find(c => !existingCodes.has(c));
    if (code) {
      enriched.push({ code, name: 'Bank Fees', type: 'expense', category: 'Fees' });
      existingCodes.add(code);
    }
  }
  if (!enriched.some(hasOwnerDraws)) {
    const code = ['3300', '3400', '3500', '3900'].find(c => !existingCodes.has(c));
    if (code) {
      enriched.push({ code, name: 'Owner Contributions/Draws', type: 'equity', category: 'Equity' });
      existingCodes.add(code);
    }
  }
  if (!existingCodes.has('8999') && !enriched.some(a => a.role === 'fx_rounding' || a.subtype === 'rounding')) {
    enriched.push(DEFAULT_ROUNDING_ACCOUNT);
  }
  return enriched;
}

const RAW_BUSINESS_TEMPLATES: Record<string, BusinessTemplate> = {
  ...CORE_BUSINESS_TEMPLATES,
  ...INDUSTRY_BUSINESS_TEMPLATES,
  ...EXTENDED_BUSINESS_TEMPLATES,
  ...GENERAL_BUSINESS_TEMPLATES,
};

export const BUSINESS_TEMPLATES: Record<string, BusinessTemplate> = Object.fromEntries(
  Object.entries(RAW_BUSINESS_TEMPLATES).map(([key, template]) => [
    key,
    {
      ...template,
      accounts: ensureTemplateAccounts(template.accounts)
    }
  ])
);
