import { Suspense, useState } from 'react';
import { screenLazy as lazy } from '../../lib/screenLazy';
import {createPortal} from 'react-dom';
import {useDialog} from '../../hooks/useDialog';
import {useAuthStore} from '../../stores/useAuthStore';
import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';
const Records=lazy(()=>import('../reporting/VendorTaxRecordsView'));
export default function VendorTaxRecordsButton(){const uid=useAuthStore(state=>state.user?.uid),workspace=useAuthStore(state=>state.currentWorkspaceId);return <ScopedButton key={JSON.stringify([uid,workspace])}/>;}
function ScopedButton(){
  const t = useArea(purchases);
  const [open,setOpen]=useState(false),close=()=>setOpen(false);const {dialogProps,titleId}=useDialog(close,open);
  return <><button type="button" onClick={()=>setOpen(true)} className="btn-tonal mt-3">{t('vendorTaxRecordsButton.taxRecords')}</button>{open&&createPortal(<div {...dialogProps} className="fixed inset-0 z-[700] bg-black/40 p-2 sm:p-4 flex items-center justify-center"><div role="region" aria-labelledby={titleId} tabIndex={0} className="w-full max-w-6xl max-h-[94dvh] overflow-y-auto bg-[var(--surface)] text-[var(--text)] border rounded-lg"><div className="p-3 flex items-center justify-between gap-2"><h2 id={titleId}>{t('vendorTaxRecordsButton.vendorTaxReview')}</h2><button type="button" onClick={close} aria-label={t('vendorTaxRecordsButton.closeVendorTaxReview')} className="btn-quiet">{t('billModal.close')}</button></div><Suspense fallback={<p role="status">{t('vendorTaxRecordsButton.loadingVendorTaxReview')}</p>}><Records/></Suspense></div></div>,document.body)}</>;
}
