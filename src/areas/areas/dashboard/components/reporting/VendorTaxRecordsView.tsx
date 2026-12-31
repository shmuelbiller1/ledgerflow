import { certificateFieldText } from './certificateFieldText';
import { RowTable } from '../ui/RowTable';
import {useEffect,useMemo,useRef,useState} from 'react';
import {useAuthStore} from '../../stores/useAuthStore';
import {useLedgerStore} from '../../stores/useLedgerStore';
import {useLedgerCollections} from '../../hooks/useLedgerCollections';
import {collection,getDocs,query,where} from '../../lib/db/firestore';
import {db} from '../../firebase';
import { getLocalDateISO, formatDate } from '../../lib/utils';
import {vendorTaxRecords} from '../../areas/tax/domain/vendorTaxRecords';
import {downloadCsv} from '../../lib/csvExport';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import {RelatedRecordEditButton} from '../common/RelatedRecordEditButton';
import type {Vendor} from '../../types';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
interface Snapshot {vendors:Vendor[];cache:Vendor[];assessed:string;retrieved:string}

export default function VendorTaxRecordsView(){const uid=useAuthStore(state=>state.user?.uid),workspace=useAuthStore(state=>state.currentWorkspaceId);return <ScopedVendors key={JSON.stringify([uid,workspace])}/>;}
function ScopedVendors(){
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const uid=useAuthStore(state=>state.user?.uid),workspaceId=useAuthStore(state=>state.currentWorkspaceId),guest=useAuthStore(state=>state.isGuest);
  const vendors=useLedgerStore(state=>state.vendors),{loading}=useLedgerCollections('vendors');
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const mounted=useRef(true),pending=useRef(false);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const current=()=>mounted.current&&useAuthStore.getState().user?.uid===uid&&useAuthStore.getState().currentWorkspaceId===workspaceId;
  const confirmed=snapshot&&snapshot.cache===vendors?snapshot:null,today=snapshot?.assessed||getLocalDateISO();
  const rows=useMemo(()=>vendorTaxRecords(snapshot?.vendors||vendors,workspaceId||'',today),[snapshot,vendors,workspaceId,today]);
  async function refresh(){
    if(!uid||!workspaceId||guest||pending.current||!current())return;
    const cacheAtStart=useLedgerStore.getState().vendors;
    pending.current=true;setBusy(true);setError('');
    try{const docs=await getDocs(query(collection(db,'vendors'),where('workspaceId','==',workspaceId)));if(current())setSnapshot({vendors:docs.docs.map(doc=>({...doc.data(),id:doc.id} as Vendor)),cache:cacheAtStart,assessed:getLocalDateISO(),retrieved:new Date().toISOString()});}
    catch{if(current())setError(t('vendorTaxRecordsView.couldNotReadCompleteVendor'));}
    finally{pending.current=false;if(current())setBusy(false);}
  }
  function exportCsv(){if(!confirmed||busy||error||!current())return;downloadCsv('Vendor_tax_records_masked.csv',['Vendor','Recorded country','Masked Tax/VAT ID','ID status','Recorded withholding expiry','Certificate status','Follow-up','Assessment day','Retrieved at','Capability'],rows.map(row=>[row.vendor,row.country,row.maskedId,row.identityStatus,row.expires,row.certificateState,row.reminders.join('; '),today,confirmed.retrieved,taxCapabilityCsvValue('vendor-tax-records')]));}
  if(!uid&&!guest)return <p>{reportText('r.sign-in-to-review-vendor-tax-records', 'Sign in to review vendor tax records.')}</p>;
  if(!workspaceId)return <p>{reportText('r.select-a-workspace-to-review-vendor-tax-records', 'Select a workspace to review vendor tax records.')}</p>;
  return <section aria-label={reportText('r.vendor-tax-records', 'Vendor tax records')} className="p-4 space-y-4 min-w-0"><h2>{reportText('r.vendor-tax-records', 'Vendor tax records')}</h2><p>{reportText('r.recorded-tax-vat-identifiers-and-withholding-cer', 'Recorded tax/VAT identifiers and withholding-certificate expiries, assessed on')} {formatDate(today)}{reportText('r.follow-up-rows-appear-first-ids-are-masked-on-sc', '. Follow-up rows appear first. IDs are masked on screen and in CSV.')}</p>
    <p>{reportText('r.a-recorded-id-is-not-a-verified-ein-ssn-or-regis', 'A recorded ID is not a verified EIN, SSN or registration. The saved records do not prove that a signed W-9 was received. Withholding fields may describe Israel or another jurisdiction; this review does not choose rates or change payments.')}</p>
    {!snapshot&&<p role="status">{reportText('r.loaded-vendors-are-a-preview-refresh-the-complet', 'Loaded vendors are a preview. Refresh the complete vendor list before exporting.')}</p>}{loading&&!snapshot&&<p role="status">{reportText('r.loading-vendor-preview', 'Loading vendor preview…')}</p>}{(!uid||guest)&&<p>{reportText('r.sign-in-to-refresh-and-export-the-complete-works', 'Sign in to refresh and export the complete workspace list.')}</p>}
    {snapshot&&<p>{reportText('r.complete-vendor-read-retrieved', 'Complete vendor read retrieved')} {snapshot.retrieved}{reportText('r.expiry-assessed-on', '; expiry assessed on')} {snapshot.assessed} {reportText('r.using-the-current-date-settings', 'using the current date settings.')}</p>}{snapshot&&!confirmed&&<p role="status">{reportText('r.vendor-details-changed-since-the-last-complete-r', 'Vendor details changed since the last complete read. The table retains that dated read; refresh before exporting.')}</p>}{error&&<p role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2"><button type="button" disabled={busy||!uid||guest} aria-busy={busy || undefined} onClick={()=>void refresh()} className="min-h-11 border rounded px-3">{busy?reportText('r.refreshing', 'Refreshing…'):reportText('r.refresh-complete-vendors', 'Refresh complete vendors')}</button><button type="button" disabled={!confirmed||busy||Boolean(error)} aria-busy={busy || undefined} onClick={exportCsv} className="min-h-11 border rounded px-3">{busy?reportText('r.loading', 'Loading…'):reportText('r.export-masked-csv', 'Export masked CSV')}</button></div>
    <div role="region" aria-label={reportText('r.scrollable-vendor-tax-table', 'Scrollable vendor tax table')} tabIndex={0} className="overflow-x-auto">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}<RowTable
      caption={<>{reportText('r.current-vendor-tax-declarations-recorded-expiry', 'Current vendor tax declarations — recorded expiry assessed on')} {formatDate(today)}</>}
      captionClassName="py-2 text-start font-semibold"
      tableClassName="report-schedule comparison-report-table w-full min-w-[760px] text-sm"
      rowClassName={row => row.certificateState==='Expired'?'bg-[var(--neg)]/10':''}
      bodyClassName=""
      rows={rows} rowKey={row => row.id}
      columns={[
        { header: reportText('r.vendor', 'Vendor'), cell: row => <bdi>{row.vendor}</bdi> },
        { header: reportText('r.recorded-country', 'Recorded country'), cell: row => certificateFieldText(reportText,row.country) },
        { header: reportText('r.masked-tax-vat-id', 'Masked Tax/VAT ID'), cell: row => <bdi>{row.maskedId||reportText('r.not-recorded', 'Not recorded')}</bdi> },
        { header: reportText('r.id-status', 'ID status'), cell: row => certificateFieldText(reportText,row.identityStatus) },
        { header: reportText('r.recorded-withholding-expiry', 'Recorded withholding expiry'), cell: row => row.expires||reportText('r.not-recorded', 'Not recorded') },
        { header: reportText('r.certificate-status', 'Certificate status'), cell: row => certificateFieldText(reportText,row.certificateState) },
        { header: reportText('r.follow-up', 'Follow-up'), cell: row => row.reminders.map(note=>certificateFieldText(reportText,note)).join(' ')||reportText('r.no-follow-up-flagged-in-these-recorded-fields', 'No follow-up flagged in these recorded fields.') },
        { header: reportText('r.details', 'Details'), cell: row => <RelatedRecordEditButton target={{kind:'vendors',id:row.id}}/> },
      ]} /></div>
    {!loading&&rows.length===0&&<p>{confirmed?reportText('r.no-vendors-are-recorded-add-a-vendor-then-record', 'No vendors are recorded. Add a vendor, then record its tax/VAT identifier and any withholding certificate in the vendor editor.'):reportText('r.no-vendors-appear-in-the-loaded-view-refresh-the', 'No vendors appear in the loaded view. Refresh the complete vendor list before concluding that none are recorded.')}</p>}
  </section>;
}
