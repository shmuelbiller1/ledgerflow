/**
 * What an app may not even prepare, by the words it is asked with. Said beside the actions that share a word with it, which stay:
 * "send invoice reminder" used to give only the action that saves a document. `page` is where the person does it.
 */
export interface PersonOnly { what: string; page: string; instead?: string }

const PAPER = '(invoices?|quotes?|estimates?|statements?|receipts?|bills?|reminders?|purchase orders?|documents?|payslips?)';
/** Words about keeping the books or a list of things to do: that an app can prepare. */
const PREPARED = /\b(record|create|make|add|draft|prepare|tasks?|to-?do|entr(y|ies)|journals?|recurring|schedule|every)\b/i;
/** The word is what they ask for: "the customer's email" and "remind me to call" are not. */
const ASKED = '(?:^|\\b(?:to|and|then|please|you|i|we) )';
const RULES: ReadonlyArray<readonly [RegExp, PersonOnly]> = [
  [/\b(wire|send|pay out) (the |some )?money\b/i, { what: 'Moving real money', page: 'purchases', instead: 'You can prepare the record of a payment that was made: ask again with "record payment".' }],
  [new RegExp(`${ASKED}(e-?mail(?! address)|send|resend)\\b.*\\b${PAPER}\\b|${ASKED}(e-?mail(?! address)|remind(?! me)|chase) .*\\b(customers?|clients?|suppliers?|vendors?|overdue|late)\\b|\\b(payment|invoice|overdue|dunning) reminders?\\b`, 'i'),
    { what: 'Sending an email to a customer or a supplier', page: 'sales', instead: 'You can prepare the document itself: ask again with "create invoice" or "create quote".' }],
  [/\b(run|start|submit|approve|do|post) (the )?payroll$|\bpay (the |my |our )?(employees?|staff|salar(y|ies)|wages)$/i, { what: 'Running payroll', page: 'payroll' }],
  [/\b(close|reopen|lock|unlock) (the |a |last |this |my )?(books?|months?|periods?|years?|quarters?)\b|\b(month|year)[- ]end close\b/i,
    { what: 'Closing or opening a month', page: 'month-end-close', instead: 'The report month-end-checklist says what is left before it can be closed.' }],
  [/\b(file|submit|e-?file) (the |a |my |our )?(\w+ )?(tax(es)?|vat|1099s?)( returns?| forms?)?$/i, { what: 'Filing a tax return', page: 'taxes', instead: 'The report tax-summary gives the figures.' }],
  [/\binvite (a |an |the |my |our )?(new )?(user|member|person|colleague|accountant)\b|\bremove (a |the )?(user|member)$|\bchange (the |a )?(user'?s? )?(role|permissions?)\b/i, { what: 'Deciding who may use the books', page: 'settings' }],
  [/\b(connect|link|disconnect) (a |the |my |our )?bank( accounts?| feeds?)?$/i, { what: 'Connecting a bank', page: 'banking' }],
];

export const personOnlyFor = (words: string): PersonOnly | undefined => (PREPARED.test(words) ? undefined : RULES.find(([said]) => said.test(words.trim()))?.[1]);
