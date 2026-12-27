import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {toast} from 'sonner';
import {useDialog} from '../../../hooks/useDialog';
import {useAuthStore} from '../../../stores/useAuthStore';
import {useLedgerStore} from '../../../stores/useLedgerStore';
import {useLedgerCollections} from '../../../hooks/useLedgerCollections';
import {csvMoneyIn,downloadCsv} from '../../../lib/csvExport';
import {getLocalDateISO} from '../../../lib/utils';
import {validCustomReportPeriod} from '../../../lib/reportCustomPeriod';
import {ledgerExportTable,recordExportTable,bankExportLines,generateQIF,trialBalanceExportTable,type ExportKind,type TrialBalanceLayout} from '../../../lib/workspaceExports';
import {isCashAccount} from '../../../lib/txFilters';
import {generateOFX} from '../../../lib/ofx-exporter';
import {computeGeneralLedger} from '../../../server/reports/computeReports';
import type {ChartAccount,Customer,Vendor,Transaction} from '../../../types';
import { BRAND } from '../../../config/brand';
import { readVerifiedBackup } from '../../../hooks/useServerExport';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
interface Source {accounts:ChartAccount[];customers:Customer[];vendors:Vendor[];transactions:Transaction[]}
export default function WorkspaceExportDialog({onClose}:{onClose:()=>void}){
 const t = useArea(settingsImportWords);
 const {dialogProps,titleId}=useDialog(onClose);
 const workspace=useAuthStore(state=>state.currentWorkspaceId),uid=useAuthStore(state=>state.user?.uid),currency=useBookCurrency();
 const scope=`${uid}:${workspace}`,initialScope=useRef(scope);
 const abort=useRef<AbortController|null>(null),pending=useRef(false);
 const [kind,setKind]=useState<ExportKind>('ledger'),[format,setFormat]=useState<'csv'|'ofx'|'qif'>('csv');
 const [startDate,setStartDate]=useState(()=>getLocalDateISO().slice(0,4)+'-01-01'),[endDate,setEndDate]=useState(getLocalDateISO);
 const [accountId,setAccountId]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const accounts=useLedgerStore(state=>state.accounts);
 useLedgerCollections('accounts');
 useEffect(()=>{if(scope!==initialScope.current)onClose();},[scope,onClose]);
 useEffect(()=>()=>{abort.current?.abort();},[]);
 const scopedAccounts=accounts.filter(account=>account.workspaceId===workspace);
 const valid=validCustomReportPeriod({startDate,endDate});
 // BD-05: the trial balance is on one date (the "Through" date) in the layout the tax software reads
 const [tbLayout,setTbLayout]=useState<TrialBalanceLayout>('debit-credit');
 const asOfValid=/^\d{4}-\d{2}-\d{2}$/.test(endDate);
 const exportData=async()=>{
  if(pending.current||scope!==initialScope.current)return;
  const auth=useAuthStore.getState(),isGuest=auth.isGuest&&!auth.user;
  if(!workspace||(!isGuest&&!auth.user)){setError(t('workspaceExportDialog.selectWorkspaceBeforeExporting'));return;}
  if((kind==='ledger'||kind==='bank')&&!valid){setError(t('workspaceExportDialog.chooseValidPeriod'));return;}
  if(kind==='trial-balance'&&!asOfValid){setError(t('workspaceExportDialog.chooseDateTrialBalance'));return;}
  pending.current=true;setBusy(true);setError('');abort.current=new AbortController();
  const current=()=>!abort.current?.signal.aborted&&`${useAuthStore.getState().user?.uid}:${useAuthStore.getState().currentWorkspaceId}`===initialScope.current;
  try{
   let source:Source,exportCurrency=currency;
   if(isGuest){const state=useLedgerStore.getState();source={accounts:state.accounts,customers:state.customers,vendors:state.vendors,transactions:state.transactions};}
   else{
    if(!current())return;
    // the refusal is wrapped: the first thing this person needs to know is that no half-written file landed
    const data:unknown=await readVerifiedBackup(workspace,abort.current.signal,t('workspaceExportDialog.completeWorkspaceExportWasRefused'));
    if(!data||typeof data!=='object')throw new Error(t('workspaceExportDialog.invalidWorkspaceExportResponse'));
    const value=data as Record<string,unknown>;
    if(!['accounts','customers','vendors','transactions'].every(key=>Array.isArray(value[key])))throw new Error(t('workspaceExportDialog.exportResponseMissingRecordCollections'));
    source=value as unknown as Source;
    const metadata=value.metadata as {currency?:unknown}|undefined;
    if(typeof metadata?.currency!=='string'||!/^[A-Za-z]{3}$/.test(metadata.currency))throw new Error(t('workspaceExportDialog.exportResponseMissingWorkspaceCurrency'));
    exportCurrency=metadata.currency.toUpperCase();
   }
   if(!current())return;
   const scoped=<T extends{workspaceId?:string}>(rows:T[])=>rows.filter(row=>row.workspaceId===workspace);
   source={accounts:scoped(source.accounts),customers:scoped(source.customers),vendors:scoped(source.vendors),transactions:scoped(source.transactions)};
   const filename=`${BRAND.fileSlug}-${kind}-${endDate}`;
   if(kind==='trial-balance'){
    const table=trialBalanceExportTable(source.transactions,source.accounts,endDate,tbLayout,exportCurrency);
    downloadCsv(filename+'.csv',table.headers,table.rows);
    // a trial balance that does not balance is still downloaded, but never silently
    if(table.debitCents!==table.creditCents)setError(t('workspaceExportDialog.downloadedButDebitsCreditsDiffer', { csvMoney: csvMoneyIn(exportCurrency)(table.debitCents), csvMoney2: csvMoneyIn(exportCurrency)(table.creditCents), csvMoney3: csvMoneyIn(exportCurrency)(Math.abs(table.debitCents-table.creditCents)) }));
   }else if(kind!=='bank'){
    const table=kind==='ledger'?ledgerExportTable(source.transactions,source.accounts,{startDate,endDate},exportCurrency):recordExportTable(source[kind]);
    downloadCsv(filename+'.csv',table.headers,table.rows);
   }else{
    const account=source.accounts.find(row=>row.id===accountId);if(!account)throw new Error(t('workspaceExportDialog.chooseAccountIncludedWorkspaceExport'));
    const lines=bankExportLines(source.transactions,account,{startDate,endDate},exportCurrency);
    const balance=computeGeneralLedger([account],source.transactions,undefined,endDate,undefined,undefined,exportCurrency).accounts[0].endingBalanceCents;
    const text=format==='qif'?generateQIF(lines,exportCurrency):generateOFX(lines,{...account,currency:exportCurrency,balanceCents:balance},{startDate,endDate});
    const blob=new Blob([text],{type:'application/octet-stream'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename+'.'+format;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),0);
   }
   toast.success(isGuest?t('workspaceExportDialog.demoRecordsExported'):t('workspaceExportDialog.completeWorkspaceRecordsExported'));
  }catch(failure){if(current())setError(failure instanceof Error?failure.message:t('workspaceExportDialog.exportFailed'));}
  finally{pending.current=false;if(current())setBusy(false);}
 };
 return createPortal(<div className="fixed inset-0 z-[180] flex items-center justify-center bg-black/50 p-3"><div {...dialogProps} className="w-full max-w-xl max-h-[90dvh] overflow-y-auto bg-[var(--panel)] text-[var(--text)] border rounded-xl p-5 space-y-4"><h2 id={titleId} className="text-xl font-semibold">{t('workspaceExportDialog.exportWorkspaceData')}</h2><p>{t('workspaceExportDialog.signedExportsReadCompleteWorkspace')}</p><label className="block">{t('workspaceExportDialog.whatExport')} <select className="input-field block min-h-11 w-full border rounded bg-[var(--panel)]" value={kind} disabled={busy} onChange={event=>{const next=event.target.value as ExportKind;setKind(next);setFormat(next==='bank'?'ofx':'csv');}}><option value="ledger">{t('workspaceExportDialog.generalLedgerPostedLines')}</option><option value="accounts">{t('workspaceExportDialog.chartAccountsAllFields')}</option><option value="customers">{t('workspaceExportDialog.customersAllFields')}</option><option value="vendors">{t('workspaceExportDialog.vendorsAllFields')}</option><option value="bank">{t('workspaceExportDialog.oneBankAccountPostedLines')}</option><option value="trial-balance">{t('workspaceExportDialog.trialBalanceTaxSoftware')}</option></select></label>{(kind==='ledger'||kind==='bank')&&<div className="flex flex-wrap gap-3"><label>{t('workspaceExportDialog.from')} <input className="input-field block min-h-11 border rounded bg-[var(--panel)]" type="date" value={startDate} disabled={busy} onChange={event=>setStartDate(event.target.value)} /></label><label>{t('workspaceExportDialog.through')} <input className="input-field block min-h-11 border rounded bg-[var(--panel)]" type="date" value={endDate} disabled={busy} onChange={event=>setEndDate(event.target.value)} /></label></div>}{kind==='trial-balance'&&<><div className="flex flex-wrap gap-3"><label>{t('workspaceExportDialog.as')} <input className="input-field block min-h-11 border rounded bg-[var(--panel)]" type="date" value={endDate} disabled={busy} onChange={event=>setEndDate(event.target.value)} /></label><label>{t('workspaceExportDialog.columns')} <select className="input-field block min-h-11 border rounded bg-[var(--panel)]" value={tbLayout} disabled={busy} onChange={event=>setTbLayout(event.target.value==='balance'?'balance':'debit-credit')}><option value="debit-credit">{t('workspaceExportDialog.debitCredit')}</option><option value="balance">{t('workspaceExportDialog.oneBalanceDebitsPositive')}</option></select></label></div><p>{t('workspaceExportDialog.oneRowPerAccountBalance')}</p></>}<label className="block">{t('workspaceExportDialog.format')} <select className="input-field block min-h-11 w-full border rounded bg-[var(--panel)]" value={format} disabled={busy||kind!=='bank'} onChange={event=>setFormat(event.target.value==='qif'?'qif':'ofx')}>{kind==='bank'?<><option value="ofx">{t('workspaceExportDialog.ofx')}</option><option value="qif">{t('workspaceExportDialog.qif')}</option></>:<option value="csv">{t('workspaceExportDialog.csv')}</option>}</select></label>{kind==='bank'&&<><label className="block">{t('workspaceExportDialog.bankAccount')} <select className="input-field block min-h-11 w-full border rounded bg-[var(--panel)]" value={accountId} disabled={busy} onChange={event=>setAccountId(event.target.value)}><option value="">{t('workspaceExportDialog.chooseAccount')}</option>{scopedAccounts.filter(account=>account.type==='asset'&&isCashAccount(account)).map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select></label><p>{t('workspaceExportDialog.oneRowPerPostedAccount')}</p></>}{kind!=='ledger'&&kind!=='bank'&&kind!=='trial-balance'&&<p>{t('workspaceExportDialog.allStoredFieldsIncludedRecord')}</p>}{error&&<p role="alert">{error}</p>}<div className="flex flex-wrap gap-3"><button type="button" className="min-h-11 px-4 border rounded" disabled={busy||((kind==='ledger'||kind==='bank')&&!valid)||(kind==='trial-balance'&&!asOfValid)||(kind==='bank'&&!accountId)} aria-busy={busy || undefined} onClick={exportData}>{busy ? t('workspaceExportDialog.exporting') : t('workspaceExportDialog.downloadExport')}</button><button type="button" className="min-h-11 px-4 border rounded" onClick={onClose}>{t('workspaceExportDialog.close')}</button></div></div></div>,document.body);
}
