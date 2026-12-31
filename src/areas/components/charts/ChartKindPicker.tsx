import React from "react";
import { CHART_KINDS, type ChartKind } from "../../hooks/useChartKind";
import { chartsWords } from '../../locales/areas/charts';
import { useArea } from '../../locales/useArea';

export default function ChartKindPicker({
  title,
  kind,
  onChange,
}: {
  title: string;
  kind: ChartKind;
  onChange: (kind: ChartKind) => void;
}) {
  const t = useArea(chartsWords);
  return (
    <div
      role="group"
      aria-label={t('chartKindPicker.chartStyle', { title })}
      className="flex flex-wrap gap-2"
    >
      {CHART_KINDS.map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={kind === value}
          onClick={() => onChange(value)}
          className="option-state min-h-11 min-w-11 px-3 border border-[var(--line)] rounded-lg text-[var(--text)] bg-[var(--panel)]"
        >
          {value === "bar" ? t('chartKindPicker.bar') : value === "line" ? t('chartKindPicker.line') : t('chartKindPicker.area')}
        </button>
      ))}
    </div>
  );
}
