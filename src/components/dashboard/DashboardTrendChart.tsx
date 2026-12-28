import { formatDate } from '../../lib/utils';
import React, { useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useChartKind, useChartScope } from "../../hooks/useChartKind";
import { useDialog } from "../../hooks/useDialog";
import ChartKindPicker from "../charts/ChartKindPicker";
import { ChartTooltip } from "../charts/ChartFrame";
import { RowTable } from "../ui/RowTable";
import ExpandableSection from "../ui/ExpandableSection";
import { formatCurrency } from "../../lib/utils";
import { uiLanguageNow } from "../../lib/i18n/uiLanguageNow";
import { dashboardWords } from '../../locales/areas/dashboard';
import { useArea } from '../../locales/useArea';

export type DashboardTrendTone = "in" | "out" | "balance";

interface Props {
  chartId: string;
  label: string;
  rows: { label: string; cents: number }[];
  currency?: string;
  tone?: DashboardTrendTone;
  periodEndDate?: string;
  detailsOpen?: boolean;
  onCloseDetails?: () => void;
}

const TONE_COLOR: Record<DashboardTrendTone, string> = {
  in: "var(--chart-pos)",
  out: "var(--chart-neg)",
  balance: "var(--brass)",
};

const shortMonth = (label: string) => {
  const date = new Date(`${label}-01T00:00:00Z`);
  const locale = uiLanguageNow() === "he" ? "he-IL" : "en-US";
  return Number.isNaN(date.getTime())
    ? label
    : date.toLocaleDateString(locale, { month: "short", timeZone: "UTC" });
};

export default function DashboardTrendChart(props: Props) {
  const scope = useChartScope(props.chartId);
  return <ScopedTrend key={scope} {...props} preferenceKey={scope} />;
}

function ScopedTrend({
  rows,
  label,
  currency,
  tone = "balance",
  periodEndDate,
  detailsOpen = false,
  onCloseDetails,
  preferenceKey,
}: Props & { preferenceKey: string }) {
  const t = useArea(dashboardWords);
  const { kind, changeKind, storageError } = useChartKind(
    preferenceKey,
    "line",
  );
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const selectedRow = rows.find((row) => row.label === (hovered || selected));
  const hoveredIndex = rows.findIndex((row) => row.label === hovered);
  const min = Math.min(0, ...rows.map((row) => row.cents));
  const max = Math.max(0, ...rows.map((row) => row.cents));
  const span = max - min;
  const width = 380;
  const height = 150;
  const plotLeft = 82;
  const plotRight = 10;
  const plotTop = 10;
  const plotBottom = 30;
  const plotWidth = width - plotLeft - plotRight;
  const plotHeight = height - plotTop - plotBottom;
  const x = (index: number) =>
    rows.length > 1
      ? plotLeft + (index * plotWidth) / (rows.length - 1)
      : plotLeft + plotWidth / 2;
  const y = (value: number) =>
    span
      ? plotTop + ((max - value) * plotHeight) / span
      : plotTop + plotHeight / 2;
  const points = rows
    .map((row, index) => `${x(index)},${y(row.cents)}`)
    .join(" ");
  const gridValues = span ? [max, (max + min) / 2, min] : [max];
  const toneColor = TONE_COLOR[tone];
  const closeDetails = onCloseDetails || (() => {});
  return (
    <div className="space-y-2 mt-3">
      {hidden ? (
        <p role="status">{t('dashboardTrendChart.trendHiddenShowSeriesDraw')}</p>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={t('dashboardTrendChart.last12MonthsValuesAvailable', { label })}
            className="w-full h-40"
            style={{ color: toneColor }}
            onPointerMove={(event) => {
              if (!rows.length) return;
              const matrix = event.currentTarget.getScreenCTM();
              if (!matrix) return;
              const point = event.currentTarget.createSVGPoint();
              point.x = event.clientX;
              point.y = event.clientY;
              const svgPoint = point.matrixTransform(matrix.inverse());
              const index = Math.max(
                0,
                Math.min(
                  rows.length - 1,
                  Math.round(
                    ((svgPoint.x - plotLeft) / plotWidth) * (rows.length - 1),
                  ),
                ),
              );
              setHovered(rows[index].label);
            }}
            onPointerLeave={() => setHovered(null)}
          >
            {gridValues.map((value) => (
              <g key={`grid-${value}`}>
                <line
                  x1={plotLeft}
                  x2={width - plotRight}
                  y1={y(value)}
                  y2={y(value)}
                  stroke="var(--chart-gridline)"
                  strokeWidth={1}
                />
                <text
                  x={plotLeft - 6}
                  y={y(value) + 3}
                  textAnchor="end"
                  fontSize={11}
                  fill="var(--chart-axis)"
                >
                  {formatCurrency(value, currency)}
                </text>
              </g>
            ))}
            {rows.map((row, index) => (
              <text
                key={`month-${row.label}`}
                x={x(index)}
                y={height - 8}
                textAnchor="middle"
                fontSize={10}
                fill="var(--chart-axis)"
              >
                {shortMonth(row.label)}
              </text>
            ))}
            {kind === "bar" ? (
              <>
                {hoveredIndex >= 0 && (
                  <rect
                    x={x(hoveredIndex) - 4}
                    y={plotTop}
                    width={8}
                    height={plotHeight}
                    fill="currentColor"
                    fillOpacity={0.12}
                  />
                )}
                {rows.map((row, index) => (
                  <rect
                    key={row.label}
                    x={x(index) - 2}
                    y={Math.min(y(row.cents), y(0))}
                    width={4}
                    height={Math.abs(y(row.cents) - y(0))}
                    fill="currentColor"
                  />
                ))}
              </>
            ) : (
              <>
                {kind === "area" && (
                  <polygon
                    points={`${x(0)},${y(0)} ${points} ${x(rows.length - 1)},${y(0)}`}
                    fill="currentColor"
                    fillOpacity={0.15}
                  />
                )}
                <polyline
                  points={points}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                {hoveredIndex >= 0 && (
                  <circle
                    cx={x(hoveredIndex)}
                    cy={y(rows[hoveredIndex].cents)}
                    r={2.2}
                    fill="currentColor"
                    fillOpacity={0.35}
                  />
                )}
              </>
            )}
          </svg>
          <div
            className="h-[4.5rem] flex items-center"
            data-testid={`${label} chart readout`}
          >
            {selectedRow ? (
              <ChartTooltip
                active
                label={selectedRow.label}
                currency={currency}
                payload={[
                  { dataKey: "cents", name: label, value: selectedRow.cents },
                ]}
              />
            ) : (
              <p className="text-sm text-[var(--muted)]">
                {t('dashboardTrendChart.hoverChooseMonthSeeIts')}
              </p>
            )}
          </div>
        </>
      )}
      {detailsOpen && (
        <TrendDetails
          label={label}
          rows={rows}
          currency={currency}
          periodEndDate={periodEndDate}
          kind={kind}
          changeKind={changeKind}
          storageError={storageError}
          hidden={hidden}
          setHidden={setHidden}
          selected={selected}
          setSelected={setSelected}
          onClose={closeDetails}
        />
      )}
    </div>
  );
}

function TrendDetails({
  label,
  rows,
  currency,
  periodEndDate,
  kind,
  changeKind,
  storageError,
  hidden,
  setHidden,
  selected,
  setSelected,
  onClose,
}: {
  label: string;
  rows: { label: string; cents: number }[];
  currency?: string;
  periodEndDate?: string;
  kind: ReturnType<typeof useChartKind>["kind"];
  changeKind: ReturnType<typeof useChartKind>["changeKind"];
  storageError: boolean;
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
  selected: string | null;
  setSelected: (selected: string | null) => void;
  onClose: () => void;
}) {
  const t = useArea(dashboardWords);
  const { dialogProps, titleId } = useDialog(onClose);
  const selectedRow = rows.find((row) => row.label === selected);
  return createPortal(
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('dashboardTrendChart.closeDetailsBackdrop', { label })}
        onClick={onClose}
        className="fixed inset-0 z-[699] w-full bg-black/30"
      />
      <aside
        {...dialogProps}
        className="fixed top-0 end-0 bottom-0 z-[700] h-full w-full max-w-lg bg-[var(--surface)] text-[var(--text)] shadow-2xl flex flex-col border-s border-[var(--line)]"
      >
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-semibold">
            {t('dashboardTrendChart.details', { label })}
          </h2>
          <button
            type="button"
            aria-label={t('dashboardTrendChart.closeDetails', { label })}
            onClick={onClose}
            className="min-h-11 min-w-11 flex items-center justify-center"
          >
            <X aria-hidden="true" size={20} />
          </button>
        </div>
        <div role="region" aria-label={t('dashboardTrendChart.monthlyValues')} tabIndex={0} className="p-5 overflow-y-auto space-y-4">
          <ChartKindPicker title={label} kind={kind} onChange={changeKind} />
          {storageError && (
            <p role="status">
              {t('dashboardTrendChart.chartStyleChangedVisitBrowser')}
            </p>
          )}
          <button
            type="button"
            aria-label={t('dashboardTrendChart.trend', { label })}
            aria-pressed={!hidden}
            onClick={() => {
              setHidden(!hidden);
              setSelected(null);
            }}
            className="option-state min-h-11 px-3 border border-[var(--line)] rounded-lg"
          >
            {hidden ? t('dashboardTrendChart.showTrend') : t('dashboardTrendChart.hideTrend')}
          </button>
          {!hidden && (
            <>
              <label className="block text-sm">
                {t('dashboardTrendChart.inspectMonth')}
                <select
                  aria-label={t('dashboardTrendChart.chartMonth', { label })}
                  className="input-field block w-full min-h-11 px-2 border border-[var(--line)] bg-[var(--panel)] rounded-lg"
                  value={
                    rows.some((row) => row.label === selected)
                      ? selected || ""
                      : ""
                  }
                  onChange={(event) => setSelected(event.target.value || null)}
                >
                  <option value="">{t('dashboardTrendChart.chooseMonth')}</option>
                  {rows.map((row) => (
                    <option key={row.label} value={row.label}>
                      {row.label}
                    </option>
                  ))}
                </select>
              </label>
              <div aria-live="polite" className="min-h-16">
                {selectedRow ? (
                  <ChartTooltip
                    active
                    label={selectedRow.label}
                    currency={currency}
                    payload={[
                      {
                        dataKey: "cents",
                        name: label,
                        value: selectedRow.cents,
                      },
                    ]}
                  />
                ) : (
                  <p className="text-sm text-[var(--muted)]">
                    {t('dashboardTrendChart.chooseMonthSeeItsValue')}
                  </p>
                )}
              </div>
            </>
          )}
          <ExpandableSection title={t('dashboardTrendChart.monthlyValues')}>
            <RowTable
              caption={
                periodEndDate
                  ? t('dashboardTrendChart.last12MonthsLastMonth', { label, periodEndDate: formatDate(periodEndDate) })
                  : t('dashboardTrendChart.last12Months', { label })
              }
              rows={rows}
              rowKey={(month) => month.label}
              tableClassName="w-full text-sm"
              headRowClassName=""
              bodyClassName=""
              columns={[
                {
                  header: t('dashboardTrendChart.month'),
                  className: "text-start font-normal",
                  headClassName: "text-start",
                  cell: (month) => month.label,
                },
                {
                  header: t('dashboardTrendChart.amount'),
                  align: "right",
                  className: "tabular-nums",
                  headClassName: "",
                  cell: (month) => formatCurrency(month.cents, currency),
                },
              ]}
            />
          </ExpandableSection>
        </div>
      </aside>
    </>,
    document.body,
  );
}
