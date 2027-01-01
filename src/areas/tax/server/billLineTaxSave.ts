import type { Firestore, Transaction as FirestoreTransaction } from '../../../server/db/firestore';
import { isLineTaxMarked, planLineTaxes } from '../domain/lineTax';
import { taxCodeFromRate } from '../domain/taxCodes';

/**
 * Applies a bill's line-tax plan to a save, using the same rules as the bill form.
 * A bill with no line tax fields never enters this path.
 */
export async function applyBillLineTaxOnSave(
  db: Firestore,
  workspaceId: string,
  workspace: Record<string, unknown> | undefined,
  guardAction: 'create' | 'update' | 'delete',
  existing: Record<string, unknown> | undefined,
  sanitizedData: Record<string, unknown>,
  document: Record<string, unknown>,
  clearedBillFields: string[],
  transaction?: FirestoreTransaction,
): Promise<void> {
  const lines = (Array.isArray(document.splits) ? document.splits : []) as Array<Record<string, unknown>>;
  const linesMarked = lines.some(isLineTaxMarked);
  const existingLinesMarked = Array.isArray(existing?.splits) && (existing.splits as unknown[]).some(isLineTaxMarked);
  if (linesMarked) {
    const ratesQuery = db.collection('taxRates').where('workspaceId', '==', workspaceId);
    const rates = await (transaction ? transaction.get(ratesQuery) : ratesQuery.get())
      .then(snapshot => snapshot.docs.map(doc => doc.data())).catch(() => [] as Record<string, unknown>[]);
    const codes = rates.map(row => taxCodeFromRate(row as never));
    const plan = planLineTaxes(lines as never, {
      pricesIncludeTax: typeof document.pricesIncludeTax === 'boolean' ? document.pricesIncludeTax : undefined,
      taxInclusive: typeof document.taxInclusive === 'boolean' ? document.taxInclusive : undefined,
      rounding: workspace?.taxRounding as never,
      codes,
      defaultCode: codes.find(code => code.id === document.taxCodeId) ?? null,
      defaultTaxRate: Number(document.taxRate) || 0,
    });
    if (plan) {
      // Each line carries its true net cost for the posting and stock allocation. These values are
      // derived from the plan, so every save replaces them.
      const withNet = lines.map((line, index) => ({
        ...line,
        netAmountCents: plan.lines[index]?.netCents ?? Math.max(0, Math.round(Number(line.amountCents) || 0)),
      }));
      sanitizedData.splits = withNet;
      document.splits = withNet;
      // A mixed plan has no single code: keep the header default this save sent, else clear a stale one.
      const headerTaxCodeId = typeof sanitizedData.taxCodeId === 'string' && sanitizedData.taxCodeId ? sanitizedData.taxCodeId : null;
      const aggregate: Record<string, unknown> = {
        taxAmountCents: plan.taxCents,
        taxVersion: 2,
        taxTreatment: plan.treatment,
        taxBreakdown: plan.components,
        selfAssessedTaxCents: plan.selfAssessedCents || 0,
      };
      Object.assign(sanitizedData, aggregate);
      Object.assign(document, aggregate);
      const taxCodeId = plan.taxCodeId ?? headerTaxCodeId;
      if (taxCodeId) {
        sanitizedData.taxCodeId = taxCodeId;
        document.taxCodeId = taxCodeId;
      } else {
        delete sanitizedData.taxCodeId;
        delete document.taxCodeId;
        if (typeof existing?.taxCodeId === 'string' && existing.taxCodeId) clearedBillFields.push('taxCodeId');
      }
    }
  } else if (guardAction === 'update' && existing && existingLinesMarked) {
    // The save replaced the lines and none carries tax: the old line-tax plan no longer applies.
    // Clear figures it wrote unless this save deliberately gives that field a value.
    const staleFields = ['taxAmountCents', 'taxVersion', 'taxTreatment', 'taxBreakdown', 'selfAssessedTaxCents', 'taxCodeId'] as const;
    for (const field of staleFields) {
      const incomingValue = sanitizedData[field];
      const deliberatelyGiven = Object.hasOwn(sanitizedData, field) && incomingValue !== undefined;
      if (deliberatelyGiven) continue;
      delete sanitizedData[field];
      delete document[field];
      if (Object.hasOwn(existing, field)) clearedBillFields.push(field);
    }
  }
}
