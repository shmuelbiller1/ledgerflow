import { setupChoicesRows } from '../../locales/both/setup-choices';

/**
 * The setup screen's own words for the chart templates (`src/lib/businessTemplates*.ts` holds the
 * accounts a template writes; this is only what the choice is called). They are the `template.*` rows
 * of `src/locales/{en,he}/setup-choices.json`, which arrives with the wizard (a lazy chunk) and not with
 * the first download.
 */
const ROWS = Object.entries(setupChoicesRows);

export const TEMPLATE_COPY_HE: Readonly<Record<string, { name: string; description: string }>> = Object.fromEntries(
  ROWS.flatMap(([key, name]) => {
    const id = /^template\.(\w+)\.name$/.exec(key)?.[1];
    const description = ROWS.find(([other]) => other === `template.${id}.description`)?.[1];
    return id && description ? [[id, { name: name.he, description: description.he }]] : [];
  }),
);

export function templateNameHe(id: string): string | undefined {
  return TEMPLATE_COPY_HE[id]?.name;
}

export function templateDescriptionHe(id: string): string | undefined {
  return TEMPLATE_COPY_HE[id]?.description;
}

/** The template ids that have Hebrew display copy, so the setup screen can be checked for gaps. */
export function templateCopyIds(): string[] {
  return Object.keys(TEMPLATE_COPY_HE);
}
