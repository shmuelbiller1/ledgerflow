
import { lensesRows } from '../../locales/both/lenses';
import type { LucideIcon } from 'lucide-react';

import { BarChart3, ShieldCheck, Target, TrendingUp, Activity, LayoutGrid, Building, DollarSign, Users, BarChart as BarChartIcon, Calculator, Zap } from 'lucide-react';

import { FINANCIAL_ALGORITHMS } from '../../lib/financial-algorithms';

export interface ChannelItem {
  id: string;
  icon: LucideIcon;
  label: Record<string, string>;
  desc?: Record<string, string>;
  name?: string;
  description?: string;
  badge?: string;
}

export const CHANNELS: { group: Record<string, string>; items: ChannelItem[] }[] = [
  {
    group: lensesRows['intelligenceChannels.group'],
    items: [
      { id: 'radar', icon: Activity, label: lensesRows['intelligenceChannels.items.radar.label'], desc: lensesRows['intelligenceChannels.items.radar.desc'] },
      { id: 'roi', icon: Target, label: lensesRows['intelligenceChannels.items.roi.label'], desc: lensesRows['intelligenceChannels.items.roi.desc'] }
    ]
  },
  {
    group: lensesRows['intelligenceChannels.group2'],
    items: [
      { id: 'pivot', icon: LayoutGrid, label: lensesRows['intelligenceChannels.items.pivot.label'], desc: lensesRows['intelligenceChannels.items.pivot.desc'] },
      { id: 'budgets', icon: DollarSign, label: lensesRows['intelligenceChannels.items.budgets.label'], desc: lensesRows['intelligenceChannels.items.budgets.desc'] },
      { id: 'nexus', icon: ShieldCheck, label: lensesRows['intelligenceChannels.items.nexus.label'], desc: lensesRows['intelligenceChannels.items.nexus.desc'] },
      { id: 'entities', icon: Building, label: lensesRows['intelligenceChannels.items.entities.label'], desc: lensesRows['intelligenceChannels.items.entities.desc'] },
      { id: 'forensics', icon: ShieldCheck, label: lensesRows['intelligenceChannels.items.forensics.label'], desc: lensesRows['intelligenceChannels.items.forensics.desc'] }
    ]
  },
  {
    group: lensesRows['intelligenceChannels.group3'],
    items: [
      { id: 'breakeven', icon: Target, label: lensesRows['intelligenceChannels.items.breakeven.label'], desc: lensesRows['intelligenceChannels.items.breakeven.desc'] },
      { id: 'compound', icon: Calculator, label: lensesRows['intelligenceChannels.items.compound.label'], desc: lensesRows['intelligenceChannels.items.compound.desc'] },
      { id: 'rule72', icon: Activity, label: lensesRows['intelligenceChannels.items.rule72.label'], desc: lensesRows['intelligenceChannels.items.rule72.desc'] },
      { id: 'ltv', icon: Users, label: lensesRows['intelligenceChannels.items.ltv.label'], desc: lensesRows['intelligenceChannels.items.ltv.desc'] },
      { id: 'cac', icon: Users, label: lensesRows['intelligenceChannels.items.cac.label'], desc: lensesRows['intelligenceChannels.items.cac.desc'] },
      { id: 'npv', icon: BarChartIcon, label: lensesRows['intelligenceChannels.items.npv.label'], desc: lensesRows['intelligenceChannels.items.npv.desc'] },
      { id: 'wacc', icon: BarChart3, label: lensesRows['intelligenceChannels.items.wacc.label'], desc: lensesRows['intelligenceChannels.items.wacc.desc'] },
      { id: 'roas', icon: TrendingUp, label: lensesRows['intelligenceChannels.items.roas.label'], desc: lensesRows['intelligenceChannels.items.roas.desc'] },
      { id: 'caprate', icon: Building, label: lensesRows['intelligenceChannels.items.caprate.label'], desc: lensesRows['intelligenceChannels.items.caprate.desc'] },
      { id: 'ratios', icon: BarChart3, label: lensesRows['intelligenceChannels.items.ratios.label'], desc: lensesRows['intelligenceChannels.items.ratios.desc'] },
      { id: 'ebitda', icon: BarChart3, label: lensesRows['intelligenceChannels.items.ebitda.label'], desc: lensesRows['intelligenceChannels.items.ebitda.desc'] }
    ]
  },
  {
    group: lensesRows['intelligenceChannels.group4'],
    items: Object.entries(FINANCIAL_ALGORITHMS).map(([id, algo]) => ({
      id,
      icon: Zap,
      // read when it is drawn: the name is in the language of the screen already
      label: { get en() { return algo.name; }, get he() { return algo.name; } },
      desc: { get en() { return algo.description; }, get he() { return algo.description; } }
    }))
  }
];

