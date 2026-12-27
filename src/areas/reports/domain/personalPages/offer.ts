/**
 * Personal pages, step 6 ("Keep this"): the offer Flo gives with our own bricks.
 *
 * Flo calls one read-only tool, `offer_page`, with a recipe. The same strict `checkRecipe` that guards saving and
 * opening checks it here, so an offer has only known bricks, ids, choices and limits, and never code, HTML or SQL.
 * This module is pure (browser and server safe); it checks the offer again in the browser before showing it.
 */
import { z } from '../../../../lib/validation';
import { brickProblem, checkRecipe, RECIPE_VERSION, type PageRecipe } from './recipe';

const choiceInput = z.object({
  id: z.string(),
  name: z.string(),
  values: z.array(z.string()),
  value: z.string(),
  sets: z.enum(['label', 'period', 'compare']).optional(),
  label: z.string().optional(),
}).strict();

const brickInput = z.object({
  id: z.string(),
  kind: z.string().optional(),
  report: z.string().optional(),
  period: z.union([z.string(), z.object({ startDate: z.string(), endDate: z.string() }).strict()]).optional(),
  compare: z.string().optional(),
  labels: z.string().optional(),
  listensTo: z.array(z.string()).optional(),
  dependsOn: z.array(z.string()).optional(),
}).strict();

/** The tool input: a name, named choices (optional) and bricks from our known kinds. */
export const offerPageInput = z.object({
  name: z.string(),
  choices: z.array(choiceInput).optional(),
  bricks: z.array(brickInput),
}).strict();

export type OfferPageInput = z.output<typeof offerPageInput>;

/** A checked page whose bricks are all known reports this app can honour; an unusable brick refuses the offer. */
function checkedOffer(value: unknown): PageRecipe | null {
  const page = checkRecipe(value);
  return page && page.bricks.every(brick => brickProblem(brick) === null) ? page : null;
}

/** The page Flo offers, with a fresh id, or null when it breaks a rule. Nothing is saved here. */
export function offerPageFromInput(input: OfferPageInput, id: string): PageRecipe | null {
  return checkedOffer({
    version: RECIPE_VERSION,
    id,
    name: input.name,
    layer: 'person',
    choices: input.choices ?? [],
    bricks: input.bricks,
  });
}

/** The offer the server sent in a reply, checked again in the browser: only a complete, valid recipe is shown. */
export function parseOwnPageOffer(value: unknown): PageRecipe | null {
  return checkedOffer(value);
}

/** The label ids a recipe's bricks filter by, for the words shown above a page. */
export function choiceLabelIds(recipe: PageRecipe): string[] {
  return recipe.choices.flatMap(choice => (choice.sets === 'label' && choice.label ? [choice.label] : []));
}
