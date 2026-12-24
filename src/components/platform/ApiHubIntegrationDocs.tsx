import { apiOrigin } from './apiOrigin';
import { useApiHubModel } from './useApiHubModel';
import { apiHubWords } from '../../locales/areas/api-hub';
import { useArea } from '../../locales/useArea';

export function ApiHubDocMathKpi({ model }: { model: ReturnType<typeof useApiHubModel> }) {
 const t = useArea(apiHubWords);
 const { docLang } = model;
 return (<div className="space-y-6 animate-in fade-in slide-in-from-bottom-2">
                 <div>
                    <h2 className="text-2xl font-bold font-display mb-2 flex items-center gap-2">
                       {t('apiHubIntegrationDocs.financialHealthKpisRatios')}
                       <span className="text-xs bg-[var(--brass)] text-[var(--on-brass)] px-2 py-0.5 rounded-full tracking-widest uppercase">POST</span>
                    </h2>
                    <p className="text-[var(--muted)]">{t('apiHubIntegrationDocs.dynamicApiBulkCalculatingAdvanced')}</p>
                 </div>
                 <div className="bg-[var(--code-bg)] text-[var(--code-fg)] rounded-xl p-5 overflow-x-auto border border-[var(--code-bg-hover)]">
<pre className="font-mono text-[0.8125rem] leading-relaxed">
{docLang === 'curl' ? `curl -X POST "${apiOrigin()}/api/v1/math/kpi" \\
  -H "Authorization: Bearer <token>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "netProfitCents": 1500000,
    "investmentCostCents": 10000000,
    "currentAssetsCents": 5000000,
    "currentLiabilitiesCents": 2000000
  }'` :
`const response = await fetch("${apiOrigin()}/api/v1/math/kpi", {
  method: "POST",
  headers: {
    "Authorization": "Bearer <token>",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    // Input any combinations of fundamentals to receive their KPIs
    netProfitCents: 1500000,
    investmentCostCents: 10000000,
    
    currentAssetsCents: 5000000,
    currentLiabilitiesCents: 2000000
  })
});

const kpiResults = await response.json();
// Returns: { roiPercentage: 15, currentRatio: 2.5, ... }`}
</pre>
                 </div>
               </div>);
}

export function ApiHubDocMathTemporal({ model }: { model: ReturnType<typeof useApiHubModel> }) {
 const t = useArea(apiHubWords);
 const { docLang } = model;
 return (<div className="space-y-6 animate-in fade-in slide-in-from-bottom-2">
                 <div>
                    <h2 className="text-2xl font-bold font-display mb-2 flex items-center gap-2">
                       {t('apiHubIntegrationDocs.temporalValidityEngine')}
                       <span className="text-xs bg-[var(--brass)] text-[var(--on-brass)] px-2 py-0.5 rounded-full tracking-widest uppercase">POST</span>
                    </h2>
                    <p className="text-[var(--muted)]">{t('apiHubIntegrationDocs.resolvesTimeBoundFinancialConfigurations')}</p>
                 </div>
                 <div className="bg-[var(--code-bg)] text-[var(--code-fg)] rounded-xl p-5 overflow-x-auto border border-[var(--code-bg-hover)]">
<pre className="font-mono text-[0.8125rem] leading-relaxed tabular-nums">
{docLang === 'curl' ? `curl -X POST "${apiOrigin()}/api/v1/math/temporal" \\
  -H "Authorization: Bearer <token>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "type": "tax",
    "amountCents": 1500000,
    "targetDate": "2024-03-01",
    "timeSeries": [
      { "validFrom": "0000-01-01", "validTo": "2023-12-31", "value": 0.08 },
      { "validFrom": "2024-01-01", "validTo": "9999-12-31", "value": 0.095 }
    ]
  }'` :
`const response = await fetch("${apiOrigin()}/api/v1/math/temporal", {
  method: "POST",
  headers: {
    "Authorization": "Bearer <token>",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    type: "tax", // or "currency"
    amountCents: 1500000, // $15,000.00
    targetDate: "2024-03-01", // The transaction date you need integrity for
    timeSeries: [
      { validFrom: "0000-01-01", validTo: "2023-12-31", value: 0.08 }, // 8% tax rate
      { validFrom: "2024-01-01", validTo: "9999-12-31", value: 0.095 } // Tax increased to 9.5%
    ]
  })
});

const { effectiveValue, calculatedAmountCents } = await response.json();
// System safely resolves the 9.5% rate and calculates the burden without silent fallbacks`}
</pre>
                 </div>
               </div>);
}

export function ApiHubDocPostProject({ model }: { model: ReturnType<typeof useApiHubModel> }) {
 const t = useArea(apiHubWords);
 const { currentWorkspace, docLang } = model;
 return (<div className="space-y-6 animate-in fade-in slide-in-from-bottom-2">
                 <div>
                    <h2 className="text-2xl font-bold font-display mb-2 flex items-center gap-2">
                       {t('apiHubIntegrationDocs.createBusinessProject')}
                       <span className="text-xs bg-[var(--pos)] text-[var(--on-pos)] px-2 py-0.5 rounded-full tracking-widest uppercase">POST</span>
                    </h2>
                    <p className="text-[var(--muted)]">
                       {t('apiHubIntegrationDocs.registersNewCorporateProjectResource')}
                    </p>
                    <p role="note" className="mt-2 text-sm text-[var(--warn)]">{t('apiHubIntegrationDocs.sendIdempotencyKeyHeaderEach')}</p>
                 </div>

                 <div className="bg-[var(--code-bg)] text-[var(--code-fg)] rounded-xl p-5 overflow-x-auto border border-[var(--code-bg-hover)]">
<pre className="font-mono text-[0.8125rem] leading-relaxed">
{docLang === 'curl' ? `curl -X POST "${apiOrigin()}/api/v1/projects" \\
  -H "Authorization: Bearer <YOUR_API_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "workspaceId": "${currentWorkspace?.id || 'ws_123'}",
    "name": "Integration Project",
    "code": "INT-001",
    "description": "API-triggered corporate development sub-ledger"
  }'` :
 docLang === 'python' ? `import requests

url = "${apiOrigin()}/api/v1/projects"
headers = {
    "Authorization": "Bearer <YOUR_API_KEY>",
    "Content-Type": "application/json"
}
payload = {
    "workspaceId": "${currentWorkspace?.id || 'ws_123'}",
    "name": "Integration Project",
    "code": "INT-001"
}

response = requests.post(url, headers=headers, json=payload)
print(response.json())` :
`const fetch = require('node-fetch');

const url = "${apiOrigin()}/api/v1/projects";
const payload = {
  workspaceId: "${currentWorkspace?.id || 'ws_123'}",
  name: "Integration Project",
  code: "INT-001"
};

fetch(url, {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer <YOUR_API_KEY>',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify(payload)
}).then(res => res.json()).then(data => console.info(data));`}
</pre>
                 </div>
               </div>);
}
