/**
 * `crm.dealestimate` and `crm.dealinvoice`: make the customer when needed, then one draft estimate
 * or one draft invoice from a deal (docs/design/CRM.md §3). Nothing posts to the ledger.
 */
import type { CommandContext, CommandDefinition } from '../../../server/commands/types';
import { optionalDict, recordId, z } from '../../../lib/validation';
import { dealScope, workspaceOf } from '../server/shared';
import { dealInScope } from '../domain/companyScope';
import { formatMoney } from '../../../lib/moneyFormat';
import { convertDealToDocument, type ConvertKind, type ConvertResult } from '../server/convertService';

export const crmConvertInput = z.object({ dealId: recordId, customerId: recordId.optional() }).strict();

function convertCommand(kind: ConvertKind, name: `crm.${string}`) {
  const docName = kind === 'estimate' ? 'estimate' : 'invoice';
  const make = kind === 'estimate' ? 'Make an estimate' : 'Make an invoice';
  return {
    name,
    apiKeyScope: 'write:transactions' as const,
    input: crmConvertInput,
    roles: ['owner', 'accountant', 'bookkeeper'] as const,
    idempotencyHash(_ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: z.output<typeof crmConvertInput>) {
      return JSON.stringify({ dealId: input.dealId, customerId: input.customerId ?? null });
    },
    async handler(ctx: CommandContext, tx, input) {
      return convertDealToDocument(ctx, tx, kind, input.dealId, input.customerId);
    },
    async preview(ctx: Omit<CommandContext, 'prepared' | 'afterCommit'>, input: z.output<typeof crmConvertInput>) {
      const workspace = await workspaceOf(ctx);
      const snapshot = await ctx.db.collection('deals').doc(input.dealId).get();
      const data = snapshot.data() as { workspaceId?: unknown; labels?: Record<string, string>; title?: unknown; expectedAmountCents?: unknown; currency?: unknown; customerId?: unknown } | undefined;
      if (!snapshot.exists || !data || data.workspaceId !== ctx.workspaceId) return { title: 'Make draft', lines: ['The deal is not in this workspace.'] };
      const deal = { id: input.dealId, title: String(data.title || ''), expectedAmountCents: Number(data.expectedAmountCents) || 0, currency: String(data.currency || ''), customerId: data.customerId, labels: data.labels || {} };
      if (!dealInScope({ labels: deal.labels }, dealScope(workspace as Record<string, unknown>))) return { title: 'Make draft', lines: ['The deal is not in this workspace.'] };
      const customerId = input.customerId || (typeof deal.customerId === 'string' ? deal.customerId : '');
      const customerSnap = customerId ? await ctx.db.collection('customers').doc(customerId).get() : undefined;
      const customerData = customerSnap?.data() as { workspaceId?: unknown; name?: unknown } | undefined;
      const customerName = customerSnap?.exists && customerData && customerData.workspaceId === ctx.workspaceId
        ? String(customerData.name || customerId) : customerId;
      return {
        title: `${make} for ${deal.title}`,
        lines: [
          `${formatMoney(deal.expectedAmountCents, deal.currency)} (expected) as a draft ${docName}`,
          input.customerId ? `Customer: ${customerName}` : deal.customerId ? `Uses the deal customer: ${customerName}` : 'Makes or reuses the customer',
          'Nothing posts to the ledger until a person sends or posts it.',
        ],
      };
    },
    audit(_input: z.output<typeof crmConvertInput>, result: ConvertResult) {
      const id = kind === 'estimate' ? result.estimateId : result.invoiceId;
      return {
        action: kind === 'estimate' ? 'CRM_ESTIMATE_MADE' : 'CRM_INVOICE_MADE',
        entityType: 'deals', entityId: result.dealId,
        description: `${result.created ? `Made draft ${docName} ${id}` : `Returned ${docName} ${id}`} for deal ${result.dealId}${result.created ? '' : ' (already linked)'}`,
        details: { [kind === 'estimate' ? 'estimateId' : 'invoiceId']: id, customerId: result.customerId, customerName: result.customerName, customerCreated: result.customerCreated },
      };
    },
    inverse() { return null; },
    risk: 'normal' as const,
    describe: {
      sentence: kind === 'estimate'
        ? 'Make one draft estimate from a deal, making or reusing its customer; do not use this command to post income, accept the quote or mark the deal won.'
        : 'Make one draft invoice from a deal, making or reusing its customer; do not use this command to send or post the invoice, record a payment or mark the deal won.',
      example: { dealId: 'deal_123' },
      refusals: [
        { code: 'NOT_FOUND', when: 'The deal or chosen customer is missing, in another workspace, or hidden by the company scope.', next: 'Reload the deal and choose one you may see.' },
        { code: 'CONFLICT', when: 'Several customers match the lead email or phone and none was chosen.', next: 'Send the customerId to choose the customer, then retry.' },
        { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to make the document.' },
      ],
      next: kind === 'estimate'
        ? [{ command: 'crm.dealinvoice', label: 'Make an invoice' }]
        : [{ command: 'crm.dealstage', label: 'Move the deal' }],
    },
  } satisfies CommandDefinition<typeof crmConvertInput, ConvertResult>;
}

export const crmDealEstimateCommand = convertCommand('estimate', 'crm.dealestimate');
export const crmDealInvoiceCommand = convertCommand('invoice', 'crm.dealinvoice');
export const CRM_CONVERT_COMMANDS = [crmDealEstimateCommand, crmDealInvoiceCommand] as const;

export { optionalDict };
