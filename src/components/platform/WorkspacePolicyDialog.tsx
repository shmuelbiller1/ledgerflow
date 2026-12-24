
import { AlertOctagon, ShieldCheck, Building, Cpu, Users, DollarSign, Gift, Sparkles, Zap } from 'lucide-react';
import { planFor } from '../../lib/plans';

import { motion, AnimatePresence } from 'motion/react';

import { cn } from '../../lib/utils';

import { Labelled } from '../ui/Labelled';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';

import type { SystemCommandCenterModel } from './SystemCommandCenter';
import { BRAND_NAME } from '../../config/brand';

function baselinePolicyFormState(tenant: NonNullable<SystemCommandCenterModel['editingWorkspace']>) {
  return {
    plan: tenant.plan || 'sandbox',
    concurrentUserLimit: Number(tenant.concurrentUserLimit) || 50,
    maxSeats: Number(tenant.maxSeats) || 3,
    computeCreditBalance: typeof tenant.computeCreditBalance === 'number' ? Number(tenant.computeCreditBalance) : 100000,
    apiQuotaMonthlyLimitCents: Number(tenant.apiQuotaMonthlyLimitCents) || 0,
    creditCostMultiplier: typeof tenant.creditCostMultiplier === 'number' ? Number(tenant.creditCostMultiplier) : 1.0,
    quotaCentsMultiplier: typeof tenant.quotaCentsMultiplier === 'number' ? Number(tenant.quotaCentsMultiplier) : 1.0,
    bypassBilling: tenant.bypassBilling === true,
    customKeyCreditCharge: typeof tenant.customKeyCreditCharge === 'number' ? Number(tenant.customKeyCreditCharge) : 10,
    customKeyCentsCharge: typeof tenant.customKeyCentsCharge === 'number' ? Number(tenant.customKeyCentsCharge) : 0,
  };
}

export function WorkspacePolicyDialog({ model }: { model: SystemCommandCenterModel }) {
  const { overlay1DialogProps, overlay1TitleId, formId, editingWorkspace, setEditingWorkspace, savingWorkspace, activeFormTab, setActiveFormTab, formState, setFormState, handleSaveWorkspaceLimits } = model;
  const policyDirty = editingWorkspace ? JSON.stringify(formState) !== JSON.stringify(baselinePolicyFormState(editingWorkspace)) : false;
  const requestClose = useGuardedClose(policyDirty, 'workspace policy', () => setEditingWorkspace(null), Boolean(editingWorkspace));
 const { dialogProps: guardedDialogProps } = useDialog(requestClose, Boolean(editingWorkspace));
 return (<AnimatePresence>
            {editingWorkspace && (
              <div {...overlay1DialogProps} {...guardedDialogProps} aria-labelledby={overlay1TitleId} className="fixed inset-0 bg-[var(--surface)]/60 backdrop-blur-xs flex items-center justify-center z-[200] p-4 animate-fade-in">
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: 15 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: 15 }}
                  className="bg-[var(--surface)] rounded-xl border border-[var(--line)] shadow-2xl p-4 md:p-8 max-w-xl w-full relative z-[210] overflow-hidden flex flex-col max-h-[90dvh] md:max-h-none"
                >
                  <div className="absolute top-0 inset-x-0 h-1 bg-[var(--brass)]" />

                  <div className="mb-4 flex justify-between items-start">
                    <div>
                      <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest bg-[var(--surface)] px-2 py-0.5 rounded-md">
                        Institutional Supervisor Control
                      </span>
                      <h2 id={overlay1TitleId} className="text-2xl font-black text-[var(--text)] tracking-tight mt-1 truncate">Workspace Policy Editor</h2>
                      <p className="text-[var(--muted)] font-mono text-xs font-bold uppercase mt-0.5 truncate">Workspace Hash: {editingWorkspace.id}</p>
                    </div>
                    <button
                      type="button"
                      onClick={requestClose}
                      className="text-[var(--muted)] hover:text-[var(--text)] font-bold text-xs px-3 py-1.5 bg-[var(--ink)] hover:bg-[var(--surface)] rounded-xl transition-all"
                    >
                      CLOSE (ESC)
                    </button>
                  </div>

                  {/* Horizontal Tab Navigation bar inside Modal */}
                  <div className="flex border-b border-[var(--line)] mb-5 overflow-x-auto gap-2 py-1 scrollbar-hidden">
                    <button
                      type="button"
                      onClick={() => setActiveFormTab('tier')}
                      className={cn(
                        "px-3 py-2 text-xs font-black uppercase tracking-wider rounded-lg transition-all flex items-center gap-1.5 whitespace-nowrap",
                        activeFormTab === 'tier'
                          ? "bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20"
                          : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--ink)]"
                      )}
                    >
                      <Sparkles aria-hidden="true" size={12} /> Pricing & Plan
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveFormTab('access')}
                      className={cn(
                        "px-3 py-2 text-xs font-black uppercase tracking-wider rounded-lg transition-all flex items-center gap-1.5 whitespace-nowrap",
                        activeFormTab === 'access'
                          ? "bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20"
                          : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--ink)]"
                      )}
                    >
                      <Users aria-hidden="true" size={12} /> Access & Seats
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveFormTab('credits')}
                      className={cn(
                        "px-3 py-2 text-xs font-black uppercase tracking-wider rounded-lg transition-all flex items-center gap-1.5 whitespace-nowrap",
                        activeFormTab === 'credits'
                          ? "bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20"
                          : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--ink)]"
                      )}
                    >
                      <Gift aria-hidden="true" size={12} /> Grant Free Credits
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveFormTab('roadmap')}
                      className={cn(
                        "px-3 py-2 text-xs font-black uppercase tracking-wider rounded-lg transition-all flex items-center gap-1.5 whitespace-nowrap",
                        activeFormTab === 'roadmap'
                          ? "bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20"
                          : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--ink)]"
                      )}
                    >
                      <DollarSign aria-hidden="true" size={12} /> Monetization
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveFormTab('rates')}
                      className={cn(
                        "px-3 py-2 text-xs font-black uppercase tracking-wider rounded-lg transition-all flex items-center gap-1.5 whitespace-nowrap",
                        activeFormTab === 'rates'
                          ? "bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20"
                          : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--ink)]"
                      )}
                    >
                      <Cpu aria-hidden="true" size={12} /> Rates & Keys
                    </button>

                  </div>

                  <form onSubmit={handleSaveWorkspaceLimits} className="space-y-5 flex-1 overflow-y-auto max-h-[60dvh] pr-1 scrollbar-thin">

                    {/* TAB 1: Pricing & Plan selector */}
                    {activeFormTab === 'tier' && (
                      <div className="space-y-4">
                        <div>
                          <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="Assigned Plan Model">
                            <select
                              value={formState.plan}
                              onChange={(e) => setFormState(prev => ({ ...prev, plan: e.target.value }))}
                              className="input-field w-full h-11 bg-[var(--ink)] border border-[var(--line)] rounded-xl px-3 text-xs font-bold text-[var(--text)] focus:border-[var(--focus)] focus:ring-1 focus:ring-[var(--focus)] outline-none cursor-pointer transition-all"
                            >
                              <option value="sandbox">Sandbox Tier (Capped default offline development)</option>
                              <option value="growth">Growth Platform Tier (Professional Core Business - Paid)</option>
                              <option value="enterprise">Enterprise VIP Tier (High-volume Dedicated Capacity - Paid Custom)</option>
                            </select>
                          </Labelled>
                        </div>

                        {/* Interactive plan features visual guide */}
                        <div className="grid grid-cols-1 gap-3 pt-2">
                          <div className={cn(
                            "p-3 rounded-xl border text-left transition-all",
                            formState.plan === 'sandbox' ? "bg-[var(--ink)] border-[var(--line)]" : "bg-[var(--surface)] border-[var(--line)] opacity-60"
                          )}>
                            <div className="flex justify-between items-center mb-1">
                              <span className="text-xs font-black text-[var(--text)] uppercase tracking-tight">Sandbox / Free Tier</span>
                              <span className="text-xs font-black uppercase text-[var(--muted)] bg-[var(--surface)] px-2 py-0.5 rounded-lg">$0.00 / mo</span>
                            </div>
                            <p className="text-xs text-[var(--muted)] font-medium lowercase first-letter:uppercase">Includes 100k standard compute units, 3 seat limit, normal query rates. Ideal for trial accounts.</p>
                          </div>

                          <div className={cn(
                            "p-3 rounded-xl border text-left transition-all",
                            formState.plan === 'growth' ? "bg-[var(--pos)]/10 border-[var(--pos)]/30 shadow-3xs" : "bg-[var(--surface)] border-[var(--line)] opacity-60"
                          )}>
                            <div className="flex justify-between items-center mb-1">
                              <span className="text-xs font-black text-[var(--muted)] uppercase tracking-tight flex items-center gap-1">
                                <Zap aria-hidden="true" size={10} /> Growth Business Plan
                              </span>
                              <span className="text-xs font-black uppercase text-[var(--muted)] bg-[var(--pos)]/10 px-2 py-0.5 rounded-lg">${planFor('growth').monthlyUsd}.00 / mo</span>
                            </div>
                            <p className="text-xs text-[var(--muted)] font-medium lowercase first-letter:uppercase">Allocates 500k standard compute credits, up to 15 seat limits, and standard API capabilities.</p>
                          </div>

                          <div className={cn(
                            "p-3 rounded-xl border text-left transition-all",
                            formState.plan === 'enterprise' ? "bg-[var(--brass-soft)] border-[var(--brass-line)] shadow-3xs" : "bg-[var(--surface)] border-[var(--line)] opacity-60"
                          )}>
                            <div className="flex justify-between items-center mb-1">
                              <span className="text-xs font-black text-[var(--brass-text)] uppercase tracking-tight flex items-center gap-1">
                                <Building aria-hidden="true" size={10} /> Institutional Enterprise
                              </span>
                              <span className="text-xs font-black uppercase text-[var(--brass-text)] bg-[var(--brass-soft)] px-2 py-0.5 rounded-lg">Custom Quote</span>
                            </div>
                            <p className="text-xs text-[var(--muted)] font-medium lowercase first-letter:uppercase">Allocates custom credits (e.g. 5M+ credits), unlimited concurrent rate boundaries, VIP status.</p>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* TAB 2: Access & Seats limit controls */}
                    {activeFormTab === 'access' && (
                      <div className="space-y-4">
                        <div className="p-4 bg-[var(--ink)] rounded-xl border border-[var(--line)] flex items-center gap-3">
                          <Users aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
                          <div>
                            <p className="text-xs font-black text-[var(--text)]">Seat Limits & Operations</p>
                            <p className="text-xs text-[var(--muted)]">Determine user access size per tenant. If seats count surpasses maximum limit, further user registration is blocked automatically.</p>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="Seat authorization (Max Seats)">
                              <input
                                type="number"
                                value={formState.maxSeats}
                                min={1}
                                max={500}
                                onChange={(e) => setFormState(prev => ({ ...prev, maxSeats: Number(e.target.value) }))}
                                className="input-field w-full h-11 bg-[var(--ink)] border border-[var(--line)] rounded-xl px-4 text-xs font-mono font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                              />
                            </Labelled>
                            <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider leading-relaxed">Capped at 500 seats/tenant</p>
                          </div>

                          <div>
                            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="Rate limit (Queries rate/min)">
                              <input
                                type="number"
                                value={formState.concurrentUserLimit}
                                min={5}
                                max={10000}
                                onChange={(e) => setFormState(prev => ({ ...prev, concurrentUserLimit: Number(e.target.value) }))}
                                className="input-field w-full h-11 bg-[var(--ink)] border border-[var(--line)] rounded-xl px-4 text-xs font-mono font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                              />
                            </Labelled>
                            <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider leading-relaxed">Prevents endpoint throttling</p>
                          </div>
                        </div>

                        {/* Lock / Suspense simulations */}
                        <div role="group" aria-labelledby={`${formId}-access-status`} className="pt-2">
                          <div id={`${formId}-access-status`} className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5">
                            Workspace Access Status
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <button
                              type="button"
                              className="h-10 border border-[var(--pos)]/30 bg-[var(--pos)]/10 text-[var(--pos)] rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5"
                              onClick={() => {
                                setFormState(prev => ({ ...prev, concurrentUserLimit: 60 }));
                              }}
                            >
                              <ShieldCheck aria-hidden="true" size={12} /> Normal Access
                            </button>
                            <button
                              type="button"
                              className="h-10 border border-[var(--neg)]/30 bg-[var(--neg)]/10 text-[var(--neg)] rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5"
                              onClick={() => {
                                // Freeze by bringing rate limits down as simulator
                                setFormState(prev => ({ ...prev, concurrentUserLimit: 0 }));
                              }}
                            >
                              <AlertOctagon aria-hidden="true" size={12} /> Freeze Account
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* TAB 3: Grant Promotional Credits (Giving Free) */}
                    {activeFormTab === 'credits' && (
                      <div className="space-y-4">
                        <div className="p-4 bg-[var(--brass-soft)] rounded-xl border border-[var(--brass-line)] flex items-center gap-3">
                          <Gift aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
                          <div>
                            <p className="text-xs font-black text-[var(--text)]">Assign Free Promotional Allocations</p>
                            <p className="text-xs text-[var(--muted)]">Inject computational balance credits for testing, marketing, or to reward long-term institutional customers with free credit balances.</p>
                          </div>
                        </div>

                        <div>
                          <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="Compute balance credits">
                            <input
                              type="number"
                              value={formState.computeCreditBalance}
                              min={0}
                              max={10000000}
                              onChange={(e) => setFormState(prev => ({ ...prev, computeCreditBalance: Number(e.target.value) }))}
                              className="input-field w-full h-11 bg-[var(--ink)] border border-[var(--line)] rounded-xl px-4 text-xs font-mono font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                            />
                          </Labelled>
                          <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider leading-relaxed">Required dynamically by rule classifying pipeline & algorithms on API routes</p>
                        </div>

                        {/* Quick Inject Grant Credit triggers */}
                        <div className="pt-2">
                          <span className="block text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-2 ml-0.5">Quick Grant Presets (Click to Load)</span>
                          <div className="grid grid-cols-3 gap-2">
                            <button
                              type="button"
                              onClick={() => setFormState(prev => ({ ...prev, computeCreditBalance: prev.computeCreditBalance + 50000 }))}
                              className="px-3 py-2.5 bg-[var(--surface)] hover:bg-[var(--elevated)] rounded-xl text-xs font-black uppercase text-[var(--text)] transition"
                            >
                              +50k Credits
                            </button>
                            <button
                              type="button"
                              onClick={() => setFormState(prev => ({ ...prev, computeCreditBalance: prev.computeCreditBalance + 150000 }))}
                              className="px-3 py-2.5 bg-[var(--brass)]/5 hover:bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20 rounded-xl text-xs font-black uppercase transition"
                            >
                              +150k Promo
                            </button>
                            <button
                              type="button"
                              onClick={() => setFormState(prev => ({ ...prev, computeCreditBalance: prev.computeCreditBalance + 1000000 }))}
                              className="px-3 py-2.5 bg-[var(--brass-soft)] hover:bg-[var(--brass-soft)] text-[var(--brass-text)] border border-[var(--brass-line)] rounded-xl text-xs font-black uppercase transition"
                            >
                              +1M Credits
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* TAB 4: Monetization Strategy & Cash Controls */}
                    {activeFormTab === 'roadmap' && (
                      <div className="space-y-4 text-left">
                        <div className="p-4 bg-[var(--brass)]/5 rounded-xl border border-[var(--brass)]/10 flex items-center gap-3">
                          <DollarSign aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
                          <div>
                            <p className="text-xs font-black text-[var(--text)]">Monetization & API Limits ($)</p>
                            <p className="text-xs text-[var(--muted)]">Establish maximum billing limits per workspace to charge for premium services. Limit over-spending and manage enterprise custom invoicing.</p>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="API Monthly Limit ($)">
                              <input
                                type="number"
                                step="0.01"
                                // currency-fixed: USD (platform quota)
                                value={(formState.apiQuotaMonthlyLimitCents / 100).toFixed(2)}
                                // currency-fixed: USD (platform quota)
                                onChange={(e) => setFormState(prev => ({ ...prev, apiQuotaMonthlyLimitCents: Math.round(Number(e.target.value || 0) * 100) }))}
                                className="input-field w-full h-11 bg-[var(--ink)] border border-[var(--line)] rounded-xl px-4 text-xs font-mono font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                              />
                            </Labelled>
                            <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider leading-relaxed">Auto-caps programmatic use</p>
                          </div>

                          <div>
                            <div className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5">
                              Estimated Monthly Bill
                            </div>
                            <div className="w-full h-11 bg-[var(--surface)] border border-[var(--line)] rounded-xl px-4 text-xs font-mono font-bold text-[var(--muted)] flex items-center">
                              ${planFor(formState.plan).monthlyUsd > 0 ? `${planFor(formState.plan).monthlyUsd}.00 / mo` : '0.00 (Free)'}
                            </div>
                            <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider leading-relaxed">Based on designated plan model</p>
                          </div>
                        </div>

                        <div className="p-4 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                          <h3 className="text-xs font-black text-[var(--text)] uppercase tracking-widest mb-1.5">Monetization Deployment Strategy</h3>
                          <p className="text-xs text-[var(--muted)] leading-relaxed uppercase tracking-wide">
                            {BRAND_NAME} is fully structured to receive custom payment processors (e.g. Stripe Customer Portal). This admin system already manages and updates plans, quotas, and limits. By connecting a Stripe webhook, you will be able to process subscriptions and charge client cards directly, with this UI serving as your operational control tower.
                          </p>
                        </div>
                      </div>
                    )}

                    {/* TAB 5: Pricing Multipliers & Cust Key Charges */}
                    {activeFormTab === 'rates' && (
                      <div className="space-y-4 text-left">
                        <div className="p-4 bg-[var(--pos)]/10 rounded-xl border border-[var(--pos)]/30/30 flex items-center gap-3">
                          <Cpu aria-hidden="true" size={16} className="text-[var(--pos)] animate-pulse" />
                          <div>
                            <p className="text-xs font-black text-[var(--text)]">Dynamic Pricing Multipliers & Private Key Surcharges</p>
                            <p className="text-xs text-[var(--muted)] leading-relaxed">Provide granular overrides for this specific workspace. You can scale charging metrics from zero to premium amounts dynamically.</p>
                          </div>
                        </div>

                        {/* Bypass Switch */}
                        <div className="p-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl flex items-center justify-between">
                          <div>
                            <p className="text-xs font-black text-[var(--text)] uppercase tracking-tight">Bypass All Billing & Caps</p>
                            <p className="text-xs text-[var(--muted)] uppercase font-black tracking-wider mt-0.5">Gives unmetered free operations, bypassing freeze limits completely</p>
                          </div>
                          <label htmlFor={`${formId}-workspace-bypass`} className="relative inline-flex items-center cursor-pointer">
                            <input
                              id={`${formId}-workspace-bypass`}
                              aria-label="Bypass all billing and caps"
                              type="checkbox"
                              checked={formState.bypassBilling}
                              onChange={(e) => setFormState(prev => ({ ...prev, bypassBilling: e.target.checked }))}
                              className="sr-only peer"
                            />
                            <div className="w-11 h-6 bg-[var(--elevated)] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-[var(--surface)] after:border-[var(--line)] after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--brass)] bg-[var(--elevated)]"></div>
                          </label>
                        </div>

                        {/* Cost Multipliers */}
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="Compute Credit Cost Multiplier">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                max="10"
                                value={formState.creditCostMultiplier}
                                onChange={(e) => setFormState(prev => ({ ...prev, creditCostMultiplier: Number(e.target.value || 0) }))}
                                className="input-field w-full h-11 bg-[var(--ink)] border border-[var(--line)] rounded-xl px-4 text-xs font-mono font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                              />
                            </Labelled>
                            <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider leading-relaxed">
                              0.00 = Free, 1.0 = Base, 2.0 = Double cost
                            </p>
                          </div>

                          <div>
                            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="Platform Spend Multiplier (Cents)">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                max="10"
                                value={formState.quotaCentsMultiplier}
                                onChange={(e) => setFormState(prev => ({ ...prev, quotaCentsMultiplier: Number(e.target.value || 0) }))}
                                className="input-field w-full h-11 bg-[var(--ink)] border border-[var(--line)] rounded-xl px-4 text-xs font-mono font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                              />
                            </Labelled>
                            <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider leading-relaxed">
                              0.00 = Free spend, 1.0 = Base multiplier
                            </p>
                          </div>
                        </div>

                        {/* Custom Key Parameters */}
                        <div className="p-4 bg-[var(--ink)] rounded-xl border border-[var(--line)] space-y-4">
                          <h3 className="text-xs font-black text-[var(--text)] uppercase tracking-widest">Self-Funded API Key Rates</h3>
                          <p className="text-xs text-[var(--muted)] leading-normal uppercase tracking-wider font-extrabold">
                            Specify billing charges if this account provides their private Gemini key:
                          </p>

                          <div className="grid grid-cols-2 gap-4">
                            <div>
                              <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="Overhead Credits Per Query">
                                <input
                                  type="number"
                                  min="0"
                                  value={formState.customKeyCreditCharge}
                                  onChange={(e) => setFormState(prev => ({ ...prev, customKeyCreditCharge: Number(e.target.value || 0) }))}
                                  className="input-field w-full h-10 bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 text-xs font-mono font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                                />
                              </Labelled>
                              <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider">
                                Credits (default is 10)
                              </p>
                            </div>

                            <div>
                              <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label="Overhead Cents Per Query">
                                <input
                                  type="number"
                                  min="0"
                                  value={formState.customKeyCentsCharge}
                                  onChange={(e) => setFormState(prev => ({ ...prev, customKeyCentsCharge: Number(e.target.value || 0) }))}
                                  className="input-field w-full h-10 bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 text-xs font-mono font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                                />
                              </Labelled>
                              <p className="text-xs text-[var(--muted)] mt-1 uppercase font-bold tracking-wider">
                                Platform cents (default is 0)
                              </p>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="flex gap-3 pt-4 border-t border-[var(--line)]">
                      <button
                        type="button"
                        onClick={requestClose}
                        className="flex-1 h-12 bg-[var(--surface)] hover:bg-[var(--elevated)] text-[var(--text)] rounded-xl font-bold text-xs uppercase tracking-wider transition-all"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingWorkspace}
                        className="flex-1 h-12 bg-[var(--surface)] text-[var(--on-brass)] hover:bg-[var(--brass)] rounded-xl font-bold text-xs uppercase tracking-widest transition-all shadow-md flex items-center justify-center gap-2"
                       aria-label="Save administrative override">
                        {savingWorkspace ? (
                          <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                        ) : (
                          'Save administrative override'
                        )}
                      </button>
                    </div>
                  </form>
                </motion.div>
              </div>
            )}
          </AnimatePresence>);
}
