import { byCodeUnit } from '../../lib/codeUnitOrder';
import type { AnyCommandDefinition } from '../commands/types';
import {
  ASSISTANT_TOOL_LIMIT, commandDeclaration, geminiReadTools, proposeBatchTool,
} from './agentOperations';
export { draftableCommands, findAssistantCommands } from './agentOperations';

const preferred = [
  'invoice.create', 'invoice.update', 'customer.create', 'customer.update', 'vendor.create', 'vendor.update',
  'bill.create', 'bill.update', 'payment.receive', 'journal.create', 'estimate.save', 'tasks.create',
  'project.create', 'chartaccount.create', 'inventoryitem.save',
];

/** The day plan is offered only for questions about the day; the account-merge and report-schedule previews only for questions about their subject; a personal page offer only when the question is about a page or a view to keep; the other read tools always (Flo agent-first, #1067). */
const DAY_QUESTION = /\b(?:today|todays?|this morning|my day|plan|to-?do|where (?:do|should) i start|what should i do|overdue|due this week)\b/i;
const MERGE_QUESTION = /\b(?:merg\w*|consolidat\w*|combin\w*)\b/i;
const SCHEDULE_QUESTION = /\b(?:schedul\w*|recurring|report pack|report-pack)\b/i;
const PAGE_QUESTION = /\b(?:pages?|views?|dashboards?|layouts?|keep this|my pages|personal page)\b|(?:\u05e2\u05de\u05d5\u05d3|\u05ea\u05e6\u05d5\u05d2\u05d4|\u05d3\u05e3)/i;
const FILTER_QUESTION = /\b(?:filters?|filtered|narrow\w*|showing|big numbers|saved view|labels?|accounts? only|back to normal|whole books|unfilter\w*|reset the (?:dashboard|filter)|what (?:do|does) (?:my|the) (?:dashboard|numbers) show)\b|(?:\u05e1\u05d9\u05e0\u05d5\u05df|\u05dc\u05e6\u05de\u05e6\u05dd|\u05dc\u05d5\u05d7 \u05de\u05d1\u05e7\u05e8|\u05db\u05dc \u05d4\u05e1\u05e4\u05e8\u05d9\u05dd)/i;
export const readToolsFor = (question = '') => geminiReadTools.filter(tool => {
  if (tool.name === 'plan_my_day') return DAY_QUESTION.test(question);
  if (tool.name === 'account_mergepreview') return MERGE_QUESTION.test(question);
  if (tool.name === 'reportschedule_preview') return SCHEDULE_QUESTION.test(question);
  if (tool.name === 'offer_page') return PAGE_QUESTION.test(question);
  if (tool.name === 'dashboard_filter') return FILTER_QUESTION.test(question);
  return true;
});

export function defaultAssistantTools(commands: readonly AnyCommandDefinition[]) {
  const byName = new Map(commands.map(command => [String(command.name), command]));
  const names = [...new Set([...preferred, ...byName.keys()])];
  const reads = readToolsFor();
  const batch = commands.length ? [proposeBatchTool] : [];
  return [{ functionDeclarations: [
    ...reads,
    ...names.flatMap(name => byName.has(name) ? [byName.get(name)!] : [])
      .slice(0, ASSISTANT_TOOL_LIMIT - reads.length - batch.length).map(commandDeclaration),
    ...batch,
  ] }];
}

/**
 * SBX-2 Part 5: the areas a question is about, read from its words. Each entry names the command areas
 * (the part of a command name before the dot) whose commands are offered for that word. The list is
 * written out, not learned, so the choice can be read and tested. Words that match nothing offer no
 * command at all: the read tools and `find_command` are always there, so a vague or read-only question
 * costs only the read tools, and the model can still reach any command through `find_command`.
 */
export const QUESTION_AREAS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/\b(stages?|workflows?)\b/i, ['stages']],
  [/\b(questions? about (?:an? |the )?(?:entry|transaction)|(?:ask|reply|answer|close) (?:a |the )?question)\b/i, ['query']],
  [/\b(dimension|label value|label axis)\b/i, ['workspace']],
  [/\b(invoices?|invoic\w*|bill(ed)? (the |a )?(customer|client)|charge (the |a )?(customer|client)|write ?offs?|written off|bad debts?)\b/i, ['invoice', 'customer', 'creditnote']],
  [/\b(customers?|clients?)\b/i, ['customer', 'invoice', 'contact']],
  [/\b(bills?|suppliers?|vendors?|purchases?)\b/i, ['bill', 'vendor', 'vendorcredit']],
  [/\b(pay|paid|payments?|receipts?|received|deposits?|refunds?|settle)\b/i, ['payment', 'invoice', 'bill']],
  [/\b(purchase orders?|pos?|deliver(?:y|ies|ed)|goods (?:received|arrived|came))\b/i, ['purchaseorder', 'record', 'bill']],
  [/\b(credit notes?|credit memos?|vendor credits?)\b/i, ['creditnote', 'vendorcredit', 'payment']],
  [/\b(estimates?|quotes?|quotations?)\b/i, ['estimate', 'customer']],
  [/\b(journals?|entries|entry|reclass\w*|recategori[sz]\w*|accruals?|reverse|reversal|intercompany)\b/i, ['journal', 'journaltemplate', 'chartaccount']],
  [/\b(accounts?|chart of accounts|ledger accounts?)\b/i, ['chartaccount']],
  [/\b(modules?|screens? on|screens? off|workspace name|payment terms?|opening balances?|report notes?|budget (?:control|policy|enforcement)|standard[- ]cost(?:ing)?|branding|brand|logo|restor(?:e|ing) (?:saved )?(?:csv |bank )?(?:maps?|layouts?)|column mappings?|import (?:mapping|layout)|finish (?:workspace )?setup)\b/i, ['workspace']],
  [/\b(inventory|stock|sku|items?|products?|units?|warehouses?|landed cost|cogs|returns?|rma|warrant(y|ies))\b/i, ['inventory', 'inventoryitem', 'rma', 'warranty']],
  [/\b(assets?|depreciat\w*|equipment|dispos\w*)\b/i, ['asset']],
  [/\b(bank lines?|bank transactions?|reconcil\w*|clearing)\b/i, ['reconciliations']],
  [/\b(budgets?)\b/i, ['budget']],
  [/\b(projects?|jobs?)\b/i, ['project', 'time', 'tasks']],
  [/\b(time|hours?|timesheets?)\b/i, ['time', 'project']],
  [/\b(tasks?|to-?dos?|reminders?)\b/i, ['tasks']],
  [/\b(employees?|staff|payroll|salar(y|ies))\b/i, ['employee']],
  [/\b(loans?|mortgages?)\b/i, ['loan']],
  [/\b(rules?|automat\w*)\b/i, ['autorule']],
  [/\b(tags?|labels?|links?)\b/i, ['tag', 'entrylink']],
  [/\b(documents?|attachments?|uploads?)\b/i, ['document', 'record']],
  [/\b(watch\w*|alerts?|notify)\b/i, ['watches']],
  [/\b(merge|duplicates?|contacts?)\b/i, ['contact']],
  [/\b(recurring|every month|monthly|templates?)\b/i, ['journaltemplate', 'invoice', 'bill']],
];

/** The command areas a question names, in the order of QUESTION_AREAS, without repeats. */
export function questionAreas(question: string): string[] {
  const areas: string[] = [];
  for (const [words, named] of QUESTION_AREAS) {
    if (!words.test(question)) continue;
    for (const area of named) if (!areas.includes(area)) areas.push(area);
  }
  return areas;
}

const ASKS = /^\s*(?:and\s+|so\s+)?(?:how\s+(?:much|many|did|is|are|does|was|were|has|have|long|often|late)|what|which|who|when|where|why|is|are|was|were|did|does|show\s+me|compare)\b/i;
/** Words that ask for work: after a full stop, a comma, "and", "then", "please", "to" or "you". */
const ALSO_ACTS = /(?:[.,;:?!]\s*|\b(?:and|then|please|to|you|also|just)\s+)(?:add|adjust|apply|approve|assign|bill|book|cancel|categori[sz]e|change|charge|close|convert|copy|correct|create|credit|delete|draft|edit|enter|fix|import|invoice|issue|link|make|mark|merge|move|pay|post|prepare|receive|reclass\w*|record|refund|remind|remove|rename|reopen|reverse|save|schedule|send|set|settle|split|transfer|turn|undo|update|void|write)\b/i;

/** A question that only wants an answer. Anything that might also ask for work is not one. */
export const onlyAsks = (question: string): boolean => ASKS.test(question) && !ALSO_ACTS.test(question);

/**
 * The tools offered for one question: the read tools (always, first and in a fixed order, so the start
 * of every request is byte-identical and the provider's prompt cache can hit), then the commands of
 * the question's areas — the commonly used ones first, then by name — up to ASSISTANT_TOOL_LIMIT.
 * A question that only asks gets no command (HARD-7): their descriptions were most of what such a question sent, on
 * every call to the model, and `find_command` still reaches every one of them.
 * Descriptions come from each command's own `describe` (commandToolSpec), never hand-copied.
 */
export function assistantToolsFor(commands: readonly AnyCommandDefinition[], question: string) {
  const areas = onlyAsks(question) ? [] : questionAreas(question);
  const rank = (name: string) => { const i = preferred.indexOf(name); return i < 0 ? preferred.length : i; };
  const chosen = areas.flatMap(area => commands
    .filter(command => command.name.split('.')[0] === area)
    .sort((a, b) => rank(a.name) - rank(b.name) || byCodeUnit(a.name, b.name)));
  const reads = readToolsFor(question);
  // Offer batching only for an explicit multi-action request, not vague or read-only questions.
  const batch = commands.length > 0 && areas.length > 0 && /\b(?:all|each|every|batch|bulk|multiple|several)\b|\b(?:two|three|four|five|\d+)\s+(?:(?:reminder\s+)?tasks|customers|vendors|invoices|bills|payments|entries|transactions|bank lines|steps)\b|(?:כולם|כולן|כל)/i.test(question)
    ? [proposeBatchTool] : [];
  return [{ functionDeclarations: [
    ...reads,
    ...[...new Set(chosen)].slice(0, ASSISTANT_TOOL_LIMIT - reads.length - batch.length).map(commandDeclaration),
    ...batch,
  ] }];
}
