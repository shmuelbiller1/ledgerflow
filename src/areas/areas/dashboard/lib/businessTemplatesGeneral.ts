import type { BusinessTemplate } from './businessTemplates';
import { templateFromRows as mkTpl } from './businessTemplateRows';

/** The chart for a business no ready-made list describes: everyday accounts, no trade in their names. */
export const GENERAL_BUSINESS_TEMPLATES: Record<string, BusinessTemplate> = {
  general: mkTpl('general', 'Any business', 'Everyday accounts that suit most businesses.', `1010|Main Bank Account|asset|Cash
1200|Accounts Receivable|asset|Receivables
1500|Equipment|asset|Fixed Assets
2000|Accounts Payable|liability|Payables
2100|Sales Tax Payable|liability|Tax
4000|Sales|income|Sales
4900|Other Income|income|Other Income
5000|Direct Costs|expense|COGS
6000|Wages & Salaries|expense|Labor
6100|Rent & Utilities|expense|Overhead
6200|Office & Software|expense|Operations
6300|Travel & Vehicles|expense|Operations
6400|Marketing|expense|Marketing
6500|Insurance|expense|Overhead
6600|Professional Fees|expense|Operations
6700|Bank Charges|expense|Fees`, 'Income and costs', `n1|source|Sales|100|100|Sales|sum|#10b981|0
n2|transform|Direct Costs|300|100|COGS|sum|#f59e0b|0
n3|sink|Gross Profit|500|100||sum|#6366f1|0`, `l1|n1|n3|1
l2|n2|n3|-1`),
};
