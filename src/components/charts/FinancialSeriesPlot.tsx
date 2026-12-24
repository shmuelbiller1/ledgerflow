import React from "react";
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Line,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { useReportMoney } from "../../hooks/useReportMoney";
import {
  ChartTooltip,
  type ChartControls,
  type ChartSeries,
} from "./ChartFrame";
import { chartColor, chartColors, chartTick } from "../../lib/chartPalette";

/** Presentation only: each shape receives the very same signed minor-unit rows. */
export default function FinancialSeriesPlot({
  rows,
  hidden,
  kind,
  series,
  currency,
  axis = "money",
}: ChartControls & { series: ChartSeries[]; currency?: string; axis?: "money" | "percent" }) {
  const formatCurrency = useReportMoney();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={rows} accessibilityLayer>
        <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} />
        <XAxis dataKey="label" tick={chartTick} />
        <YAxis
          width={85}
          tick={chartTick}
          tickFormatter={(amount) => (axis === "percent" ? `${amount}%` : formatCurrency(Number(amount), currency))}
        />
        <Tooltip
          content={<ChartTooltip currency={currency} series={series} />}
        />
        {series.map((item, index) => {
          const common = {
            dataKey: item.key,
            name: item.name,
            hide: hidden.has(item.key),
            isAnimationActive: false,
          };
          return kind === "bar" ? (
            <Bar key={item.key} {...common} fill={item.color ?? chartColor(index)} />
          ) : kind === "line" ? (
            <Line
              key={item.key}
              {...common}
              type="linear"
              stroke={item.color ?? chartColor(index)}
              dot={rows.length === 1}
            />
          ) : (
            <Area
              key={item.key}
              {...common}
              type="linear"
              stroke={item.color ?? chartColor(index)}
              fill={item.color ?? chartColor(index)}
              fillOpacity={0.15}
              dot={rows.length === 1}
            />
          );
        })}
      </ComposedChart>
    </ResponsiveContainer>
  );
}
