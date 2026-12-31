import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Consolidation from '../components/finance/Consolidation';
import TaxManager from '../components/finance/TaxManager';
import ProjectProfitabilityView from '../areas/work/ui/ProjectProfitabilityView';
import DeveloperSettings from '../components/platform/settings/DeveloperSettings';
import { ProjectsView } from '../components/projects/ProjectsView';
import { PricingPage } from '../components/commercial/PricingPage';
import ForensicAudit from '../components/forensics/ForensicAudit';
import FiscalPeriodManager from '../components/finance/FiscalPeriodManager';
import { StressTestPanel } from '../components/platform/StressTestPanel';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { CLOSE_ROLES } from '../lib/periodLock';
import { makeTransaction } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';

beforeEach(()=>{globalThis.ResizeObserver=window.ResizeObserver;setComponentWorkspace();useLedgerStore.setState({transactions:[],accounts:[],taxRates:[],projects:[]});});
afterEach(()=>cleanup());
const projectProps = {
  projects:[],filteredProjects:[],transactions:[],projectStats:{},projectVendors:[],activeSubTab:'list',
  selectedProject:{id:'p',name:'בית Project',status:'active'},searchTerm:'',loading:false,
  newProject:{},formId:()=> 'fixture',withOccurrenceKeys:()=>[],
} as unknown as Parameters<typeof ProjectsView>[0];
const analysisTransactions=[makeTransaction({lines:[{accountId:'rev',accountName:'Revenue',category:'Revenue',amountCents:-1000,project:'בית Project',creditCents:1000,debitCents:0}]})];
const unavailable: Array<[string,React.ReactElement]> = [
  ['Export Report',<Consolidation/>],
  ['Fiscal Export',<TaxManager/>],
  ['Export project rows',<ProjectProfitabilityView partial transactions={analysisTransactions} formatCurrency={String}/>],
  ['Add address',<DeveloperSettings/>],
  ['Generate Brief',<ProjectsView {...projectProps}/>],
];
for(const [name,view] of unavailable) test(`${name} is natively disabled and has a visible explanation`,()=>{
  const host=document.createElement('div');host.innerHTML=renderToStaticMarkup(view);
  const button=host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  assert.ok(button,'the feature remains visible');assert.equal(button.disabled,true);
  const description=host.querySelector(`#${button.getAttribute('aria-describedby')}`);
  assert.ok(description);assert.match(description.textContent||'',/not available|unavailable/);
  assert.equal(description.hasAttribute('hidden'),false);
  let calls=0;button.addEventListener('click',()=>calls++);button.click();assert.equal(calls,0);
});
test('pricing shows monthly prices without an unavailable annual billing option',()=>{
  render(<PricingPage/>);
  assert.equal(screen.queryByRole('button',{name:/annual billing/i}),null);
  assert.equal(screen.queryByText(/save 20%/i),null);
  for (const price of ['$0', '$29', '$99', '$299']) assert.ok(screen.getByText(price));
});
test('every pricing tier offers industry-neutral custom dimensions without rental-unit limits',()=>{
  render(<PricingPage/>);
  assert.equal(screen.getAllByText(/unlimited custom dimensions & labels/i).length,4);
  assert.equal(screen.queryByText(/rental units?/i),null, 'no industry-specific rental-unit claim');
  assert.equal(screen.queryByText(/\$39\/extra/i),null, 'no unpurchasable entity add-on');
});

test('every pricing tier opens the existing billing screen without starting a checkout',()=>{
  render(<PricingPage/>);
  const buttons=screen.getAllByRole('button',{name:'Review plans in billing'});assert.ok(buttons.length>1);
  for(const button of buttons){useUIStore.setState({activeTab:'pricing',activeSettingsTab:'appearance'});fireEvent.click(button);assert.equal(useUIStore.getState().activeTab,'settings');assert.equal(useUIStore.getState().activeSettingsTab,'billing');}
});
test('forensic audit opens the real audit trail instead of pretending to generate one',()=>{
  render(<ForensicAudit/>);fireEvent.click(screen.getByRole('button',{name:'Open audit trail'}));assert.equal(useUIStore.getState().activeTab,'audit-trail');
});
test('latest events is a noninteractive status, not a dead filter',()=>{
  const view=<StressTestPanel model={{simulatedLogs:[],liveErrors:[],setSimulatedLogs:()=>{},handleTriggerStressEvent:()=>{}} as unknown as Parameters<typeof StressTestPanel>[0]['model']}/>;
  const host=document.createElement('div');host.innerHTML=renderToStaticMarkup(view);
  assert.equal(host.querySelector('button[aria-label^="Latest events"]'),null);
  assert.match(host.querySelector('[role="status"]')?.textContent||'',/Latest Events \(0\)/);
});
test('Review period selects that period and does not advertise an immediate close',()=>{
  render(<FiscalPeriodManager/>);assert.equal(screen.queryByRole('button',{name:/^Close Period$/}),null);
  fireEvent.click(screen.getAllByRole('button',{name:'Review period'})[0]);
  assert.equal(document.querySelectorAll('button[aria-pressed="true"]').length,1);
  assert.ok(screen.getByRole('button',{name:'Hard Close Period'}));
});
test('closing workspace button opens the existing close workflow',()=>{
  render(<FiscalPeriodManager/>);fireEvent.click(screen.getByRole('button',{name:'Open closing workspace'}));assert.equal(useUIStore.getState().activeTab,'month-end-close');
});
test('bookkeeper sees each period state but no close or reopen controls',()=>{
  const ws=setComponentWorkspace('bookkeeper');
  useAuthStore.setState({workspaces:[{...ws,lockDate:'2026-01-31'} as never]});
  useLedgerStore.setState({lockDate:'2026-01-31'});
  render(<FiscalPeriodManager/>);
  assert.ok(screen.getAllByText('Open Cycle').length>0,'open months show their state');
  assert.ok(screen.getAllByText('Closed').length>0,'closed months show their state');
  assert.equal(screen.queryByRole('button',{name:'Review period'}),null,'no review control opens the close action');
  assert.equal(screen.queryByRole('button',{name:'Hard Close Period'}),null,'no close button');
  assert.equal(screen.queryByRole('button',{name:'Reopen a period in Month-End Close'}),null,'no reopen button');
});
test('owners and accountants can close a period, matching the server role list',()=>{
  assert.deepEqual([...CLOSE_ROLES],['owner','accountant']);
  for(const role of ['owner','accountant'] as const){
    cleanup();
    setComponentWorkspace(role);
    render(<FiscalPeriodManager/>);
    fireEvent.click(screen.getAllByRole('button',{name:'Review period'})[0]);
    assert.ok(screen.getByRole('button',{name:'Hard Close Period'}),`${role} sees the close action`);
  }
});
