import { useMemo } from 'react';
import { useReportText } from '../../../components/reporting/useReportText';
import { statementsWords } from '../../../locales/areas/statements';
import { useArea } from '../../../locales/useArea';

/** What the profit and loss calls its parts: a household and a nonprofit have their own names for them. */
export function usePlWords(businessType: string | undefined) {
  const words = useArea(statementsWords);
  const reportText = useReportText();
  return useMemo(() => {
    if (businessType === 'personal') {
      return {
        title: reportText('r.income-expenditures-household', 'Income & Expenditures (Household)'),
        inflowLabel: words('profitAndLossView.householdInflows'),
        inflowSub: words('profitAndLossView.generatingIncome'),
        outflowLabel: words('profitAndLossView.livingExpenditures'),
        outflowSub: words('profitAndLossView.householdCostAbsorption'),
        netLabel: words('profitAndLossView.householdNetSavings'),
        netSub: words('profitAndLossView.netPerformanceSummary'),
        revenueStreams: words('profitAndLossView.inflowCategories'),
        expenseClusters: words('profitAndLossView.outflowCategories'),
        netChangeTitle: words('profitAndLossView.householdSavingsPotential'),
        exportName: "Household_Income_Statement"
      };
    } else if (businessType === 'nonprofit') {
      return {
        title: reportText('r.statement-of-activities', 'Statement of Activities'),
        inflowLabel: words('profitAndLossView.fundraisingProgramRevenues'),
        inflowSub: words('profitAndLossView.publicContributionInflows'),
        outflowLabel: words('ownerLens.operatingExpenditures'),
        outflowSub: words('profitAndLossView.programServicesAbsorption'),
        netLabel: words('profitAndLossView.changeNetAssets'),
        netSub: words('profitAndLossView.netSurplusSummary'),
        revenueStreams: words('profitAndLossView.publicRevenuesGrants'),
        expenseClusters: words('profitAndLossView.functionalProgramExpenditures'),
        netChangeTitle: words('profitAndLossView.netReserveSurplus'),
        exportName: "Statement_of_Activities"
      };
    } else {
      return {
        title: reportText('r.profit-loss-statement', 'Profit & Loss Statement'),
        inflowLabel: words('profitAndLossView.income'),
        inflowSub: words('profitAndLossView.totalIncome'),
        outflowLabel: words('profitAndLossView.expenses'),
        outflowSub: words('profitAndLossView.totalExpenses'),
        netLabel: words('profitAndLossView.netProfit'),
        netSub: words('profitAndLossView.incomeLessExpenses'),
        revenueStreams: words('profitAndLossView.income'),
        expenseClusters: words('profitAndLossView.expenses'),
        netChangeTitle: words('profitAndLossView.netProfit'),
        exportName: "Profit_and_Loss_Statement"
      };
    }
  }, [businessType, reportText, words]);
}
