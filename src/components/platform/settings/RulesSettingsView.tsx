import { TanStackDataGrid } from '../../ui/TanStackDataGrid';
import { formatCurrency } from '../../../lib/utils';
import { SlidersHorizontal, Plus, Play, Trash2, Copy, CheckCircle2, AlertCircle, Filter, Tag, RotateCw, Search, Eye, Check, X, Sparkles } from 'lucide-react';
import InlineEdit from '../../ui/InlineEdit';
import { Labelled } from '../../ui/Labelled';
import { EmptyState } from '../../ui/EmptyState';
import { RuleRecordAlone } from './RuleRecordAlone';
import type { RulesSettingsModel } from './RulesSettings';
import { inBackground } from '../../../lib/inBackground';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { baseAbsoluteTotal } from '../../../lib/txFilters';

export function RulesSettingsView({ formError, draftActionPreview, formTargetAccountId, setFormTargetAccountId, formBankAccountId, setFormBankAccountId, formTransactionKind, setFormTransactionKind, chartAccounts, bankAccounts, applyError, canEditRules, disabledGroups, groupError, handleToggleGroup, handleRenameGroup, setRulePriority, setRuleText, ruleNames, matchTexts, isUpdatingGroup, formPriority, setFormPriority, withOccurrenceKeys, formId, currentRole, canBuildRules, autoRules, selectedGroup, setSelectedGroup, searchQuery, setSearchQuery, isCreatingRule, closeRuleModal, overlay2DialogProps, overlay2TitleId, editingRule, aiSentence, setAiSentence, isGeneratingAiRule, aiError, aiPreview, setAiPreview, dryRunResult, isTestingRule, setIsTestingRule, overlay1DialogProps, overlay1TitleId, isApplyingExisting, applySuccessMessage, setApplySuccessMessage, formName, setFormName, formGroup, setFormGroup, formDescContains, setFormDescContains, formVendor, setFormVendor, formCategory, setFormCategory, formAmountThreshold, setFormAmountThreshold, formTargetCategory, setFormTargetCategory, formTargetClass, setFormTargetClass, formTargetLocation, setFormTargetLocation, formAddTags, setFormAddTags, formFlagForReview, setFormFlagForReview, formStopOnMatch, setFormStopOnMatch, singleRuleTestResult, groups, filteredRules, handleToggleActive, handleDeleteRule, handleDuplicateRule, openCreateModal, openEditModal, handleSaveRule, handleTestSingleRule, handleGenerateAiRule, handleSaveAiRule, handleRunDryRun, handleApplyToExisting }: RulesSettingsModel) {
  const bookCurrency = useBookCurrency();
  return (
    <div className="space-y-6 max-w-6xl mx-auto p-4 sm:p-6" id="rules-settings-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--line)] pb-5">
        <div>
          <h2 className="text-xl font-bold text-[var(--text)] flex items-center gap-2">
            <SlidersHorizontal aria-hidden="true" className="w-5 h-5 text-[var(--text)]" />
            Rules & Automation Engine
          </h2>
          <p className="text-sm text-[var(--muted)] dark:text-[var(--faint)] mt-1">
            Automate categorization, tagging, classification, and validation across all past and future transactions.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleRunDryRun}
            className="px-3.5 py-2 text-xs font-semibold bg-[var(--surface)] hover:bg-[var(--elevated)] text-[var(--text)] rounded-lg flex items-center gap-1.5 transition-colors border border-[var(--line)]"
            id="test-all-rules-btn"
          >
            <Play aria-hidden="true" className="w-3.5 h-3.5 text-[var(--text)]" />
            Test Against Ledger
          </button>
          <button
            disabled={!canEditRules}
            onClick={openCreateModal}
            className="px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-lg flex items-center gap-1.5 shadow-sm transition-colors"
            id="create-new-rule-btn"
          >
            <Plus aria-hidden="true" className="w-3.5 h-3.5" />
            Create Rule
          </button>
        </div>
      </div>

      {/* Describe a Rule (AI Rule Builder) */}
      <div className="bg-[var(--surface)] text-[var(--text)] p-4 rounded-xl shadow-xs border border-[var(--line)]">
        <div className="flex items-center gap-2 mb-2">
          <Sparkles aria-hidden="true" className="w-4 h-4 text-[var(--warn)]" />
          <h3 className="text-sm font-semibold text-[var(--text)]">Describe a Rule in Plain English</h3>
        </div>
        <p className="text-xs text-[var(--faint)] mb-3">
          Type what you want to automate (e.g. &quot;Categorize any transaction containing AWS as Software & IT, and tag as Infrastructure&quot;).
        </p>
        <div className="flex flex-col sm:flex-row items-center gap-2">
          {canBuildRules ? (
            <>
              <input aria-label="Describe the rule to create"
                type="text"
                value={aiSentence}
                onChange={(e) => setAiSentence(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') inBackground(handleGenerateAiRule()); }}
                placeholder="e.g. Set category to Marketing when vendor is Google Ads and amount is over $100..."
                className="input-field flex-1 w-full bg-[var(--surface)]/80 border border-[var(--line)] rounded-lg px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:outline-hidden focus:border-[var(--warn-line)]"
              />
              <button
                onClick={handleGenerateAiRule}
                disabled={isGeneratingAiRule || !aiSentence.trim()}
                className="w-full sm:w-auto px-4 py-2 text-xs font-semibold bg-[var(--warn)] hover:bg-[var(--warn-soft)] text-[var(--text)] rounded-lg transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {isGeneratingAiRule ? <RotateCw aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> : <Sparkles aria-hidden="true" className="w-3.5 h-3.5" />}
                Generate Rule
              </button>
            </>
          ) : (
            <div className="flex-1 text-xs text-[var(--warn)] bg-[var(--surface)]/40 p-2.5 rounded-lg border border-[var(--warn-line)]/20 flex items-center gap-2">
              <AlertCircle aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--warn)]" />
              <span>AI Rule Builder is restricted to Owners and Accountants. Your current role is {currentRole}.</span>
            </div>
          )}
        </div>

        {aiError && (
          <div className="mt-3 p-2.5 bg-[var(--neg)]/50 border border-[var(--neg)]/30/50 rounded-md text-[var(--neg)] text-xs flex items-center gap-2">
            <AlertCircle aria-hidden="true" className="w-4 h-4 text-[var(--neg)] shrink-0" />
            <span>{aiError}</span>
          </div>
        )}

        {aiPreview && (
          <div className="mt-4 p-4 bg-[var(--surface)]/90 border border-[var(--line)] rounded-lg text-xs space-y-3">
            <div className="flex items-center justify-between border-b border-[var(--line)] pb-2">
              <span className="font-semibold text-[var(--warn)]">AI Proposed Rule</span>
              <span className="text-[var(--faint)]">
                Dry Run Match: <strong className="text-[var(--text)]" id="dryrun-summary-total-matched">{aiPreview.affectedCount}</strong> transaction(s) matched on ledger (dryRun.summary.totalMatched)
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[var(--faint)] bg-[var(--surface)]/60 p-3 rounded-md">
              <div>
                <strong className="text-[var(--faint)] block text-xs uppercase">Rule Name</strong>
                <span className="text-[var(--text)] font-medium">{aiPreview.rule.name}</span>
              </div>
              <div>
                <strong className="text-[var(--faint)] block text-xs uppercase">Condition</strong>
                <span>
                  {aiPreview.rule.condition.vendor && `Vendor: ${aiPreview.rule.condition.vendor} `}
                  {aiPreview.rule.condition.descriptionContains && `Contains: "${aiPreview.rule.condition.descriptionContains}" `}
                  {aiPreview.rule.condition.amountThreshold && `> ${aiPreview.rule.condition.amountThreshold}`}
                </span>
              </div>
              <div>
                <strong className="text-[var(--faint)] block text-xs uppercase">Action Target Category</strong>
                <span className="text-[var(--pos)]">{aiPreview.rule.action.targetCategory || 'None'}</span>
              </div>
              <div>
                <strong className="text-[var(--faint)] block text-xs uppercase">Action Tags</strong>
                <span className="text-[var(--warn)]">{aiPreview.rule.action.addTags?.join(', ') || 'None'}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setAiPreview(null)}
                className="px-3 py-1.5 bg-[var(--surface)] hover:bg-[var(--surface)] text-[var(--faint)] rounded-md text-xs"
              >
                Discard
              </button>
              <button
                onClick={() => {
                  openEditModal(aiPreview.rule);
                  setAiPreview(null);
                }}
                className="px-3 py-1.5 bg-[var(--surface)] hover:bg-[var(--surface)] text-[var(--faint)] rounded-md text-xs"
              >
                Edit
              </button>
              <button
                onClick={() => handleSaveAiRule(false)}
                className="px-3 py-1.5 bg-[var(--contrast-bg)] hover:bg-[var(--line)] text-[var(--text)] rounded-md text-xs font-medium"
              >
                Save (as Inactive)
              </button>
              <button
                onClick={() => handleSaveAiRule(true)}
                className="px-3.5 py-1.5 bg-[var(--warn)] hover:bg-[var(--warn-soft)] text-[var(--text)] rounded-md text-xs font-semibold"
              >
                Save & Activate
              </button>
            </div>
          </div>
        )}
      </div>

      {applySuccessMessage && (
        <div className="p-4 bg-[var(--pos)]/10 border border-[var(--pos)]/30 rounded-lg text-[var(--pos)] text-sm flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 aria-hidden="true" className="w-4 h-4 text-[var(--pos)]" />
            <span>{applySuccessMessage}</span>
          </div>
          <button onClick={() => setApplySuccessMessage(null)} aria-label="Dismiss rule results" className="text-[var(--pos)] hover:text-[var(--pos)]">
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Group & Search Toolbar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-[var(--surface)] p-3 rounded-lg border border-[var(--line)]">
        <div className="flex items-center gap-2 w-full sm:w-auto overflow-x-auto pb-1 sm:pb-0">
          <button
            onClick={() => setSelectedGroup(null)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
              selectedGroup === null
                ? 'bg-[var(--panel)] text-[var(--text)] shadow-xs border border-[var(--line)]'
                : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            All Rules ({autoRules.length})
          </button>
          {groups.map(group => (
            <button
              key={group}
              onClick={() => setSelectedGroup(group)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                selectedGroup === group
                  ? 'bg-[var(--panel)] text-[var(--text)] shadow-xs border border-[var(--line)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              {group}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search aria-hidden="true" className="w-3.5 h-3.5 absolute start-3 top-2.5 text-[var(--faint)]" />
          <input aria-label="Search rules"
            type="text"
            placeholder="Search rules..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="input-field w-full ps-8 pe-3 py-1.5 text-xs border border-[var(--line)] rounded-md bg-[var(--panel)] focus:outline-hidden focus:ring-1 focus:ring-[var(--line)]"
          />
        </div>
      </div>

      <section aria-label="Rule groups" className="space-y-2">
        <p className="text-xs text-[var(--muted)]">Group off pauses its rules without changing their individual switches. Lower priority runs first, including across groups. This preview uses the transactions loaded in this workspace.</p>
        {groupError && <p role="alert" className="text-sm text-[var(--neg)]">{groupError}</p>}
        <div className="flex flex-wrap gap-3">
          {groups.map(group => (
            <div key={group} className="flex items-center gap-2 min-w-0 max-w-full rounded-lg border border-[var(--line)] px-3">
              <InlineEdit label={`Name of group ${group}`} value={group} canEdit={canEditRules && !isUpdatingGroup}
                suggestions={groups} onSave={next => handleRenameGroup(group, next)} className="min-h-11 break-all" inputClassName="min-h-11"
                validate={next => String(next).trim().length > 0 && String(next).trim().length <= 120 ? null : 'Enter a group name of 1–120 characters.'} />
              <button type="button" aria-label={`${disabledGroups.has(group) ? 'Off' : 'On'} — Enable group ${group}`} aria-pressed={!disabledGroups.has(group)}
                disabled={!canEditRules || isUpdatingGroup} onClick={() => void handleToggleGroup(group)}
                className="option-state min-h-11 min-w-11 px-3 text-xs border-s border-[var(--line)] disabled:opacity-50">
                {disabledGroups.has(group) ? 'Off' : 'On'}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Rules Table */}
      {filteredRules.length === 0 ? (
        <EmptyState
          title={autoRules.length === 0 ? 'No automation rules yet' : 'No rules match the search'}
          description="A rule matches incoming bank lines on your words and files them — assigns the account, the contact and the labels — so the bank feed needs less handling."
          actionLabel={autoRules.length === 0 && canEditRules ? 'Add your first rule' : undefined}
          onAction={autoRules.length === 0 && canEditRules ? openCreateModal : undefined}
        />
      ) : (
        <div role="region" aria-label="Automation rules table" tabIndex={0} className="bg-[var(--panel)] border border-[var(--line)] rounded-lg overflow-x-auto shadow-xs">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
          <TanStackDataGrid
caption={"Automation rules"}
data={filteredRules.map((rule) => { const isActive = rule.isActive !== false;
return { rule, isActive }; })}
getRowId={({ rule }) => rule.id}
columnScope="rules"
columnLabel={"Automation rules"}
rowHeaderColumn="rule-name-group"
hidePaginationOnSinglePage
enableGlobalFilter={false}
getRowProps={({ isActive }) => ({ className: `hover:bg-[var(--surface)]/80 transition-colors ${!isActive ? 'opacity-50' : ''}` })}
columns={[
{ id: 'active', header: "Active", accessorFn: ({ rule }) => rule.isActive, cell: ({ row: { original: { rule, isActive } } }) => (<input aria-label={`Enable rule ${rule.name}`}
                        type="checkbox"
                        checked={isActive}
                        disabled={!canEditRules}
                        onChange={() => handleToggleActive(rule.id)}
                        className="rounded-sm border-[var(--line)] text-[var(--text)] focus:ring-[var(--line)] h-4 w-4 cursor-pointer"
                      />) },
{ id: 'rule-name-group', header: "Rule Name & Group", accessorFn: ({ rule }) => rule.name, cell: ({ row: { original: { rule } } }) => (<><div className="font-medium text-[var(--text)]"><InlineEdit label={`Name of rule ${rule.name || rule.id}`} value={rule.name || ''} display={rule.name || rule.id} canEdit={canEditRules} suggestions={ruleNames} className="min-h-11" inputClassName="min-h-11" validate={next => String(next).trim() ? null : 'Give the rule a name.'} onSave={next => setRuleText(rule.id, 'name', String(next))} /></div>
                      <div className="text-xs text-[var(--muted)] flex items-center gap-2 mt-0.5">
                        <span className="bg-[var(--surface)] px-1.5 py-0.5 rounded-sm border border-[var(--line)]">
                          {rule.groupName || 'General'}
                        </span>
                        <InlineEdit label={`Priority of ${rule.name || rule.id}`} value={rule.priority ?? 100} kind="number"
                          display={`Priority #${rule.priority ?? 100}`} canEdit={canEditRules} className="min-h-11" inputClassName="min-h-11"
                          validate={next => Number.isSafeInteger(Number(next)) ? null : 'Enter a whole-number priority.'}
                          onSave={next => setRulePriority(rule.id, Number(next))} />
                        {disabledGroups.has(rule.groupName || 'General') && <span>Group paused</span>}
                        {rule.stopProcessingOnMatch && (
                          <span className="text-[var(--warn)] bg-[var(--warn-soft)] px-1.5 py-0.5 rounded-sm">Stop on match</span>
                        )}
                      </div></>) },
{ id: 'when-transaction-matches', header: "When Transaction Matches", enableSorting: false, cell: ({ row: { original: { rule } } }) => (<>{rule.condition.descriptionContains && (
                        <div>Desc contains: <InlineEdit label={`Text rule ${rule.name || rule.id} matches`} value={rule.condition.descriptionContains}
                          display={<span className="font-semibold text-[var(--text)]">"{rule.condition.descriptionContains}"</span>} canEdit={canEditRules}
                          suggestions={matchTexts} className="min-h-11" inputClassName="min-h-11"
                          onSave={next => setRuleText(rule.id, 'descriptionContains', String(next))} /></div>
                      )}
                      {rule.condition.vendor && (
                        <div>Vendor: <span className="font-semibold text-[var(--text)]">"{rule.condition.vendor}"</span></div>
                      )}
                      {rule.condition.category && (
                        <div>Category: <span className="font-semibold text-[var(--text)]">{rule.condition.category}</span></div>
                      )}
                      {rule.condition.amountThreshold && (
                        <div>Amount &ge; <span className="font-semibold text-[var(--text)]">{rule.condition.amountThreshold}</span></div>
                      )}</>) },
{ id: 'actions-applied', header: "Actions Applied", enableSorting: false, cell: ({ row: { original: { rule } } }) => (<>{rule.action.targetAccountId && <div>Counterparty: {chartAccounts.find(account => account.id === rule.action.targetAccountId)?.name || 'Account no longer available'}</div>}
                      {rule.action.targetTransactionKind && <div>Classification: {rule.action.targetTransactionKind}</div>}
                      {rule.action.targetCategory && (
                        <div className="flex items-center gap-1">
                          <span className="text-[var(--muted)]">Categorize:</span>
                          <span className="font-medium text-[var(--text)] bg-[var(--surface)] px-1.5 py-0.2 rounded-sm border border-[var(--line)]">
                            {rule.action.targetCategory}
                          </span>
                        </div>
                      )}
                      {rule.action.targetClass && (
                        <div className="flex items-center gap-1">
                          <span className="text-[var(--muted)]">Class:</span>
                          <span className="font-medium text-[var(--text)]">{rule.action.targetClass}</span>
                        </div>
                      )}
                      {rule.action.targetLocation && (
                        <div className="flex items-center gap-1">
                          <span className="text-[var(--muted)]">Location:</span>
                          <span className="font-medium text-[var(--text)]">{rule.action.targetLocation}</span>
                        </div>
                      )}
                      {rule.action.addTags && rule.action.addTags.length > 0 && (
                        <div className="flex items-center gap-1">
                          <Tag aria-hidden="true" className="w-3 h-3 text-[var(--faint)]" />
                          <span>{rule.action.addTags.join(', ')}</span>
                        </div>
                      )}
                      {rule.action.flagForReview && (
                        <div className="text-[var(--warn)] font-medium">Flag for review</div>
                      )}
                      <RuleRecordAlone rule={rule} /></>) },
{ id: 'hits', header: "Hits", enableSorting: false, cell: ({ row: { original: { rule } } }) => (<span className="inline-block px-2 py-0.5 text-xs font-semibold bg-[var(--surface)] text-[var(--text)] rounded-full">
                        {rule.hitCount || 0}
                      </span>) },
{ id: 'actions', header: "Actions", enableSorting: false, cell: ({ row: { original: { rule } } }) => (<div className="text-end tabular-nums">{<><button
                        disabled={!canEditRules}
                          onClick={() => openEditModal(rule)}
                        className="p-1.5 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] rounded-md transition-colors"
                        title="Edit Rule"
                        aria-label={`Edit rule ${rule.name}`}
                      >
                        <Eye aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                      <button
                        disabled={!canEditRules}
                          onClick={() => handleDuplicateRule(rule)}
                        className="p-1.5 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] rounded-md transition-colors"
                        title="Duplicate Rule"
                        aria-label={`Duplicate rule ${rule.name}`}
                      >
                        <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                      <button
                        disabled={!canEditRules}
                          onClick={() => handleDeleteRule(rule.id)}
                        className="p-1.5 text-[var(--neg)] hover:text-[var(--neg)] hover:bg-[var(--neg)]/10 rounded-md transition-colors"
                        title="Delete Rule"
                        aria-label={`Delete rule ${rule.name}`}
                      >
                        <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                      </button></>}</div>) }
]}
/>
        </div>
      )}

      {/* Dry Run / Test Results Modal */}
      {isTestingRule && dryRunResult && (
        <div {...overlay1DialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--panel)] rounded-xl shadow-xl max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden border border-[var(--line)]">
            <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
              <div>
                <h3 id={overlay1TitleId} className="text-base font-bold text-[var(--text)] flex items-center gap-2">
                  <Play aria-hidden="true" className="w-4 h-4 text-[var(--pos)]" />
                  Ledger Rules Dry-Run Simulation
                </h3>
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  Scanned {dryRunResult.summary.totalScanned} transactions. Found {dryRunResult.summary.totalMatched} matches ready to update.
                </p>
              </div>
              <button onClick={() => setIsTestingRule(false)} aria-label="Close rule test results" className="p-1.5 text-[var(--faint)] hover:text-[var(--text)] rounded-md">
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {applyError && <p role="alert" className="text-sm text-[var(--neg)]">{applyError}</p>}
              {dryRunResult.errors.map(error => <p role="alert" key={JSON.stringify([error.transactionId, error.ruleId])} className="text-sm text-[var(--neg)]">Entry {error.transactionId}: {error.message}</p>)}
              {dryRunResult.matches.length === 0 ? (
                <div className="text-center py-10 text-[var(--muted)] text-xs">
                  No existing transactions matched any active rule conditions.
                </div>
              ) : (
                <div className="divide-y divide-[var(--line)] border border-[var(--line)] rounded-lg overflow-hidden">
                  {dryRunResult.matches.slice(0, 50).map(match => (
                    <div key={JSON.stringify([match.transactionId, match.matchedRule.id])} className="p-3 bg-[var(--panel)] text-xs hover:bg-[var(--surface)] flex items-start justify-between gap-4">
                      <div>
                        <div className="font-semibold text-[var(--text)]">
                          {match.txOriginal.date} — {match.txOriginal.description} ({formatCurrency(baseAbsoluteTotal(match.txOriginal, bookCurrency), bookCurrency)})
                        </div>
                        <div className="text-xs text-[var(--muted)] mt-0.5">
                          Matched rule: <span className="font-medium text-[var(--text)]">"{match.matchedRule.name || match.matchedRule.id}"</span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {withOccurrenceKeys(match.changes, change => change).map(({ item: c, key }) => (
                            <span key={key} className="bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/30 px-1.5 py-0.5 rounded-sm text-xs font-medium">
                              {c}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="text-right text-xs text-[var(--faint)]">
                        TX ID: {match.transactionId.slice(0, 8)}...
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 border-t border-[var(--line)] bg-[var(--surface)] flex items-center justify-between">
              <button
                onClick={() => setIsTestingRule(false)}
                className="px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors"
              >
                Close Preview
              </button>
              <button
                onClick={handleApplyToExisting}
                disabled={!canEditRules || isApplyingExisting || dryRunResult.errors.length > 0 || dryRunResult.matches.length === 0}
                className="px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--text)] rounded-lg flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-50"
              >
                {isApplyingExisting ? (
                  <>
                    <RotateCw aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />
                    Applying Rules...
                  </>
                ) : (
                  <>
                    <Check aria-hidden="true" className="w-3.5 h-3.5" />
                    Apply {dryRunResult.matches.length} Updates to Ledger
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Rule Modal */}
      {isCreatingRule && (
        <div {...overlay2DialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--panel)] rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-[var(--line)]">
            <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
              <h3 id={overlay2TitleId} className="text-base font-bold text-[var(--text)]">
                {editingRule ? 'Edit Automation Rule' : 'Create Automation Rule'}
              </h3>
              <button onClick={closeRuleModal} aria-label="Close rule editor" className="p-1.5 text-[var(--faint)] hover:text-[var(--text)] rounded-md">
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {formError && <p role="alert" className="text-[var(--neg)]">{formError}</p>}
              {draftActionPreview && <div aria-label="Draft action preview">
                {draftActionPreview.errors.map(error => <p role="alert" className="text-[var(--neg)]" key={error.transactionId}>{error.transactionId}: {error.message}</p>)}
                {draftActionPreview.matches.map(match => <p key={match.transactionId}>{match.txOriginal.description}: {match.changes.join('; ')}</p>)}
              </div>}
              {/* Basic Info */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Rule Name">
                    <input
                      type="text"
                      placeholder="e.g. AWS Cloud Services"
                      value={formName}
                      onChange={e => setFormName(e.target.value)}
                      className="input-field w-full p-2 border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                    />
                  </Labelled>
                </div>
                <div>
                  <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label="Rule Group">
                    <input
                      type="text"
                      placeholder="General / SaaS / Vendors"
                      list={`${formId}-groups`}
                      value={formGroup}
                      onChange={e => setFormGroup(e.target.value)}
                      className="input-field w-full p-2 border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                    />
                  </Labelled>
                </div>
              </div>

              <datalist id={`${formId}-groups`}>{groups.map(group => <option key={group} value={group} />)}</datalist>
              <Labelled label="Priority (lower runs first)">
                <input type="number" value={formPriority} step="1" className="input-field min-h-11 w-full p-2 border border-[var(--line)] rounded-md"
                  onChange={event => setFormPriority(event.target.value)} />
              </Labelled>

              {/* Conditions */}
              <div className="p-3 bg-[var(--surface)] rounded-lg border border-[var(--line)] space-y-3">
                <div className="font-bold text-[var(--text)] flex items-center gap-1.5">
                  <Filter aria-hidden="true" className="w-3.5 h-3.5 text-[var(--muted)]" />
                  IF Transaction Matches (Conditions)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <Labelled labelClassName="block text-[var(--muted)] mb-1" label="Description contains">
                      <input
                        type="text"
                        placeholder="e.g. AMZN, GSUITE, UBER"
                        value={formDescContains}
                        onChange={e => setFormDescContains(e.target.value)}
                        className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                      />
                    </Labelled>
                  </div>
                  <div>
                    <Labelled labelClassName="block text-[var(--muted)] mb-1" label="Vendor / Payee">
                      <input
                        type="text"
                        placeholder="e.g. Amazon Web Services"
                        value={formVendor}
                        onChange={e => setFormVendor(e.target.value)}
                        className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                      />
                    </Labelled>
                  </div>
                  <div>
                    <Labelled labelClassName="block text-[var(--muted)] mb-1" label="Current Category / Account">
                      <input
                        type="text"
                        placeholder="e.g. Uncategorized"
                        value={formCategory}
                        onChange={e => setFormCategory(e.target.value)}
                        className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                      />
                    </Labelled>
                  </div>
                  <div>
                    <Labelled labelClassName="block text-[var(--muted)] mb-1" label="Amount &ge; ($ threshold)">
                      <input
                        type="number"
                        placeholder="e.g. 500"
                        value={formAmountThreshold}
                        onChange={e => setFormAmountThreshold(e.target.value)}
                        className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                      />
                    </Labelled>
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="p-3 bg-[var(--surface)] rounded-lg border border-[var(--line)] space-y-3">
                <div className="font-bold text-[var(--text)] flex items-center gap-1.5">
                  <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5 text-[var(--muted)]" />
                  THEN Apply Actions
                </div>
                <p className="text-xs text-[var(--muted)]">Account/type actions preserve the bank side and amounts. Use a separate rule and apply its group separately from tagging. Only standalone two-line entries without tax or splits are supported.</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Labelled label="Counterparty account (existing chart)">
                    <select className="input-field min-h-11 w-full min-w-0 border border-[var(--line)] rounded-md p-2" value={formTargetAccountId} onChange={event => setFormTargetAccountId(event.target.value)}>
                      <option value="">Keep current account</option>
                      {chartAccounts.map(account => <option key={account.id} value={account.id}>{account.code} — {account.name}</option>)}
                    </select>
                  </Labelled>
                  <Labelled label="Bank account to preserve">
                    <select className="input-field min-h-11 w-full min-w-0 border border-[var(--line)] rounded-md p-2" value={formBankAccountId} onChange={event => setFormBankAccountId(event.target.value)}>
                      <option value="">Detect the only bank/cash line</option>
                      {bankAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                    </select>
                  </Labelled>
                  <Labelled label="Expense / transfer classification">
                    <select className="input-field min-h-11 w-full min-w-0 border border-[var(--line)] rounded-md p-2" value={formTransactionKind} onChange={event => setFormTransactionKind(event.target.value as '' | 'expense' | 'transfer')}>
                      <option value="">Follow the selected account</option><option value="expense">Expense (expense/COGS account)</option><option value="transfer">Transfer (bank/cash account)</option>
                    </select>
                  </Labelled>
                  <div>
                    <Labelled labelClassName="block text-[var(--muted)] mb-1" label="Assign Category">
                      <input
                        type="text"
                        placeholder="e.g. Software & Subscriptions"
                        value={formTargetCategory}
                        onChange={e => setFormTargetCategory(e.target.value)}
                        className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                      />
                    </Labelled>
                  </div>
                  <div>
                    <Labelled labelClassName="block text-[var(--muted)] mb-1" label="Add Tags (comma-separated)">
                      <input
                        type="text"
                        placeholder="e.g. saas, dev-tools, recurring"
                        value={formAddTags}
                        onChange={e => setFormAddTags(e.target.value)}
                        className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                      />
                    </Labelled>
                  </div>
                  <div>
                    <Labelled labelClassName="block text-[var(--muted)] mb-1" label="Assign Class Dimension">
                      <input
                        type="text"
                        placeholder="e.g. Engineering, Sales, Ops"
                        value={formTargetClass}
                        onChange={e => setFormTargetClass(e.target.value)}
                        className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                      />
                    </Labelled>
                  </div>
                  <div>
                    <Labelled labelClassName="block text-[var(--muted)] mb-1" label="Assign Location Dimension">
                      <input
                        type="text"
                        placeholder="e.g. HQ - New York"
                        value={formTargetLocation}
                        onChange={e => setFormTargetLocation(e.target.value)}
                        className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-md focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                      />
                    </Labelled>
                  </div>
                </div>

                <div className="pt-2 flex flex-wrap items-center gap-4">
                  <label htmlFor={`${formId}-review`} className="flex items-center gap-2 cursor-pointer">
                    <input
                      id={`${formId}-review`}
                      type="checkbox"
                      checked={formFlagForReview}
                      onChange={e => setFormFlagForReview(e.target.checked)}
                      className="rounded-sm border-[var(--line)] text-[var(--text)] focus:ring-[var(--line)] h-4 w-4"
                    />
                    <span className="text-[var(--text)]">Flag for manual review</span>
                  </label>
                  <label htmlFor={`${formId}-stop`} className="flex items-center gap-2 cursor-pointer">
                    <input
                      id={`${formId}-stop`}
                      type="checkbox"
                      checked={formStopOnMatch}
                      onChange={e => setFormStopOnMatch(e.target.checked)}
                      className="rounded-sm border-[var(--line)] text-[var(--text)] focus:ring-[var(--line)] h-4 w-4"
                    />
                    <span className="text-[var(--text)]">Stop processing lower-priority rules on match</span>
                  </label>
                </div>
              </div>

              {/* Test Rule Before Saving */}
              <div className="p-3 bg-[var(--surface)] rounded-lg border border-[var(--line)]">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--text)]">Test Rule Against Historical Ledger</span>
                  <button
                    onClick={handleTestSingleRule}
                    type="button"
                    className="px-3 py-1.5 text-xs font-semibold bg-[var(--elevated)] hover:bg-[var(--elevated)] text-[var(--text)] rounded-md transition-colors"
                  >
                    Run Test Check
                  </button>
                </div>
                {singleRuleTestResult !== null && (
                  <div className="mt-2 text-xs">
                    {singleRuleTestResult.length === 0 ? (
                      <p className="text-[var(--muted)] italic">No existing transactions match these conditions.</p>
                    ) : (
                      <div className="space-y-1">
                        <p className="text-[var(--pos)] font-semibold">
                          Matches {singleRuleTestResult.length} historical transaction{singleRuleTestResult.length > 1 ? 's' : ''}:
                        </p>
                        <div className="max-h-32 overflow-y-auto space-y-1 bg-[var(--panel)] p-2 rounded-sm border border-[var(--line)]">
                          {singleRuleTestResult.slice(0, 5).map(tx => (
                            <div key={tx.id} className="text-xs text-[var(--muted)] truncate">
                              {tx.date} — {tx.description} ({formatCurrency(baseAbsoluteTotal(tx, bookCurrency), bookCurrency)})
                            </div>
                          ))}
                          {singleRuleTestResult.length > 5 && (
                            <div className="text-xs text-[var(--faint)]">...and {singleRuleTestResult.length - 5} more</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 border-t border-[var(--line)] bg-[var(--surface)] flex items-center justify-between">
              <button
                onClick={closeRuleModal}
                className="px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-[var(--elevated)] rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                disabled={!canEditRules || isUpdatingGroup || !formPriority.trim() || !Number.isSafeInteger(Number(formPriority))}
                onClick={handleSaveRule}
                className="px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-lg flex items-center gap-1.5 shadow-sm transition-colors"
              >
                <Check aria-hidden="true" className="w-3.5 h-3.5" />
                Save Rule
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
