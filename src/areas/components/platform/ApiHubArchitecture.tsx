

import { Activity, Cpu as CpuIcon } from 'lucide-react';


import type { useApiHubModel } from './useApiHubModel';
import { BRAND_NAME } from '../../config/brand';
import { apiHubWords } from '../../locales/areas/api-hub';
import { useArea } from '../../locales/useArea';
export function ApiHubArchitecture(_props: { model: ReturnType<typeof useApiHubModel> }) {
 const t = useArea(apiHubWords);
 return (<div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="ledger-card p-6 md:col-span-2 space-y-6">
            <h2 className="font-bold flex items-center gap-2 text-lg">
              <Activity aria-hidden="true" className="text-[var(--brass-text)]" size={20} />
              {t('apiHubArchitecture.platformArchitecture')}
            </h2>
            <p className="text-sm text-[var(--muted)] leading-relaxed">
              {t('apiHubArchitecture.sIntegrityApiBuiltHigh', { product: BRAND_NAME })}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
              <div className="p-4 border border-[var(--line)] rounded-xl bg-[var(--ink)]/50">
                 <div className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider mb-1">{t('apiHubArchitecture.architectureStandard')}</div>
                 <div className="font-mono text-sm">{t('apiHubArchitecture.restfulJsonOverHttps')}</div>
              </div>
              <div className="p-4 border border-[var(--line)] rounded-xl bg-[var(--ink)]/50">
                 <div className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider mb-1">{t('apiHubArchitecture.baseUrl')}</div>
                 <div className="font-mono text-sm">&lt;INSTANCE_URL&gt;/api/v1</div>
              </div>
              <div className="p-4 border border-[var(--line)] rounded-xl bg-[var(--ink)]/50">
                 <div className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider mb-1">{t('apiHubArchitecture.authorization')}</div>
                 <div className="font-mono text-sm">{t('apiHubArchitecture.bearerToken')}</div>
              </div>
              <div className="p-4 border border-[var(--line)] rounded-xl bg-[var(--ink)]/50">
                 <div className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider mb-1">{t('apiHubArchitecture.rateLimit')}</div>
                 <div className="font-mono text-sm">{t('apiHubArchitecture.100ReqMinute')}</div>
              </div>
            </div>
          </div>
          <div className="ledger-card p-6">
             <h2 className="font-bold flex items-center gap-2 mb-4">
               <CpuIcon aria-hidden="true" className="text-[var(--pos)]" size={18} />
               {t('apiHubArchitecture.brainIntegration')}
             </h2>
             <p className="text-xs text-[var(--muted)] mb-4">
               {t('apiHubArchitecture.apiExposesDirectLineAi', { product: BRAND_NAME })}
             </p>
             <div className="p-3 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-lg font-mono text-xs break-all">
                POST /api/v1/brain/analyze<br/>
                &#123;<br/>
                &nbsp;&nbsp;"prompt": "Analyze our runway based on recent MRR..."<br/>
                &#125;
             </div>
          </div>
        </div>);
}
