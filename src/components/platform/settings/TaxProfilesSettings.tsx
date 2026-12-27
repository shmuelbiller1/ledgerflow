import { getIdToken } from '../../../firebase';
import { commonWords } from '../../../locales/areas/common';

import UsAddressHelp from './UsAddressHelp';
import TaxIdentifierHelp from './TaxIdentifierHelp';
import VatNumberHelp from './VatNumberHelp';
import { useEffect, useId, useRef, useState } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { db } from '../../../firebase';
import { doc, getDoc } from '../../../lib/db/firestore';
import { resolveSellerProfile, taxProfilesProblem, type TaxProfile, type TaxProfiles, type TaxRegistration } from '../../../lib/tax/profile';
import { validCustomReportPeriod } from '../../../lib/reportCustomPeriod';
import { ISO_COUNTRIES, isoCountryOptionLabel } from '../../../lib/isoCountryReference';
import { useUIStore } from '../../../stores/useUIStore';
import { runCommand } from '../../../lib/runCommand';
import InlineEdit from '../../ui/InlineEdit';
import WithholdingRatesPanel from '../../../areas/purchases/ui/WithholdingRatesPanel';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

const field = 'min-h-11 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-2';
const kinds: TaxRegistration['kind'][] = ['vat','sales_tax','employer','income_tax','withholding'];
const frequencies = ['monthly','bimonthly','quarterly','yearly'] as const;
const basisOptions = [{value:'',get label() { return settingsWords.t('brandingProfilesSettings.inherit'); }},{value:'accrual',get label() { return settingsWords.t('taxProfilesSettings.accrual'); }},{value:'cash',get label() { return settingsWords.t('taxProfilesSettings.cash'); }}];
const frequencyOptions = [{value:'',get label() { return settingsWords.t('brandingProfilesSettings.inherit'); }},{value:'monthly',get label() { return settingsWords.t('taxProfilesSettings.monthly'); }},{value:'bimonthly',get label() { return settingsWords.t('taxProfilesSettings.biMonthly'); }}];
const rateProblem = (next: string | number) => {
  const text = String(next).trim();
  if (text === '') return null;
  const rate = Number(text);
  return Number.isFinite(rate) && rate >= 0 && rate <= 100 ? null : settingsWords.t('taxProfilesSettings.enterRateFrom0100');
};
export default function TaxProfilesSettings() {
  const uid = useAuthStore(state=>state.user?.uid), workspaceId = useAuthStore(state=>state.currentWorkspaceId);
  return <ScopedTaxProfiles key={JSON.stringify([uid,workspaceId])} />;
}
function ScopedTaxProfiles() {
  const t = useArea(settingsWords);
  const workspace = useAuthStore(state=>state.getCurrentWorkspace()), uid = useAuthStore(state=>state.user?.uid);
  const language = useUIStore(state=>state.language), countryListId = useId();
  const nodes = useLedgerStore(state=>state.dimensionNodes), truncated = useLedgerStore(state=>state.truncatedCollections.dimensionNodes);
  const role = useCurrentRole(), isGuest = useAuthStore(state=>state.isGuest), canEdit = !isGuest && (role==='owner'||role==='accountant');
  const profiles = workspace?.taxProfiles || {};
  const [target,setTarget] = useState('books'), [editing,setEditing] = useState<{ target: string; original: TaxProfile | undefined; draft: TaxProfile; rowKeys: string[] } | null>(null);
  const [busy,setBusy] = useState(false), [error,setError] = useState(''), [notice,setNotice] = useState(''), [newLabel,setNewLabel] = useState('');
  const pending=useRef(false), mounted=useRef(true);
  /** I-22: the profile as it was when an in-place edit began, per "profile:field" (Codex P2 on #1173). */
  const inlineStarts=useRef(new Map<string,{profile:TaxProfile|undefined}>());
  const registrationInputs=useRef(new Map<string,HTMLInputElement>()), addRegistration=useRef<HTMLButtonElement>(null);
  const editButton=useRef<HTMLButtonElement>(null), draftName=useRef<HTMLInputElement>(null), previouslyEditing=useRef(false);
  useEffect(()=>{
    if(editing&&!previouslyEditing.current)draftName.current?.focus();
    if(!editing&&previouslyEditing.current)editButton.current?.focus();
    previouslyEditing.current=Boolean(editing);
  },[editing]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const current=()=>mounted.current&&useAuthStore.getState().currentWorkspaceId===workspace?.id&&useAuthStore.getState().user?.uid===uid;
  const own=(key:string,value:TaxProfiles=profiles)=>key==='books'?value.books:value.labels?.[key];
  const names=new Map(nodes.map(node=>[`${node.dimensionId}:${node.id}`,node.description]));
  const targets=[...new Set(['books',...(editing?[editing.target]:[]),...Object.keys(profiles.labels||{}),...names.keys()])];
  const resolved=(key:string)=>key==='books'?resolveSellerProfile(profiles,{},[]):resolveSellerProfile(profiles,{[key.slice(0,key.indexOf(':'))]:key.slice(key.indexOf(':')+1)},[key.slice(0,key.indexOf(':'))]);
  function edit(key:string){if(!canEdit||busy)return;setTarget(key);setError('');setNotice('');const draft=structuredClone(own(key)||{});setEditing({target:key,original:structuredClone(own(key)),draft,rowKeys:(draft.registrations||[]).map(()=>crypto.randomUUID())});}
  function change(next:TaxProfile){if(editing&&!busy)setEditing({...editing,draft:next});}
  function removeRegistration(index:number){
    if(!editing||busy)return;
    const rowKeys=editing.rowKeys.filter((_,i)=>i!==index);
    const nextKey=rowKeys[Math.min(index,rowKeys.length-1)];
    setEditing({...editing,draft:{...editing.draft,registrations:editing.draft.registrations!.filter((_,i)=>i!==index)},rowKeys});
    queueMicrotask(()=>{if(current())(registrationInputs.current.get(nextKey)||addRegistration.current)?.focus();});
  }
  type Submitted = { target: string; original: TaxProfile | undefined; draft: TaxProfile };
  /**
   * One save for the form and the in-place fields: re-reads the workspace, keeps the other profiles as they
   * are now, refuses when this profile changed since it was shown, and sends the whole set to the server.
   * Throws the reason when it is not saved; false when the screen moved on (another workspace or user).
   */
  async function persist(submitted: Submitted): Promise<boolean> {
    if(!workspace||!uid)return false;
    const dates=submitted.draft.registrations||[];
    if(dates.some(reg=>[reg.validFrom,reg.validTo].some(date=>date&&!validCustomReportPeriod({startDate:date,endDate:date}))))throw new Error(t('taxProfilesSettings.registrationDatesMustBeReal'));
    const candidate=submitted.target==='books'?{books:submitted.draft}:{labels:{[submitted.target]:submitted.draft}};
    const problem=taxProfilesProblem(candidate);if(problem)throw new Error(problem);
    // Refresh and preserve unrelated profiles instead of submitting an old whole-workspace cache.
    const fresh=await getDoc(doc(db,'workspaces',workspace.id));
    if(!current())return false;
    if(!fresh.exists())throw new Error(t('brandingProfilesSettings.workspaceNoLongerAvailable'));
    const data=fresh.data(), latest=(data.taxProfiles||{}) as TaxProfiles;
    const currentRole=data.uid===uid?'owner':data.roles?.[uid];
    if(currentRole!=='owner'&&currentRole!=='accountant')throw new Error(t('taxProfilesSettings.onlyOwnersAccountantsCanEdit'));
    if(taxProfilesProblem(latest))throw new Error(t('taxProfilesSettings.currentTaxProfilesNotReadable'));
    if(JSON.stringify(own(submitted.target,latest))!==JSON.stringify(submitted.original))throw new Error(t('taxProfilesSettings.profileChangedWhileYouWere'));
    const next:TaxProfiles=submitted.target==='books'?{...latest,books:submitted.draft}:{...latest,labels:{...latest.labels,[submitted.target]:submitted.draft}};
    if(!current())return false;
    const active=useAuthStore.getState(), activeWorkspace=active.getCurrentWorkspace();
    const activeRole=activeWorkspace?.uid===uid?'owner':activeWorkspace?.roles?.[uid];
    if(active.isGuest||(activeRole!=='owner'&&activeRole!=='accountant'))throw new Error(t('brandingProfilesSettings.yourPermissionsChangedDraftRetained'));
    // The permission check above runs before the request. The token is fetched here, and the role is checked
    // again once it is in hand: that fetch can take a moment, and a role removed during it must still stop the
    // write. `token` is passed so `runCommand` uses this one rather than fetching a second, later one.
    const token = await getIdToken();
    if (!current()) return false;
    if (!token) throw new Error(t('taxProfilesSettings.signAgainBeforeSavingProfile'));
    const again = useAuthStore.getState(), againWorkspace = again.getCurrentWorkspace();
    const againRole = againWorkspace?.uid === uid ? 'owner' : againWorkspace?.roles?.[uid];
    if (again.isGuest || (againRole !== 'owner' && againRole !== 'accountant')) {
      throw new Error(t('brandingProfilesSettings.yourPermissionsChangedDraftRetained'));
    }
    const result = await runCommand<{ status?: string; profiles?: TaxProfiles }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/tax-profiles`,
      method: 'PUT',
      body: { profiles: next },
      token,
    });
    if(!current())return false;
    if(result.status!=='success'||taxProfilesProblem(result.profiles))throw new Error(t('taxProfilesSettings.serverDidNotConfirmValid'));
    const auth=useAuthStore.getState();auth.setWorkspaces(auth.workspaces.map(row=>row.id===workspace.id?{...row,taxProfiles:result.profiles}:row));
    return true;
  }
  async function save() {
    if(!workspace||!uid||!editing||pending.current||!canEdit||!current())return;
    const submitted=structuredClone(editing);
    pending.current=true;setBusy(true);setError('');
    try{
      if(await persist(submitted)){setEditing(null);setNotice(t('taxProfilesSettings.taxProfileSaved'));}
    }catch(reason){if(current())setError(reason instanceof Error?reason.message:t('taxProfilesSettings.taxProfileWasNotSaved'));}
    finally{pending.current=false;if(current())setBusy(false);}
  }
  /**
   * I-22: a field of the profile shown changes in place. Empty clears the profile's own value, so it inherits
   * again. Same checks and the same save as the form; on a refusal the typed value stays open with the reason.
   */
  async function saveField(key: string, raw: string) {
    if(!canEdit||editing||pending.current||!current())throw new Error(t('taxProfilesSettings.profileCannotBeChangedRight'));
    // compared with the profile as it was when this edit began, not as the cache has it now: another editor's
    // change that arrived while this one was typed is refused, never overwritten (Codex P2 on #1173)
    const started=inlineStarts.current.get(`${target}:${key}`);
    const original=started?started.profile:own(target), draft:TaxProfile=structuredClone(original||{});
    const text=raw.trim();
    if(key==='name')draft.name=text||undefined;
    else if(key==='basis')draft.basis=(text||undefined) as TaxProfile['basis'];
    else if(key==='advanceTaxFrequency')draft.advanceTaxFrequency=(text||undefined) as TaxProfile['advanceTaxFrequency'];
    else if(key==='advanceTaxRatePercent')draft.advanceTaxRatePercent=text===''?undefined:Number(text);
    else if(key.startsWith('place.')){
      const part=key.slice(6) as keyof NonNullable<TaxProfile['place']>;
      // a profile that inherits its place takes the country shown when it declares its first own place field: a
      // place needs a country, and the city of an inherited IL place is still an IL city (Codex P1 on #1173)
      const ownCountry=draft.place?.country||'';
      const country=part==='country'?text:ownCountry||resolved(target).place?.country||'';
      const place={...draft.place,country,[part]:part==='country'?text:text||undefined};
      const ownFields=Object.entries(place).some(([field,value])=>field!=='country'&&Boolean(value));
      // emptied again: nothing of its own but the country it only borrowed, so it inherits the whole place again
      draft.place=ownFields||(part==='country'?Boolean(text):Boolean(ownCountry))?place:undefined;
    }
    pending.current=true;setBusy(true);setError('');setNotice('');
    try{
      if(await persist({target,original:structuredClone(original),draft})){inlineStarts.current.delete(`${target}:${key}`);setNotice(t('taxProfilesSettings.taxProfileSaved'));}
    }finally{pending.current=false;if(current())setBusy(false);}
  }
  if(!workspace)return <p>{t('brandingProfilesSettings.noWorkspaceSelected')}</p>;
  const unreadable=taxProfilesProblem(profiles);
  if(unreadable)return <section aria-label={t('taxProfilesSettings.taxProfiles')} className="p-4"><h2>{t('taxProfilesSettings.taxProfiles')}</h2><p role="alert">{t('taxProfilesSettings.savedTaxProfilesCannotBe', { unreadable })}</p></section>;
  const selected=resolved(target);
  /** Help while typing (AGENTS.md): what the workspace's profiles already use for this field; countries also by ISO code. */
  const suggestionsFor=(key:string)=>{
    if(key==='basis'||key==='advanceTaxFrequency'||key==='advanceTaxRatePercent')return undefined;
    const all=[profiles.books,...Object.values(profiles.labels||{})].filter(Boolean) as TaxProfile[];
    const used=all.map(p=>key==='name'?p.name:p.place?.[key.slice(6) as keyof NonNullable<TaxProfile['place']>]).filter((v):v is string=>Boolean(v&&v.trim()));
    const extra=key==='place.country'?ISO_COUNTRIES.map(c=>c.alpha2):[];
    return [...new Set([...used,...extra])];
  };
  /** The profile's own value of a field (empty: it inherits), what an in-place edit starts from. */
  const ownText=(key:string)=>{
    const mine=own(target);
    if(key.startsWith('place.'))return mine?.place?.[key.slice(6) as keyof NonNullable<TaxProfile['place']>]||'';
    if(key==='advanceTaxRatePercent')return mine?.advanceTaxRatePercent!==undefined?String(mine.advanceTaxRatePercent):'';
    return String((mine as Record<string,unknown>|undefined)?.[key]??'');
  };
  const addLabel=()=>{const key=newLabel.trim(),problem=taxProfilesProblem({labels:{[key]:{}}});if(problem){setError(problem);return;}edit(key);};
  return <section aria-label={t('taxProfilesSettings.taxProfiles')} className="space-y-4 p-4 min-w-0"><h2>{t('taxProfilesSettings.taxProfiles')}</h2><p>{t('taxProfilesSettings.countryPlaceRegistrationsTheseBooks')}</p>
    <datalist id={countryListId}>{ISO_COUNTRIES.map(country=><option key={country.alpha2} value={country.alpha2} label={isoCountryOptionLabel(country,language)}/>)}</datalist>
    <p id={`${countryListId}-help`} className="text-xs text-[var(--muted)]">{t('taxProfilesSettings.countrySuggestionsUseIso3166')}</p>
    {truncated&&<p role="status">{t('brandingProfilesSettings.loadedLabelCatalogueIncompleteExisting')}</p>}
    <label className="block">{t('taxProfilesSettings.profile')}<select className={['input-field', field].filter(Boolean).join(' ')} value={target} disabled={Boolean(editing)} onChange={event=>setTarget(event.target.value)}>{targets.map(key=><option key={key} value={key}>{key==='books' ? t('factsSettings.books') : `${names.get(key)||key} (${key})`}</option>)}</select></label>
    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2">{([
      [t('customerGroupsSettings.name'),selected.name,'name'], [t('taxProfilesSettings.accountingBasis'),selected.basis,'basis'],
      [t('taxProfilesSettings.advanceRate'),selected.advanceTaxRatePercent!==undefined?`${selected.advanceTaxRatePercent}%`:undefined,'advanceTaxRatePercent'],
      [t('taxProfilesSettings.advanceIncomeTaxFrequency'),selected.advanceTaxFrequency?(selected.advanceTaxFrequency==='bimonthly'?t('taxProfilesSettings.biMonthly'):t('taxProfilesSettings.monthly')):undefined,'advanceTaxFrequency'],
      ...(['country','state','city','county','district','postalCode'] as const).map(key=>[key==='postalCode'?t('taxProfilesSettings.postalCode'):t(`taxProfilesSettings.place.${key}`),selected.place?.[key],`place.${key}`]),
      [t('taxProfilesSettings.registrations'),(selected.registrations||[]).map(reg=>`${reg.kind.replaceAll('_',' ')}: ${reg.number} (${reg.place.country}${reg.place.state?` / ${reg.place.state}`:''}${reg.place.city?` / ${reg.place.city}`:''}; ${reg.filing||t('taxProfilesSettings.frequencyNotSet')}; ${reg.validFrom||t('taxProfilesSettings.noStart')} – ${reg.validTo||t('taxProfilesSettings.noEnd')})`).join('; '),'registrations'],
    ] as Array<[string,string|undefined,string]>).map(([label,value,key])=>{
      const source=selected.from.find(parent=>{
        const profile=own(parent); if(!profile)return false;
        if(key.startsWith('place.')) return Boolean(profile.place?.[key.slice(6) as keyof NonNullable<TaxProfile['place']>]);
        if(key==='advanceTaxRatePercent') return profile.advanceTaxRatePercent!==undefined;
        if(key==='advanceTaxFrequency') return Boolean(profile.advanceTaxFrequency);
        return key==='registrations'?Boolean(profile.registrations?.length):Boolean(profile[key as 'name'|'basis']);
      });
      const inherited=Boolean(value&&source&&source!==target);
      const shown=<bdi dir="auto">{value||t('taxProfilesSettings.notSet')}</bdi>;
      const inPlace=canEdit&&!editing&&key!=='registrations';
      // keyed by profile and field: another profile's field is another editor, so an open draft never moves to it
      const startEdit=(event:React.MouseEvent)=>{if((event.target as Element).closest('[data-inline-edit]'))inlineStarts.current.set(`${target}:${key}`,{profile:structuredClone(own(target))});};
      return <div key={`${target}:${key}`} onClickCapture={inPlace?startEdit:undefined}><dt className="font-semibold">{label}</dt><dd className={inherited?'min-w-0 break-words text-[var(--muted)]':'min-w-0 break-words'}>{inPlace
        ?<InlineEdit value={ownText(key)} display={shown} suggestions={suggestionsFor(key)} label={target==='books' ? t('taxProfilesSettings.books', { label }) : t('taxProfilesSettings.of', { label, target })} canEdit={!busy}
          kind={key==='basis'||key==='advanceTaxFrequency'?'select':'text'} options={key==='basis'?basisOptions:key==='advanceTaxFrequency'?frequencyOptions:undefined}
          validate={key==='advanceTaxRatePercent'?rateProblem:undefined} onSave={next=>saveField(key,String(next))}/>
        :shown}{inherited&&<span className="block text-xs">{fillNodes(t('taxProfilesSettings.inheritedFrom'), { source: <bdi>{source==='books' ? t('brandingProfilesSettings.books') : source ?? ''}</bdi> })}</span>}</dd></div>;
    })}</dl>
    {!editing&&canEdit&&<button ref={editButton} type="button" onClick={()=>edit(target)} className="min-h-11 border rounded px-3">{t('taxProfilesSettings.editProfile')}</button>}
    {!editing&&canEdit&&<div className="flex flex-wrap gap-2"><label className="min-w-0">{t('brandingProfilesSettings.anotherLabelValueKey')}<input value={newLabel} onChange={event=>setNewLabel(event.target.value)} placeholder="world:entity/name" className={['input-field', field].filter(Boolean).join(' ')}/></label><button type="button" onClick={addLabel} className="min-h-11 border rounded px-3">{t('taxProfilesSettings.editLabelProfile')}</button></div>}
    {editing&&<form onSubmit={event=>{event.preventDefault();void save();}} aria-label={t('taxProfilesSettings.editTaxProfile')} className="rounded border p-3 space-y-3"><p>{fillNodes(t('taxProfilesSettings.leaveFieldEmptyInheritNothing'), { target: <bdi>{editing.target}</bdi> })}</p><fieldset disabled={busy||!canEdit} className="space-y-3"><legend className="sr-only">{t('taxProfilesSettings.ownProfileFields')}</legend>
      <label className="block">{t('taxProfilesSettings.profileName')}<input ref={draftName} className={['input-field', field].filter(Boolean).join(' ')} value={editing.draft.name||''} maxLength={120} onChange={event=>change({...editing.draft,name:event.target.value||undefined})}/></label>
      <label className="block">{t('taxProfilesSettings.accountingBasis')}<select className={['input-field', field].filter(Boolean).join(' ')} value={editing.draft.basis||''} onChange={event=>change({...editing.draft,basis:(event.target.value||undefined) as TaxProfile['basis']})}><option value="">{t('brandingProfilesSettings.inherit')}</option><option value="accrual">{t('taxProfilesSettings.accrual')}</option><option value="cash">{t('taxProfilesSettings.cash')}</option></select></label>
      <label className="block">{t('taxProfilesSettings.advanceRatePercent')}<input type="number" step="0.01" min="0" max="100" className={['input-field', field].filter(Boolean).join(' ')} value={editing.draft.advanceTaxRatePercent!==undefined?String(editing.draft.advanceTaxRatePercent):''} placeholder="e.g. 3.5" onChange={event=>{const val=event.target.value.trim();change({...editing.draft,advanceTaxRatePercent:val===''?undefined:Number(val)});}}/></label>
      <label className="block">{t('taxProfilesSettings.advanceIncomeTaxFrequency')}<select className={['input-field', field].filter(Boolean).join(' ')} value={editing.draft.advanceTaxFrequency||''} onChange={event=>change({...editing.draft,advanceTaxFrequency:(event.target.value||undefined) as TaxProfile['advanceTaxFrequency']})}><option value="">{t('brandingProfilesSettings.inherit')}</option><option value="monthly">{t('taxProfilesSettings.monthly')}</option><option value="bimonthly">{t('taxProfilesSettings.biMonthly')}</option></select></label>
      {(['country','state','city','county','district','postalCode'] as const).map(key=><label key={key} className="block">{key==='postalCode' ? t('taxProfilesSettings.postalCode') : key[0].toUpperCase()+key.slice(1)}<input className={['input-field', field].filter(Boolean).join(' ')} list={key==='country'?countryListId:undefined} aria-describedby={key==='country'?`${countryListId}-help`:undefined} value={editing.draft.place?.[key]||''} onChange={event=>{const next={...editing.draft.place,country:editing.draft.place?.country||'',[key]:key==='country'?event.target.value:event.target.value||undefined};change({...editing.draft,place:Object.values(next).some(Boolean)?next:undefined});}}/></label>)}
      {editing.draft.place?.country.trim().toUpperCase()==='US'&&<UsAddressHelp onUse={value=>change({...editing.draft,place:{...editing.draft.place!,...value}})}/>}
      <h3>{t('taxProfilesSettings.ownRegistrations')}</h3>{(editing.draft.registrations||[]).map((reg,index)=>{const rowKey=editing.rowKeys[index];return <RegistrationFields key={rowKey} inputRef={element=>{const key=rowKey;if(element)registrationInputs.current.set(key,element);else registrationInputs.current.delete(key);}} countryListId={countryListId} value={reg} index={index} change={next=>change({...editing.draft,registrations:editing.draft.registrations!.map((row,i)=>i===index?next:row)})} remove={()=>removeRegistration(index)}/>;})}
      <button ref={addRegistration} type="button" disabled={(editing.draft.registrations?.length||0)>=30} onClick={()=>setEditing({...editing,draft:{...editing.draft,registrations:[...(editing.draft.registrations||[]),{kind:'vat',number:'',place:{country:''}}]},rowKeys:[...editing.rowKeys,crypto.randomUUID()]})} className="min-h-11 border rounded px-3">{t('taxProfilesSettings.addRegistration')}</button>
      <button type="submit" disabled={busy} aria-busy={busy || undefined} className="min-h-11 border rounded px-3">{busy ? t('alertsSettings.saving') : t('taxProfilesSettings.saveProfile')}</button></fieldset><button type="button" disabled={busy} aria-busy={busy || undefined} onClick={()=>{setEditing(null);setError('');}} className="min-h-11 border rounded px-3">{t('brandingProfilesSettings.cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button></form>}
    {error&&<p role="alert">{error}</p>}<p role="status">{notice}</p>
    <WithholdingRatesPanel canEdit={canEdit}/>
  </section>;
}
function RegistrationFields({value,index,change,remove,inputRef,countryListId}:{inputRef:(element:HTMLInputElement|null)=>void;countryListId:string;value:TaxRegistration;index:number;change:(next:TaxRegistration)=>void;remove:()=>void}){
  const t = useArea(settingsWords);
  return <fieldset aria-label={t('taxProfilesSettings.registration', { index: index+1 })} className="rounded border p-2 space-y-2"><legend>{t('taxProfilesSettings.registration', { index: index+1 })}</legend><label className="block">{t('taxProfilesSettings.registrationKind')}<select className={['input-field', field].filter(Boolean).join(' ')} value={value.kind} onChange={event=>change({...value,kind:event.target.value as TaxRegistration['kind']})}>{kinds.map(kind=><option key={kind} value={kind}>{kind.replaceAll('_',' ')}</option>)}</select></label><label className="block">{t('taxProfilesSettings.registrationNumber')}<input ref={inputRef} className={['input-field', field].filter(Boolean).join(' ')} value={value.number} maxLength={40} onChange={event=>change({...value,number:event.target.value})}/></label><TaxIdentifierHelp value={value.number}/>{value.kind==='vat'&&<VatNumberHelp value={value.number} country={value.place.country}/>}{(['country','state','city'] as const).map(key=><label key={key} className="block">{t('taxProfilesSettings.registration2', { key })}<input className={['input-field', field].filter(Boolean).join(' ')} list={key==='country'?countryListId:undefined} aria-describedby={key==='country'?`${countryListId}-help`:undefined} value={value.place[key]||''} onChange={event=>change({...value,place:{...value.place,[key]:key==='country'?event.target.value:event.target.value||undefined}})}/></label>)}<label className="block">{t('taxProfilesSettings.filingFrequency')}<select className={['input-field', field].filter(Boolean).join(' ')} value={value.filing||''} onChange={event=>change({...value,filing:(event.target.value||undefined) as TaxRegistration['filing']})}><option value="">{t('taxProfilesSettings.notSet')}</option>{frequencies.map(frequency=><option key={frequency} value={frequency}>{frequency}</option>)}</select></label>{(['validFrom','validTo'] as const).map(key=><label key={key} className="block">{key==='validFrom' ? t('taxProfilesSettings.registrationValidFrom') : t('taxProfilesSettings.registrationValid')}<input type="date" className={['input-field', field].filter(Boolean).join(' ')} value={value[key]||''} onChange={event=>change({...value,[key]:event.target.value||undefined})}/></label>)}<button type="button" onClick={remove} className="min-h-11 border rounded px-3">{t('taxProfilesSettings.removeRegistration', { index: index+1 })}</button></fieldset>;
}
