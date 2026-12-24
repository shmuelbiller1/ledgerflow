import { Transaction, ChartAccount } from '../types';
import { resolveAccountRole } from './accountUtils';
import type { CustomReportPeriod } from './reportCustomPeriod';
import { lineAmount } from './txFilters';
import { currencyDigits, minorToMajor } from './currencyMinorUnits';
import { appHelpWords } from '../locales/areas/app-help';

/**
 * Open Financial Exchange (OFX) Export Utility
 * Makes LedgerFlow data compatible with Quicken, QuickBooks, and standard bank imports.
 */
export function generateOFX(transactions: Transaction[], account: ChartAccount, period?: CustomReportPeriod): string {
  const escape = (value: string) => Array.from(value, char => char.charCodeAt(0) < 32 ? ' ' : char).join('').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const role = resolveAccountRole(account);

  // PR-052 / money rule: never assume a currency. The caller passes the account's (book) currency.
  const curDef = String(account.currency || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(curDef)) throw new Error(appHelpWords.t('ofxExporter.ofxExportNeedsAccountCurrency'));
  const bankId = account.bankId || '999999999';
  const acctId = account.code || account.id;

  let defaultAcctType = 'CHECKING';
  if (role === 'liability' || role === 'ap' || account.type === 'liability') {
    defaultAcctType = 'CREDITLINE';
  } else if (account.subtype?.toLowerCase().includes('saving')) {
    defaultAcctType = 'SAVINGS';
  } else if (account.subtype?.toLowerCase().includes('money')) {
    defaultAcctType = 'MONEYMRKT';
  }
  const acctType = (account.accountType || defaultAcctType).toUpperCase();
  
  const header = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:UTF-8
CHARSET:UTF-8
COMPRESSION:NONE
OLDFILEUID:NONE
NEWFILEUID:NONE

<OFX>
<SIGNONMSGSRSV1>
<SONRS>
<STATUS>
<CODE>0
<SEVERITY>INFO
</STATUS>
<DTSERVER>${timestamp}
<LANGUAGE>ENG
</SONRS>
</SIGNONMSGSRSV1>
<BANKMSGSRSV1>
<STMTTRNRS>
<TRNUID>${timestamp}
<STATUS>
<CODE>0
<SEVERITY>INFO
</STATUS>
<STMTRS>
<CURDEF>${escape(curDef)}
<BANKACCTFROM>
<BANKID>${escape(bankId)}
<ACCTID>${escape(acctId)}
<ACCTTYPE>${escape(acctType)}
</BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>${period ? period.startDate.replace(/-/g, '') + '000000' : timestamp}
<DTEND>${period ? period.endDate.replace(/-/g, '') + '235959' : timestamp}
`;

  // PR-052: the account's currency decides the minor units. A JPY account's ¥10,000 is 10000, not
  // 100.00; a KWD account's amounts keep three decimals. bankExportLines only allows a base-currency
  // account, so lineAmount's base/home amount is the account's own amount here.
  const major = (cents: number) => minorToMajor(cents, curDef).toFixed(currencyDigits(curDef));

  const body = transactions.map(tx => {
    // Find the line corresponding to this account to get the specific amount
    const accountLine = tx.lines.find(l => l.accountId === account.id);
    const amountCents = accountLine ? lineAmount(accountLine, tx, curDef) : 0;
    const amount = major(amountCents);
    
    // OFX uses bank/statement perspective:
    // Positive ledger amount (Debit) = deposit / payment towards liability = CREDIT
    // Negative ledger amount (Credit) = withdrawal / new liability charge = DEBIT
    const type = amountCents >= 0 ? 'CREDIT' : 'DEBIT'; 
    const dtPosted = (tx.date ? tx.date.replace(/-/g, '') : timestamp.slice(0, 8)) + '120000';
    
    return `
<STMTTRN>
<TRNTYPE>${type}
<DTPOSTED>${dtPosted}
<TRNAMT>${amount}
<FITID>${escape(tx.id)}
<NAME>${escape((tx.description || 'Transaction').slice(0, 32))}
<MEMO>${escape(tx.description || '')}
</STMTTRN>`;
  }).join('');

  // PR-052: BALAMT must be the balance AS OF DTASOF. The caller (WorkspaceExportDialog) computes the
  // account's full ending balance through the period end from complete history and passes it as
  // account.balanceCents — prefer that over a sum of the period-filtered statement lines, which would
  // drop the opening balance and all earlier activity. Only sum the supplied lines when no balance was
  // given (e.g. a caller that passes a period but no balanceCents).
  const asOfDate = period ? period.endDate : null;
  const ledgerSumCents = asOfDate
    ? (account.balanceCents ?? transactions.filter(tx => tx.date && tx.date <= asOfDate).reduce((sum, tx) => {
        const l = tx.lines.find(li => li.accountId === account.id);
        return sum + (l ? lineAmount(l, tx, curDef) : 0);
      }, 0))
    : (account.balanceCents ?? 0);
  const balamt = major(ledgerSumCents);
  const dtAsOf = period ? period.endDate.replace(/-/g, '') + '235959' : timestamp;

  const footer = `
</BANKTRANLIST>
<LEDGERBAL>
<BALAMT>${balamt}
<DTASOF>${dtAsOf}
</LEDGERBAL>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

  return header + body + footer;
}
