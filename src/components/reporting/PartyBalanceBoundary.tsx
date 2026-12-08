import type { ReactNode } from 'react';
import type { useCurrentReportReadiness } from '../../hooks/useCurrentReportReadiness';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useReportText } from './useReportText';

/** Consistent readiness and provenance messaging for the three party-balance reports. */
export function PartyBalanceBoundary({ readiness, partial, server, children }: {
  readiness: ReturnType<typeof useCurrentReportReadiness>;
  partial: boolean;
  server: boolean;
  children: ReactNode;
}) {
  const text = useReportText();
  const { current, ready, health } = readiness;
  if (current && health.failedKeys.length) return <ScreenDataNotice failedKeys={health.failedKeys} message={health.message} onRetry={health.retry} />;
  if (!ready) return <LoadingState label={text('r.loading-report-records', 'Loading report records…')} />;
  return <>
    {partial && <p role="status">{server
      ? text('r.party-balances-server', 'These balances were read from the server.')
      : text('r.party-report-partial', 'Loaded records may be incomplete. Figures are provisional; CSV export is disabled.')}</p>}
    {children}
  </>;
}
