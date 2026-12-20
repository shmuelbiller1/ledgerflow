import React from 'react';
import { Download, Printer } from 'lucide-react';
import { printElementById } from '../../lib/printRoot';
import type { TaxProfiles } from '../../lib/tax/profile';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import ReportEmptyState from './ReportEmptyState';
import TaxCapabilityNotice from './TaxCapabilityNotice';
import { useReportText } from './useReportText';

type ScreenDataNoticeProps = React.ComponentProps<typeof ScreenDataNotice>;
type CapabilityScreenId = React.ComponentProps<typeof TaxCapabilityNotice>['screenId'];

interface TaxReportFrameProps {
  sheetId: string;
  headingId: string;
  embedded?: boolean;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  screenId: CapabilityScreenId;
  profiles?: TaxProfiles | null;
  failedKeys: ScreenDataNoticeProps['failedKeys'];
  failureMessage?: string;
  onRetry: () => void;
  capped: boolean;
  cappedMessage: string;
  startDate: string;
  endDate: string;
  onStartDateChange: (value: string) => void;
  onEndDateChange: (value: string) => void;
  validDates: boolean;
  canExportCsv: boolean;
  canPrint: boolean;
  onExportCsv: () => void;
  extraControls?: React.ReactNode;
  alerts?: React.ReactNode;
  children: React.ReactNode;
}

export default function TaxReportFrame({
  sheetId,
  headingId,
  embedded = false,
  icon,
  title,
  subtitle,
  screenId,
  profiles,
  failedKeys,
  failureMessage,
  onRetry,
  capped,
  cappedMessage,
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  validDates,
  canExportCsv,
  canPrint,
  onExportCsv,
  extraControls,
  alerts,
  children,
}: TaxReportFrameProps) {
  const reportText = useReportText();
  const Heading = embedded ? 'h2' : 'h1';

  return (
    <section id={sheetId} data-print-root className="space-y-5" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <Heading id={headingId} className="text-lg font-black text-[var(--text)] flex items-center gap-2">
            {icon}
            {title}
          </Heading>
          <p className="text-xs text-[var(--muted)] max-w-3xl">{subtitle}</p>
        </div>
        <div className="flex flex-wrap gap-2" data-print-hide>
          <button
            type="button"
            onClick={onExportCsv}
            disabled={!canExportCsv}
            className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            <Download aria-hidden="true" size={14} />
            {reportText('action.exportCsv', 'Export CSV')}
          </button>
          <button
            type="button"
            onClick={() => printElementById(sheetId)}
            disabled={!canPrint}
            className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            <Printer aria-hidden="true" size={14} />
            {reportText('r.trr.print', 'Print')}
          </button>
        </div>
      </div>

      <TaxCapabilityNotice screenId={screenId} profiles={profiles} />

      <ScreenDataNotice failedKeys={failedKeys} message={failureMessage} onRetry={onRetry} />

      {capped && (
        <div role="status" className="rounded-xl border border-[var(--warn-line)]/30 bg-[var(--warn)]/5 px-4 py-3 text-xs text-[var(--muted)]">
          {cappedMessage}
        </div>
      )}

      {alerts}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
          <span>{reportText('r.trr.period-from', 'From')}</span>
          <input
            type="date"
            aria-label={reportText('r.reporting-period-start-date', 'Reporting period start date')}
            value={startDate}
            onChange={e => onStartDateChange(e.target.value)}
            className="input-field min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
          />
        </label>
        <label className="text-xs font-semibold text-[var(--muted)] flex flex-col gap-1">
          <span>{reportText('r.trr.period-to', 'To')}</span>
          <input
            type="date"
            aria-label={reportText('r.reporting-period-end-date', 'Reporting period end date')}
            value={endDate}
            onChange={e => onEndDateChange(e.target.value)}
            className="input-field min-h-11 rounded border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]"
          />
        </label>
        {extraControls}
      </div>

      {!validDates ? (
        <ReportEmptyState
          title={reportText('r.trr.invalid-dates', 'Choose a valid start and end date')}
          description={reportText('r.trr.invalid-dates-help', 'The start date must be on or before the end date.')}
        />
      ) : (
        children
      )}
    </section>
  );
}
