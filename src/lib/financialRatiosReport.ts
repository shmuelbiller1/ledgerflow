import type {ChartAccount,Transaction} from '../types';
import {computeBalanceSheet,computeProfitAndLoss} from '../server/reports/computeReports';
import {TruthEngine} from '../modules/integrity/TruthEngine';
import {resolveAccountRole} from './accountUtils';
import {validCustomReportPeriod,type CustomReportPeriod} from './reportCustomPeriod';
import {addDaysYMD} from './fiscalCalendar';
import {daysOverdue} from './aging';
import { reportWords } from '../locales/areas/report-words';
export interface RatioGroups {currentAssetIds:string[];currentLiabilityIds:string[]}
export function defaultRatioGroups(accounts:ChartAccount[]):RatioGroups {
 return {currentAssetIds:accounts.filter(account=>account.type==='asset'&&['Cash','Receivables','Inventory'].includes(account.category||'')).map(account=>account.id),currentLiabilityIds:accounts.filter(account=>account.type==='liability'&&['Payables','Tax'].includes(account.category||'')).map(account=>account.id)};
}
export function financialRatiosReport(accounts:ChartAccount[],transactions:Transaction[],period:CustomReportPeriod,chosen:RatioGroups|undefined,homeCurrency:string|undefined){
 const groups=chosen??defaultRatioGroups(accounts);
 if(!validCustomReportPeriod(period))throw new Error(reportWords.t('everydayReports.chooseValidReportPeriod'));
 const closing=computeBalanceSheet(accounts,transactions,period.endDate,undefined,homeCurrency),opening=computeBalanceSheet(accounts,transactions,addDaysYMD(period.startDate,-1),undefined,homeCurrency);
 const pl=computeProfitAndLoss(accounts,transactions,period.startDate,period.endDate,homeCurrency);
 const sum=(values:Record<string,number>,ids:string[])=>[...new Set(ids)].reduce((total,id)=>total+(values[id]??0),0);
 const assetIds=groups.currentAssetIds.filter(id=>accounts.some(account=>account.id===id&&account.type==='asset'));
 const liabilityIds=groups.currentLiabilityIds.filter(id=>accounts.some(account=>account.id===id&&account.type==='liability'));
 const currentAssets=sum(closing.assets,assetIds),currentLiabilities=sum(closing.liabilities,liabilityIds);
 const inventory=sum(closing.assets,assetIds.filter(id=>resolveAccountRole(accounts.find(account=>account.id===id))==='inventory'));
 const arIds=accounts.filter(account=>resolveAccountRole(account)==='ar').map(account=>account.id),apIds=accounts.filter(account=>resolveAccountRole(account)==='ap').map(account=>account.id);
 const averageAr=(sum(opening.assets,arIds)+sum(closing.assets,arIds))/2,averageAp=(sum(opening.liabilities,apIds)+sum(closing.liabilities,apIds))/2;
 const days=daysOverdue({dueDate:period.startDate},period.endDate)+1,equity=closing.totalEquity+closing.netIncome;
 return [
  {id:'current',name:reportWords.t('financialRatiosReport.currentRatio'),formula:reportWords.t('financialRatiosReport.selectedCurrentAssetsSelectedCurrent'),value:currentLiabilities===0?null:TruthEngine.calculateCurrentRatio(currentAssets,currentLiabilities),unit:reportWords.t('financialRatiosReport.times')},
  {id:'quick',name:reportWords.t('financialRatiosReport.quickRatio'),formula:reportWords.t('financialRatiosReport.selectedCurrentAssetsIncludedInventory'),value:currentLiabilities===0?null:TruthEngine.calculateQuickRatio(currentAssets,inventory,currentLiabilities),unit:reportWords.t('financialRatiosReport.times')},
  {id:'debt-equity',name:reportWords.t('financialRatiosReport.debtEquity'),formula:reportWords.t('financialRatiosReport.totalLiabilitiesEquityAccountsCumulative'),value:equity===0?null:TruthEngine.calculateDebtToEquityRatio(closing.totalLiabilities,equity),unit:reportWords.t('financialRatiosReport.times')},
  {id:'gross',name:reportWords.t('financialRatiosReport.grossMargin'),formula:'(Revenue − COGS) ÷ revenue × 100',value:pl.income.total===0?null:TruthEngine.calculateGrossProfitMargin(pl.income.total,pl.cogs.total),unit:'%'},
  {id:'net',name:reportWords.t('financialRatiosReport.netMargin'),formula:'(Revenue − COGS − expenses) ÷ revenue × 100',value:pl.income.total===0?null:TruthEngine.calculateGrossProfitMargin(pl.income.total,pl.cogs.total+pl.expense.total),unit:'%'},
  {id:'dso',name:reportWords.t('financialRatiosReport.daysSalesOutstandingRevenueProxy'),formula:reportWords.t('financialRatiosReport.averageOpeningClosingReceivablesPeriod', { days }),value:pl.income.total===0?null:TruthEngine.calculateDSO(averageAr,pl.income.total,days),unit:reportWords.t('financialRatiosReport.days')},
  // The existing DSO primitive implements balance / turnover * days; AP/COGS uses the same arithmetic.
  {id:'dpo',name:reportWords.t('financialRatiosReport.daysPayablesOutstandingCogsProxy'),formula:reportWords.t('financialRatiosReport.averageOpeningClosingPayablesPeriod', { days }),value:pl.cogs.total===0?null:TruthEngine.calculateDSO(averageAp,pl.cogs.total,days),unit:reportWords.t('financialRatiosReport.days')},
 ];
}
