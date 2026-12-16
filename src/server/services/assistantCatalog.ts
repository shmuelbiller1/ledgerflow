import { id200, z } from '../../lib/validation';
import { toGeminiDeclaration, type GeminiToolDeclaration } from '../../../assistant/gemini';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import type { RequestUser } from '../auth/requestUser';
import { floBranding, floMoneyDisplay, floOpening, floRates, stepCommand, stepCommandNames, stepRisk } from '../commands/sandboxStepCommands';
import type { AnyCommandDefinition, CommandDescription } from '../commands/types';
import { dimensionNodeInput } from '../commands/dimensions';
import { workspaceSettingsInput } from '../commands/workspaceSettingsPanel';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { assertWorkspaceActiveForCommand, CommandRefusal } from '../utils/commandExecutor';
import { ASSISTANT_TOOL_LIMIT, commandToolSpec, geminiReadTools } from './assistantToolDefinitions';
import { proposeBatchTool } from './assistantBatchTool';

const preferred = [
  'invoice.create', 'invoice.update', 'customer.create', 'customer.update', 'vendor.create', 'vendor.update',
  'bill.create', 'bill.update', 'payment.receive', 'journal.create', 'estimate.save', 'tasks.create',
  'project.create', 'chartaccount.create', 'inventoryitem.save',
];

// The public commands support wider edits than Flo's reviewed subsets. Offer schemas and examples
// matching the enforced subset, not the public command's misleading broader description.
const safeSettings = workspaceSettingsInput.pick({ name: true, paymentTermDays: true }).extend({
  reportNotes: z.record(z.string(), z.string().max(2000)).optional(),
  moneyDisplay: floMoneyDisplay.optional(),
}).strict();
const safeNode = z.object({
  createOnly: z.literal(true),
  node: dimensionNodeInput.shape.node.unwrap().pick({ id: true, dimensionId: true, description: true, aliases: true, parentId: true })
    .extend({ status: z.literal('active').optional() }).strict(),
}).strict();
const safeNodes = z.object({ nodes: z.array(safeNode.shape.node).min(1).max(50) }).strict();
const subsetRefusal = [{ code: 'SANDBOX_COMMAND_UNAVAILABLE', when: 'The request exceeds Flo’s safe subset.', next: 'Use the dedicated settings screen or ask for one supported change.' }];
const bounded = new WeakMap<AnyCommandDefinition, AnyCommandDefinition>();
function floDefinition(command: AnyCommandDefinition): AnyCommandDefinition {
  const previous = bounded.get(command);
  if (previous) return previous;
  let describe: CommandDescription | undefined;
  let input = command.input;
  if (command.name === 'workspace.dimensionnode') {
    describe = { sentence: 'Create one new active label value; existing values, consignment and migrations are unavailable through Flo.',
      example: { createOnly: true, node: { dimensionId: 'property', id: 'north', description: 'North building' } }, refusals: subsetRefusal };
    input = safeNode;
  } else if (command.name === 'workspace.dimensionnodes') {
    describe = { sentence: 'Create up to 50 new active label values on existing axes; never overwrite or migrate values.',
      example: { nodes: [{ dimensionId: 'property', id: 'north', description: 'North building' }] }, refusals: subsetRefusal };
    input = safeNodes;
  } else if (command.name === 'workspace.dimensionaxes') {
    describe = { sentence: 'Append up to ten new informational label axes; include existing axes unchanged in their original order. Never remove, reorder or alter an existing axis. Built-in axis IDs are reserved; old entry tags can appear in reports. A workspace without a saved axis list must be configured in settings first.',
      example: { dimensions: [{ id: 'property', name: 'Property' }, { id: 'region', name: 'Region', role: 'informational' }] }, refusals: subsetRefusal };
  } else if (command.name === 'workspace.settings') {
    describe = { sentence: 'Change only the workspace name, paymentTermDays list, reportNotes or the complete moneyDisplay (locale and negativeStyle). Payment terms are a list of day counts from 1 to 365; money display changes formatting, not the currency or stored amounts. Note deletion and other settings are unavailable through Flo.',
      example: { name: 'Example company', paymentTermDays: [45, 90] }, refusals: subsetRefusal };
    input = safeSettings;
  } else if (command.name === 'workspace.openingbalances') {
    describe = { sentence: 'Propose posting up to 50 opening balances on their normal account sides; show the complete balanced entry and opening equity, then require two-step confirmation. Receivables and payables come from documents.', example: { date: '2026-01-01', balances: [{ accountId: 'account_cash', amountCents: 125000 }] }, refusals: subsetRefusal };
    input = floOpening;
  } else if (command.name === 'time.rates') {
    describe = { sentence: 'Replace up to 50 hourly rates, with all old and new rates shown. Existing rates not included are removed.', example: { rates: { projects: { project_1: 9500 } } }, refusals: subsetRefusal };
    input = z.object({ rates: floRates }).strict();
  } else if (command.name === 'workspace.branding') {
    describe = { sentence: 'Replace logo-free document branding; all old and new fields are reviewed. Use settings when a logo is present.', example: { branding: { color: '#1F6FEB', footer: 'Thank you' } }, refusals: subsetRefusal };
    input = z.object({ branding: floBranding }).strict();
  } else if (command.name === 'workspace.brandingprofiles') {
    describe = { sentence: 'Replace one label’s logo-free document branding, preserving other labels; an empty branding removes that label override.', example: { label: 'property:north', branding: { footer: 'North' } }, refusals: subsetRefusal };
    input = z.object({ label: id200, branding: floBranding }).strict();
  } else if (command.name === 'stages.move') {
    describe = { ...command.describe, sentence: 'Move an invoice or bill to a configured stage; clearing a stage is unavailable through Flo.' };
  }
  const result = describe ? { ...command, describe, input } as AnyCommandDefinition : command;
  bounded.set(command, result);
  return result;
}

export function draftableCommands(workspace: Record<string, unknown>, user: RequestUser, issuedRole?: string) {
  const role = roleInWorkspace(workspace, user.uid);
  if (!LEDGER_WRITER_ROLES.includes(role) || (issuedRole !== undefined && !LEDGER_WRITER_ROLES.includes(issuedRole))) return [];
  if (workspace.requireTwoStep === true && user.aal !== 'aal2') return [];
  try { assertWorkspaceActiveForCommand(workspace, 'sandbox.review'); }
  catch (error) { if (error instanceof CommandRefusal) return []; throw error; }
  return stepCommandNames().map(stepCommand).filter(command =>
    command.roles.some(r => r === role) && (issuedRole === undefined || command.roles.some(r => r === issuedRole))).map(floDefinition);
}

const declarations = new WeakMap<AnyCommandDefinition, GeminiToolDeclaration>();
function declaration(command: AnyCommandDefinition) {
  let tool = declarations.get(command);
  if (!tool) {
    tool = toGeminiDeclaration(commandToolSpec({ name: command.name, risk: stepRisk(command.name), description: command.describe,
      inputSchema: z.toJSONSchema(command.input, { io: 'input', unrepresentable: 'any' }) }));
    declarations.set(command, tool);
  }
  return tool;
}

/** The day plan is offered only for questions about the day; the account-merge and report-schedule previews only for questions about their subject; the other read tools always (Flo agent-first, #1067). */
const DAY_QUESTION = /\b(?:today|todays?|this morning|my day|plan|to-?do|where (?:do|should) i start|what should i do|overdue|due this week)\b/i;
const MERGE_QUESTION = /\b(?:merg\w*|consolidat\w*|combin\w*)\b/i;
const SCHEDULE_QUESTION = /\b(?:schedul\w*|recurring|report pack|report-pack)\b/i;
export const readToolsFor = (question = '') => geminiReadTools.filter(tool => {
  if (tool.name === 'plan_my_day') return DAY_QUESTION.test(question);
  if (tool.name === 'account_mergepreview') return MERGE_QUESTION.test(question);
  if (tool.name === 'reportschedule_preview') return SCHEDULE_QUESTION.test(question);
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
      .slice(0, ASSISTANT_TOOL_LIMIT - reads.length - batch.length).map(declaration),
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

/**
 * The tools offered for one question: the read tools (always, first and in a fixed order, so the start
 * of every request is byte-identical and the provider's prompt cache can hit), then the commands of
 * the question's areas — the commonly used ones first, then by name — up to ASSISTANT_TOOL_LIMIT.
 * Descriptions come from each command's own `describe` (commandToolSpec), never hand-copied.
 */
export function assistantToolsFor(commands: readonly AnyCommandDefinition[], question: string) {
  const areas = questionAreas(question);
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
    ...[...new Set(chosen)].slice(0, ASSISTANT_TOOL_LIMIT - reads.length - batch.length).map(declaration),
    ...batch,
  ] }];
}

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
// Ignore common connectors, not domain words.
const filler = new Set(['a', 'an', 'the', 'to', 'for', 'of', 'with', 'and', 'or', 'in', 'on', 'how', 'i', 'can', 'all', 'my', 'from', 'into', 'new', 'set', 'up', 'please', 'existing']);
/** Words people and models use for the same change as a command's own name. */
const synonyms: Record<string, string[]> = {
  move: ['recategorize', 'change'], reclassify: ['recategorize', 'change'], reassign: ['change'], assign: ['change'],
  project: ['dimension', 'label'], projects: ['dimension', 'label'], tag: ['label'], transactions: ['entries'],
  monthly: ['recurring'], repeat: ['recurring'], repeating: ['recurring'], schedule: ['recurring'],
  cancel: ['void'], remove: ['delete'],
};

/**
 * Commands whose name and description match every search word, best first. Models write long searches
 * ("assign or move office costs to project; reclassify"), so when nothing matches every word of a search
 * of three words or more, commands matching at least half of them (or three) are ranked instead;
 * `strict` turns that fallback off (the model rule reads a command's risk from the closest exact match).
 */
export function findAssistantCommands(commands: readonly AnyCommandDefinition[], words: string, limit = 5, options: { strict?: boolean } = {}) {
  const terms = [...new Set(wordsIn(words).filter(word => !filler.has(word)))];
  if (!terms.length) return [];
  const scored = commands.map(command => {
    const name = wordsIn(command.name);
    const description = wordsIn(command.describe.sentence);
    const score = terms.map(term => Math.max(...[term, ...(synonyms[term] ?? [])].map(t => {
      const stem = t.length > 4 ? t.replace(/s$/, '') : t;
      if (name.includes(t)) return 8;
      if (name.some(word => word.startsWith(stem))) return 4;
      if (description.some(word => word.startsWith(stem))) return 1;
      return 0;
    })));
    const matched = score.filter(n => n > 0).length;
    return { command, matched, score, total: 0 };
  });
  // a rare word says more than a common one: "recurring" is in few commands, "invoice" and "customer" in many,
  // so each term's points are weighted by how few commands it matches (ties between equal matches are broken by this)
  const weight = terms.map((_, i) => Math.log(commands.length + 1) - Math.log(scored.filter(hit => hit.score[i] > 0).length + 1));
  for (const hit of scored) hit.total = hit.score.reduce((sum, n, i) => sum + n * weight[i], 0);
  const rank = (hits: typeof scored) => hits.sort((a, b) => b.matched - a.matched || b.total - a.total || byCodeUnit(a.command.name, b.command.name));
  const exact = scored.filter(hit => hit.matched === terms.length);
  const loose = !exact.length && !options.strict && terms.length >= 3
    ? scored.filter(hit => hit.matched >= Math.min(3, Math.ceil(terms.length / 2))) : [];
  return rank(exact.length ? exact : loose)
    .slice(0, limit).map(({ command }) => ({ command: command.name, tool: declaration(command) }));
}
