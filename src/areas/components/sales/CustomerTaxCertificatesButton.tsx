import { Suspense, useState } from 'react';
import { screenLazy as lazy } from '../../lib/screenLazy';
import { createPortal } from 'react-dom';
import { useDialog } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';
const Certificates=lazy(()=>import('../reporting/CustomerTaxCertificatesView'));

/** Keeps the customer's detail page mounted while reviewing the complete certificate list. */
export default function CustomerTaxCertificatesButton(){
  const uid=useAuthStore(state=>state.user?.uid),workspace=useAuthStore(state=>state.currentWorkspaceId);
  return <ScopedButton key={JSON.stringify([uid,workspace])}/>;
}
function ScopedButton(){
  const t = useArea(salesWords);
  const [open,setOpen]=useState(false);const close=()=>setOpen(false);
  const {dialogProps,titleId}=useDialog(close,open);
  return <><button type="button" onClick={()=>setOpen(true)} className="btn-tonal mt-3">{t('customerTaxCertificatesButton.taxCertificates')}</button>
    {open&&createPortal(<div {...dialogProps} className="fixed inset-0 z-[700] bg-black/40 p-2 sm:p-4 flex items-center justify-center"><div role="region" aria-labelledby={titleId} tabIndex={0} className="w-full max-w-6xl max-h-[94dvh] overflow-y-auto bg-[var(--surface)] text-[var(--text)] border rounded-lg"><div className="p-3 flex items-center justify-between gap-2"><h2 id={titleId}>{t('customerTaxCertificatesButton.taxCertificateReview')}</h2><button type="button" onClick={close} aria-label={t('customerTaxCertificatesButton.closeTaxCertificateReview')} className="btn-quiet">{t('customerTaxCertificatesButton.close')}</button></div><Suspense fallback={<p role="status">{t('customerTaxCertificatesButton.loadingCertificateReview')}</p>}><Certificates/></Suspense></div></div>,document.body)}
  </>;
}
