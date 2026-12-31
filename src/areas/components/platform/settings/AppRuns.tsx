import { useArea } from '../../../locales/useArea';
import { connectAppWords } from '../../../locales/areas/connect-app';
import { screenLocale } from '../../../lib/monthTitle';
import type { PartnerRunProgress } from '../../../lib/agentPartnerContract';

/** OR-7: how far a connected app says it is with its longer jobs, the latest first. */
export default function AppRuns({ runs = [] }: { runs?: PartnerRunProgress[] }) {
  const words = useArea(connectAppWords);
  if (runs.length === 0) return null;
  return (
    <div className="space-y-1 pt-1">
      <p className="text-xs font-bold text-[var(--text)]">{words('runs.title')}</p>
      {[...runs].reverse().map(run => (
        <p key={run.run} className="text-xs text-[var(--muted)]">
          <bdi>{run.title}</bdi> · {words(`runs.${run.state}`, { done: run.done, steps: run.steps })} · {new Date(run.updatedAt).toLocaleString(screenLocale())}
        </p>
      ))}
    </div>
  );
}
