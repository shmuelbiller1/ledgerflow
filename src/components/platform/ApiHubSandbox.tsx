

import { Copy, RefreshCw, Database, Play } from 'lucide-react';
import { cn } from '../../lib/utils';


import { Labelled } from '../ui/Labelled';

import type { useApiHubModel } from './useApiHubModel';
import { copyWithFeedback } from '../../lib/clipboard';
import { BRAND_NAME } from '../../config/brand';
import { COMMAND_MANIFEST } from '../../lib/commands.generated';
import CommandForm from '../common/CommandForm';
export function ApiHubSandbox({ model }: { model: ReturnType<typeof useApiHubModel> }) {
 const { formId, currentWorkspace, runSandboxCommand, sandboxMethod, sandboxEndpoint, setSandboxEndpoint, sandboxCredType, setSandboxCredType, sandboxSelectedKey, setSandboxSelectedKey, sandboxResult, setSandboxResult, sandboxStatus, setSandboxStatus, sandboxLatency, setSandboxLatency, sandboxLoading, sandboxLang, setSandboxLang, fieldDesc, setFieldDesc, fieldAmountCents, setFieldAmountCents, fieldDate, setFieldDate, fieldDryRun, setFieldDryRun, fieldIdempotencyKey, setFieldIdempotencyKey, fieldCOAName, setFieldCOAName, fieldCOAType, setFieldCOAType, fieldCOACode, setFieldCOACode, fieldProjectName, setFieldProjectName, fieldProjectCode, setFieldProjectCode, fieldMatchDesc, setFieldMatchDesc, fieldAIPrompt, setFieldAIPrompt, getEndpointPath, getSandboxPayload, runSandboxRequest } = model;
 return (<div className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-in fade-in duration-300">
          <div className="lg:col-span-5 space-y-6">
            <div className="ledger-card p-6 space-y-6">
              <div className="flex items-center gap-3 border-b border-[var(--line)] pb-4">
                <div className="p-2 bg-[var(--pos)]/10 text-[var(--pos)] rounded-lg">
                  <Play aria-hidden="true" size={18} />
                </div>
                <div>
                  <h3 className="font-header font-bold text-[var(--text)]">Configure Live Request</h3>
                  <p className="text-xs text-[var(--muted)] uppercase tracking-widest font-black">Interactive Sandbox Engine</p>
                </div>
              </div>

              {/* Endpoint select dropdown */}
              <div className="space-y-2">
                <Labelled labelClassName="text-xs font-black uppercase tracking-wider text-[var(--muted)]" label="Select API Route">
                  <select
                    value={sandboxEndpoint}
                    onChange={(e) => {
                      setSandboxEndpoint(e.target.value);
                      setSandboxResult(null);
                      setSandboxStatus(null);
                      setSandboxLatency(null);
                    }}
                    className="input-field w-full bg-[var(--ink)] border border-[var(--line)] rounded-xl p-3 text-xs font-bold font-mono focus:ring-1 focus:ring-[var(--line)] focus:outline-none"
                  >
                    <option value="GET_v1_status">GET /api/v1/status (Verify Core Gateway Status)</option>
                    <option value="GET_v1_workspaces">GET /api/v1/workspaces (Query Tenant Profiles)</option>
                    <option value="GET_v1_ledger">GET /api/v1/ledger (Check Chart of Accounts)</option>
                    <option value="POST_v1_ledger">POST /api/v1/ledger (Provison COA Ledger Node)</option>
                    <option value="GET_v1_transactions">GET /api/v1/transactions (Sync Decisive Postings)</option>
                    <option disabled value="POST_v1_transactions">POST /api/v1/transactions (form unavailable)</option>
                    <option disabled value="POST_v1_transactions_bulk">POST /api/v1/transactions/bulk (form unavailable)</option>
                    <option value="GET_v1_ledger_diagnostics">GET /api/v1/ledger/diagnostics (10x Ledger Sanity Diagnostics)</option>
                    <option value="GET_v1_projects">GET /api/v1/projects (Query Active Ventures)</option>
                    <option value="POST_v1_projects">POST /api/v1/projects (Map Corporate Scenario Submodule)</option>
                    <option value="GET_v1_metrics">GET /api/v1/metrics (Retrieve Sifting KPIs)</option>
                    <option value="POST_ledger_match">POST /api/v1/ledger/match (Parallel Rule Matching)</option>
                    <option value="POST_brain_analyze">POST /api/v1/brain/analyze (Query {BRAND_NAME} AI Cognitive AI)</option>
                    <option value="POST_v1_brain_classify_batch">POST /api/v1/brain/classify-batch (10x Cognitive NLP Batch Categorizer)</option>
                    <optgroup label="Registered commands — the form comes from each command's own schema">
                      {COMMAND_MANIFEST.map(command => (
                        <option key={command.name} value={`COMMAND_${command.name}`}>
                          POST /api/v1/commands/{command.name}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </Labelled>
                <p className="text-xs text-[var(--muted)]">The transaction forms are unavailable because they cannot supply balanced journal lines. Registered command forms execute real actions, not automatic dry runs.</p>
              </div>

              {/* Credentials auth select */}
              <div role="group" aria-labelledby={`${formId}-auth`} className="space-y-3 p-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl">
                <div id={`${formId}-auth`} className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)] block">Security Authentication Identity</div>
                <div className="flex gap-2.5">
                  <button
                    onClick={() => setSandboxCredType('session')}
                    aria-pressed={sandboxCredType === 'session'}
                    className="option-state flex-1 min-h-11 px-3 py-1.5 rounded-lg text-xs font-medium uppercase tracking-wider border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--ink)] cursor-pointer text-center"
                  >
                    Active Admin JWT Session
                  </button>
                  <button
                    aria-pressed={sandboxCredType === 'key'}
                    onClick={() => setSandboxCredType('key')}
                    className="option-state flex-1 min-h-11 px-3 py-1.5 rounded-lg text-xs font-medium uppercase tracking-wider border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--ink)] cursor-pointer text-center"
                  >
                    API Bearer Key
                  </button>
                </div>

                {sandboxEndpoint === 'POST_ledger_match' && <p className="text-xs text-[var(--muted)]">Ledger matching requires a signed-in session; developer API keys are not supported on this route.</p>}
                {sandboxEndpoint === 'GET_v1_metrics' && <p role="note" className="text-xs text-[var(--warn)]">Figures come from posted entries in your book currency; one the books cannot support is null, not estimated. netOperatingCashFlowCents is net income (revenue minus expenses), not a cash-flow statement.</p>}
                {sandboxCredType === 'key' && (
                  <div className="space-y-2 pt-2">
                    <label htmlFor={`${formId}-sandbox-key`} className="text-xs font-semibold">Full API key (ID and secret)</label>
                    <input
                      id={`${formId}-sandbox-key`}
                      type="password"
                      autoComplete="off"
                      value={sandboxSelectedKey}
                      onChange={e => setSandboxSelectedKey(e.target.value)}
                      placeholder="KeyID.SecretKey"
                      className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-lg px-2.5 py-1.5 text-xs font-mono focus:outline-none"
                    />
                    <p className="text-xs text-[var(--muted)]">Paste the complete key you saved when it was created. Saved key IDs alone cannot authenticate. The key stays in this page's memory and is not included in the examples below.</p>
                  </div>
                )}
              </div>

              {/* Dynamic input blocks based on active endpoint path selection */}
              <div className="space-y-4 pt-2 border-t border-[var(--line)]">
                <h4 className="text-xs font-extrabold uppercase text-[var(--faint)] tracking-widest">Aperiodic Scope Parameters</h4>

                {/*
                  A registered command has a schema, so its fields come from that schema: required first,
                  the rest behind "More options". 24 commands would otherwise be 24 hand-built payload
                  forms that go stale the first time a command changes.
                */}
                {sandboxEndpoint.startsWith('COMMAND_') && (
                  <CommandForm
                    key={sandboxEndpoint}
                    command={sandboxEndpoint.slice('COMMAND_'.length)}
                    submitLabel="Run this command"
                    onSubmit={async input => { await runSandboxCommand(sandboxEndpoint.slice('COMMAND_'.length), input); }}
                  />
                )}

                {/* POST TRANSACTION inputs */}
                {sandboxEndpoint === 'POST_v1_transactions' && (
                  <div className="space-y-3 animate-in fade-in duration-150">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <Labelled labelClassName="text-xs font-black uppercase text-[var(--muted)]" label="Transaction Date">
                          <input
                            type="date"
                            value={fieldDate}
                            onChange={(e) => setFieldDate(e.target.value)}
                            className="input-field w-full text-xs font-semibold p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:outline-none focus:ring-1 focus:ring-[var(--line)]"
                          />
                        </Labelled>
                      </div>
                      <div className="space-y-1">
                        <Labelled labelClassName="text-xs font-black uppercase text-[var(--muted)]" label="Amount (Cents)">
                          <input
                            type="number"
                            value={fieldAmountCents}
                            onChange={(e) => setFieldAmountCents(Number.parseFloat(e.target.value) || 0)}
                            className="input-field w-full text-xs font-semibold p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:outline-none focus:ring-1 focus:ring-[var(--line)] font-mono"
                          />
                        </Labelled>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Labelled labelClassName="text-xs font-black uppercase text-[var(--muted)]" label="Transaction Narration / Description">
                        <input
                          type="text"
                          value={fieldDesc}
                          onChange={(e) => setFieldDesc(e.target.value)}
                          placeholder="e.g. AWS S3 Storage Billing Tier"
                          className="input-field w-full text-xs font-semibold p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:outline-none focus:ring-1 focus:ring-[var(--line)]"
                        />
                      </Labelled>
                    </div>

                    <div className="space-y-1.5 p-3 rounded-lg border border-[var(--line)] bg-[var(--ink)]/50">
                      <div className="flex items-center justify-between">
                        <label htmlFor={`${formId}-idempotency`} className="text-xs font-black uppercase text-[var(--muted)]">Idempotency Cryptic Key</label>
                        <button
                          onClick={() => setFieldIdempotencyKey("lf_idem_" + crypto.randomUUID())}
                          className="text-xs font-bold text-[var(--brass-text)] hover:underline bg-transparent border-0 cursor-pointer"
                        >
                          Regenerate
                        </button>
                      </div>
                      <input
                        id={`${formId}-idempotency`}
                        type="text"
                        value={fieldIdempotencyKey}
                        onChange={(e) => setFieldIdempotencyKey(e.target.value)}
                        className="input-field w-full text-xs font-mono p-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-md focus:outline-none focus:ring-1 focus:ring-[var(--line)]"
                      />
                    </div>

                    <div className="flex items-center justify-between p-1">
                      <div className="flex flex-col">
                        <span className="text-xs font-bold text-[var(--text)]">Dry-Run Mode</span>
                        <span className="text-xs text-[var(--muted)]">Validate values without storage commit.</span>
                      </div>
                      <input
                        aria-label="Dry-run mode"
                        type="checkbox"
                        checked={fieldDryRun}
                        onChange={(e) => setFieldDryRun(e.target.checked)}
                        className="w-4 h-4 rounded text-[var(--text)] focus:ring-[var(--line)]"
                      />
                    </div>
                  </div>
                )}

                {/* POST LEDGER ACCOUNT inputs */}
                {sandboxEndpoint === 'POST_v1_ledger' && (
                  <div className="space-y-3 animate-in fade-in duration-150">
                    <div className="space-y-1">
                      <Labelled labelClassName="text-xs font-black uppercase text-[var(--muted)]" label="Account Node Name">
                        <input
                          type="text"
                          value={fieldCOAName}
                          onChange={(e) => setFieldCOAName(e.target.value)}
                          className="input-field w-full text-xs font-semibold p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-none"
                        />
                      </Labelled>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <Labelled labelClassName="text-xs font-black uppercase text-[var(--muted)]" label="Account Type Class">
                          <select
                            value={fieldCOAType}
                            onChange={(e) => setFieldCOAType(e.target.value)}
                            className="input-field w-full text-xs font-semibold p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:outline-none font-sans"
                          >
                            <option value="asset">Asset (Liquid/Tangible)</option>
                            <option value="liability">Liability (Leases/Payable)</option>
                            <option value="equity">Equity (Shares/Retained)</option>
                            <option value="revenue">Revenue (Sales/Interest)</option>
                            <option value="expense">Expense (Procurement/Wages)</option>
                          </select>
                        </Labelled>
                      </div>
                      <div className="space-y-1">
                        <Labelled labelClassName="text-xs font-black uppercase text-[var(--muted)]" label="Subledger Account Code">
                          <input
                            type="text"
                            value={fieldCOACode}
                            onChange={(e) => setFieldCOACode(e.target.value)}
                            placeholder="e.g. 5230"
                            className="input-field w-full text-xs font-mono p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:outline-none focus:ring-1"
                          />
                        </Labelled>
                      </div>
                    </div>
                  </div>
                )}

                {/* POST PROJECT inputs */}
                {sandboxEndpoint === 'POST_v1_projects' && (
                  <div className="space-y-3 animate-in fade-in duration-150">
                    <p role="note" className="text-xs text-[var(--warn)]">This creates a real project. Send an Idempotency-Key header: a retry with the same key returns the first project instead of making another.</p>
                    <div className="space-y-1">
                      <Labelled labelClassName="text-xs font-black uppercase text-[var(--muted)]" label="Venture/Project Name">
                        <input
                          type="text"
                          value={fieldProjectName}
                          onChange={(e) => setFieldProjectName(e.target.value)}
                          className="input-field w-full text-xs font-semibold p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-none"
                        />
                      </Labelled>
                    </div>
                    <div className="space-y-1">
                      <Labelled labelClassName="text-xs font-black uppercase text-[var(--muted)]" label="Designation Code ID">
                        <input
                          type="text"
                          value={fieldProjectCode}
                          onChange={(e) => setFieldProjectCode(e.target.value)}
                          placeholder="INT-PHX-11"
                          className="input-field w-full text-xs font-mono p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:outline-none"
                        />
                      </Labelled>
                    </div>
                  </div>
                )}

                {/* LEDGER MATCH & BATCH CLASSIFY inputs */}
                {(sandboxEndpoint === 'POST_ledger_match' || sandboxEndpoint === 'POST_v1_brain_classify_batch') && (
                  <div className="space-y-3 animate-in fade-in duration-150">
                    <div className="space-y-1">
                      <div className="flex justify-between items-center">
                        <label htmlFor={`${formId}-descriptions`} className="text-xs font-black uppercase text-[var(--muted)]">Descriptions feedstock array (one-per-line)</label>
                        <span className={cn(
                          "text-xs font-semibold px-1.5 rounded",
                          sandboxEndpoint === 'POST_v1_brain_classify_batch' ? "bg-[var(--brass-soft)] text-[var(--brass-text)]" : "bg-[var(--pos)]/10 text-[var(--muted)]"
                        )}>
                          {sandboxEndpoint === 'POST_v1_brain_classify_batch' ? `${BRAND_NAME} AI engine` : "Bayesian matching pipeline"}
                        </span>
                      </div>
                      <textarea
                        id={`${formId}-descriptions`}
                        rows={4}
                        value={fieldMatchDesc}
                        onChange={(e) => setFieldMatchDesc(e.target.value)}
                        className="input-field w-full font-mono text-xs p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-none"
                        placeholder={sandboxEndpoint === 'POST_v1_brain_classify_batch' ? "Google Workspace Subscription\nUber Trip Ride NY\nRent Office Suite 12\nHardware Store Staples" : "Uber trip ride...\nAWS Web Services"}
                      />
                    </div>
                  </div>
                )}

                {/* BRAIN ANALYZE inputs */}
                {sandboxEndpoint === 'POST_brain_analyze' && (
                  <div className="space-y-3 animate-in fade-in duration-150">
                    <div className="space-y-1">
                      <div className="flex justify-between items-center">
                        <label htmlFor={`${formId}-prompt`} className="text-xs font-black uppercase text-[var(--muted)]">Cognitive Prompt Directive</label>
                        <span className="text-xs text-[var(--muted)] font-semibold bg-[var(--brass-soft)] px-1.5 rounded">{BRAND_NAME} AI Model</span>
                      </div>
                      <textarea
                        id={`${formId}-prompt`}
                        rows={4}
                        value={fieldAIPrompt}
                        onChange={(e) => setFieldAIPrompt(e.target.value)}
                        className="input-field w-full text-xs p-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg focus:ring-1 focus:ring-[var(--line)] focus:outline-none"
                        placeholder="Provide details..."
                      />
                    </div>
                  </div>
                )}

                {/* Static / Empty params notice */}
                {(sandboxEndpoint.startsWith('GET_') || sandboxEndpoint === 'DELETE_') && (
                  <div className="py-4 text-center border border-[var(--line)] bg-[var(--ink)]/50 rounded-lg">
                    <p className="text-xs font-medium text-[var(--muted)] italic">No request body required for this rest protocol query.</p>
                    <p className="text-xs text-[var(--muted)] mt-1 font-mono">{`Method: ${sandboxMethod(sandboxEndpoint)} | Workspace: ${currentWorkspace?.id || ''}`}</p>
                  </div>
                )}
              </div>

              {/* Fire button — a command sends through its own form above, not through this one */}
              <button
                onClick={runSandboxRequest}
                hidden={sandboxEndpoint.startsWith('COMMAND_')}
                disabled={sandboxLoading}
                className="w-full py-3.5 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] font-black uppercase tracking-wider text-xs rounded-xl hover:brightness-95 disabled:bg-[var(--muted)] transition-all flex items-center justify-center gap-2 shadow-sm cursor-pointer hover:scale-[1.01]"
               aria-label={sandboxLoading ? 'Sending API request' : 'Execute aperiodic API query'}>
                {sandboxLoading ? (
                  <>
                    <RefreshCw aria-hidden="true" className="animate-spin" size={14} />
                    Sending API request...
                  </>
                ) : (
                  <>
                    <Play aria-hidden="true" size={12} fill="currentColor" />
                    EXECUTE APERIODIC API QUERY
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="lg:col-span-12 xl:col-span-7 space-y-6">
            {/* Realtime generated code blocks side-by-side! */}
            <div className="ledger-card p-6 space-y-4">
              <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-1.5 h-1.5 rounded-full bg-[var(--surface)]"></div>
                  <h4 className="font-header font-bold text-sm text-[var(--text)]">Dynamic Client SDK Generator</h4>
                </div>
                <div className="flex bg-[var(--ink)] rounded-lg p-0.5 border border-[var(--line)] gap-1">
                  <button
                    onClick={() => setSandboxLang('curl')}
                    className={cn("px-2.5 py-1 text-xs font-bold rounded-md cursor-pointer", sandboxLang === 'curl' ? "bg-[var(--surface)] text-[var(--text)] shadow-3xs" : "text-[var(--muted)]")}
                  >
                    cURL
                  </button>
                  <button
                    onClick={() => setSandboxLang('python')}
                    className={cn("px-2.5 py-1 text-xs font-bold rounded-md cursor-pointer", sandboxLang === 'python' ? "bg-[var(--surface)] text-[var(--text)] shadow-3xs" : "text-[var(--muted)]")}
                  >
                    Python
                  </button>
                  <button
                    onClick={() => setSandboxLang('node')}
                    className={cn("px-2.5 py-1 text-xs font-bold rounded-md cursor-pointer", sandboxLang === 'node' ? "bg-[var(--surface)] text-[var(--text)] shadow-3xs" : "text-[var(--muted)]")}
                  >
                    Node.js
                  </button>
                </div>
              </div>

              <div className="bg-[var(--code-bg)] text-[var(--code-fg)] rounded-xl p-4 overflow-x-auto border border-[var(--code-bg-hover)] relative select-all">
                <button
                  onClick={() => {
                    const el = document.getElementById('playground_snippet_text');
                    if (el) {
                      void copyWithFeedback(el.innerText, 'Generated SDK segment copied to clipboard!');
                    }
                  }}
                  className="absolute top-2.5 right-2.5 py-1 px-2.5 bg-[var(--code-bg)] text-[var(--code-string)] text-xs rounded hover:bg-[var(--code-bg-hover)] cursor-pointer flex items-center gap-1 border-0"
                >
                  <Copy aria-hidden="true" size={10} /> Copier
                </button>
                <pre id="playground_snippet_text" className="font-mono text-xs leading-relaxed max-h-[220px]">
{/* Display generated source code dynamically */}
{sandboxLang === 'curl' ? (
`curl -X ${sandboxMethod(sandboxEndpoint)} "https://${window.location.host}/api/v1/${getEndpointPath(sandboxEndpoint)}${sandboxEndpoint.startsWith('GET_') && !sandboxEndpoint.includes('workspaces') ? '?workspaceId='+(currentWorkspace?.id || '') : ''}" \\
  -H "Authorization: Bearer ${sandboxCredType === 'session' ? '<YOUR_ADMIN_SESSION_TOKEN>' : '<YOUR_API_KEY>'}" \\
${sandboxMethod(sandboxEndpoint) === 'POST' ? `  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(getSandboxPayload(sandboxEndpoint), null, 2)}'` : ''}`
) : sandboxLang === 'python' ? (
`import requests

url = "https://${window.location.host}/api/v1/${getEndpointPath(sandboxEndpoint)}"
headers = {
    "Authorization": "Bearer ${sandboxCredType === 'session' ? 'SESSION_TOKEN' : 'API_KEY'}",
    "Content-Type": "application/json"
}
${sandboxMethod(sandboxEndpoint) === 'GET' ? `params = { "workspaceId": "${currentWorkspace?.id || ''}" }
response = requests.get(url, headers=headers, params=params)` : `payload = ${JSON.stringify(getSandboxPayload(sandboxEndpoint), null, 4)}
response = requests.${sandboxMethod(sandboxEndpoint).toLowerCase()}(url, headers=headers, json=payload)`}
print(response.json())`
) : (
`import fetch from 'node-fetch';

const url = "https://${window.location.host}/api/v1/${getEndpointPath(sandboxEndpoint)}${sandboxEndpoint.startsWith('GET_') && !sandboxEndpoint.includes('workspaces') ? '?workspaceId='+(currentWorkspace?.id || '') : ''}";

fetch(url, {
  method: '${sandboxMethod(sandboxEndpoint)}',
  headers: {
    'Authorization': 'Bearer ${sandboxCredType === 'session' ? 'SESSION_TOKEN' : 'API_KEY'}',
    'Content-Type': 'application/json'
  }${sandboxMethod(sandboxEndpoint) === 'POST' ? `,\n  body: JSON.stringify(${JSON.stringify(getSandboxPayload(sandboxEndpoint), null, 2).replace(/\n/g, '\n  ')})` : ''}
})
.then(res => res.json())
.then(data => console.info(data))
.catch(console.error);`
)}
                </pre>
              </div>
            </div>

            {/* Sandbox response view box */}
            <div className="ledger-card p-6 space-y-4">
              <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
                <div className="flex items-center gap-2">
                  <Database aria-hidden="true" size={16} className="text-[var(--faint)]" />
                  <span className="font-header font-bold text-sm text-[var(--text)]">Integrity Engine Response Buffer</span>
                </div>

                {sandboxStatus !== null && (
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-[var(--muted)] font-mono font-bold uppercase">Latency: <strong className="text-[var(--text)]">{sandboxLatency} ms</strong></span>
                    <span className={cn(
                      "px-2 px-1 py-0.5 rounded-md text-xs font-black tracking-wider uppercase font-mono",
                      (sandboxStatus === -1 || (sandboxStatus >= 200 && sandboxStatus < 300)) ? "bg-[var(--pos)] text-[var(--on-pos)]" : "bg-[var(--neg)] text-[var(--on-neg)]"
                    )}>
                      {sandboxStatus === 0 ? 'No response' : sandboxStatus === -1 ? 'HTTP 2xx (exact status unavailable)' : `Status ${sandboxStatus}`}
                    </span>
                  </div>
                )}
              </div>

              {!sandboxLoading && sandboxResult == null && (
                <div className="p-4 md:p-8 text-center text-[var(--muted)] italic text-xs space-y-2 border border-dashed border-[var(--line)] bg-[var(--ink)]/50 rounded-xl">
                  <p>Execute an API query inside the left configuration deck to view operational responses in real-time.</p>
                  <p className="text-xs text-[var(--faint)] font-mono">Responses and refusals appear here after the request completes.</p>
                </div>
              )}

              {sandboxLoading && (
                <div className="p-12 text-center border border-[var(--line)] bg-[var(--ink)]/20 rounded-xl flex flex-col items-center justify-center space-y-4 animate-in fade-in">
                  <RefreshCw aria-hidden="true" size={24} className="animate-spin text-[var(--muted)]" />
                  <div className="space-y-1">
                    <p className="text-xs font-bold text-[var(--text)]">Inquiring Integrity Ledger Gateways...</p>
                    <p className="text-xs text-[var(--faint)]">Waiting for the server response</p>
                  </div>
                </div>
              )}

              {sandboxResult != null && (
                <div className="space-y-2.5 animate-in fade-in slide-in-from-bottom-2 duration-300">
                  <div className="bg-[var(--code-bg)] text-[var(--code-fg)] rounded-xl p-4 border border-[var(--code-bg-hover)] max-h-[350px] overflow-y-auto select-all relative">
                    <button
                      onClick={() => {
                        void copyWithFeedback(JSON.stringify(sandboxResult, null, 2), 'Response JSON copied to clipboard!');
                      }}
                      className="absolute top-2.5 right-2.5 py-1 px-2.5 bg-[var(--code-bg)] text-[var(--code-fg)] text-xs rounded hover:bg-[var(--code-bg-hover)] cursor-pointer border-0"
                    >
                      Copy JSON
                    </button>
                    <pre className="font-mono text-xs leading-relaxed">
                      {JSON.stringify(sandboxResult, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>);
}
