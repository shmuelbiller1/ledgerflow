import type { ChartAccount, Transaction, Invoice } from '../types';
import { computeGeneralLedger } from '../server/reports/computeReports';
import { invoicePaymentPoints } from './chartExploration';
import { validCustomReportPeriod, type CustomReportPeriod } from './reportCustomPeriod';
import { reportWords } from '../locales/areas/report-words';
export function accountBalancesAsOf(accounts: ChartAccount[], transactions: Transaction[], asOfDate: string, homeCurrency: string | undefined) {
  if (!validCustomReportPeriod({startDate:asOfDate,endDate:asOfDate})) throw new Error(reportWords.t('everydayReports.chooseValidAsDate'));
  return computeGeneralLedger(accounts,transactions,'1900-01-01',asOfDate,undefined,undefined,homeCurrency).accounts.map(row=>({id:row.accountId,code:row.accountCode,name:row.accountName,type:row.type,cents:row.endingBalanceCents}));
}
export function paymentPeriodByInvoiceDate(invoices: Invoice[], period: CustomReportPeriod, baseCurrency: string) {
  if (!validCustomReportPeriod(period)) throw new Error(reportWords.t('everydayReports.chooseValidReportPeriod'));
  return invoicePaymentPoints(invoices.filter(invoice=>(invoice.date||'')>=period.startDate&&(invoice.date||'').slice(0,10)<=period.endDate), baseCurrency);
}

export { executeRegisteredReport } from '../server/reports/reportCoverage';
