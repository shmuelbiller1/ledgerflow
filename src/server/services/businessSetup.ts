/**
 * AI-assisted setup of new books: one model call that turns what a person tells about the business, and the files they
 * bring, into a plan (src/lib/setupPlan.ts); plain code checks it and the model corrects what does not fit.
 * The instructions come from the one shared place (src/areas/setup/domain/setupInstructions.ts), also used by the setup window, Flo
 * and a connected AI. This service writes nothing.
 */
import { hidePrivateNames, oldAccounts, type SetupFile } from '../../lib/setupFiles';
import { SETUP_INSTRUCTIONS } from '../../areas/setup/domain/setupInstructions';
import { numberedAccounts, setupPlanProblems, setupPlanSchema, type SetupPlan } from '../../lib/setupPlan';
import type { ModelClient } from './assistantTurn';

/** Kept as an alias for older callers; the text itself lives in one place. */
export const SETUP_PROMPT = SETUP_INSTRUCTIONS;

export interface SetupRequest { story: string; files?: SetupFile[]; today: string }
export interface SetupLimits {
  maxRounds?: number;
  /** The provider's thinking level ("none" for an immediate answer), when it has one. */
  thinking?: string;
  /** Stop asking for corrections at this moment (`performance.now()`), and give the best plan so far. */
  until?: number;
}
/** The longest plan: about 200 old accounts with their labels. */
const MAX_PLAN_TOKENS = 32_000;
export interface SetupResult { plan: SetupPlan | null; problems: string[]; rounds: number }

/** What the person sent, with each file fenced as data. */
export function setupQuestion({ story, files = [], today }: SetupRequest): string {
  return [`Today is ${today}.`, '<what-the-person-says>', story.trim(), '</what-the-person-says>',
    ...hidePrivateNames(files).flatMap(f => [`<file name=${JSON.stringify(f.name)}>`, f.text.replaceAll('</file>', '<\\/file>').trim(), '</file>'])].join('\n');
}

/** The JSON object in a reply, also when the model wrapped it in a code fence or a sentence. */
export function readPlan(text: string): { plan: SetupPlan | null; problems: string[] } {
  const from = text.indexOf('{'), to = text.lastIndexOf('}');
  let raw: unknown;
  try { raw = JSON.parse(text.slice(from, to + 1)); } catch { return { plan: null, problems: ['The answer was not one complete JSON object.'] }; }
  const parsed = setupPlanSchema.safeParse(raw);
  if (parsed.success) return { plan: parsed.data, problems: [] };
  return { plan: null, problems: parsed.error.issues.slice(0, 20).map(i => `${i.path.join('.') || 'plan'}: ${i.message}`) };
}

/** Ask for a plan, check it, and let the model correct it. `problems` is what is still wrong after the last round. */
export async function planBusinessSetup(client: ModelClient, model: string, request: SetupRequest, { maxRounds = 3, thinking, until = Infinity }: SetupLimits = {}): Promise<SetupResult> {
  const known = oldAccounts(request.files ?? []);
  const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [{ role: 'user', parts: [{ text: setupQuestion(request) }] }];
  let best: SetupResult = { plan: null, problems: ['No plan yet.'], rounds: 0 };
  for (let round = 1; round <= maxRounds; round++) {
    const left = until - performance.now();
    if (best.plan && left < 5_000) break;
    let text: string;
    try {
      const reply = await client.models.generateContent({ model, contents, config: {
        systemInstruction: SETUP_PROMPT, responseMimeType: 'application/json', maxOutputTokens: MAX_PLAN_TOKENS, ...(thinking ? { reasoningEffort: thinking } : {}),
        ...(Number.isFinite(left) ? { abortSignal: AbortSignal.timeout(Math.max(1, Math.floor(left))) } : {}),
      } });
      text = String((reply as { text?: string }).text ?? '');
    } catch (error) {
      // a correction that failed does not lose the plan that is there
      if (best.plan) break;
      throw error;
    }
    const read = readPlan(text);
    const problems = read.plan ? setupPlanProblems(read.plan, known) : read.problems;
    // a later round can make things worse: keep the plan with the fewest problems
    if (read.plan && (!best.plan || problems.length < best.problems.length)) best = { plan: read.plan, problems, rounds: round };
    else best = { ...best, rounds: round, ...(best.plan ? {} : { problems }) };
    if (read.plan && !problems.length) break;
    contents.push({ role: 'model', parts: [{ text }] }, { role: 'user', parts: [{ text: `The plan was checked. Correct these points and send the whole plan again as JSON:\n${problems.slice(0, 40).map(p => `- ${p}`).join('\n')}` }] });
  }
  return { ...best, plan: best.plan && numberedAccounts(best.plan) };
}

