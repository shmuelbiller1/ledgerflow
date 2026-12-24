import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * A screen's source with its words put back where they are shown.
 *
 * Many guards read a screen's code and look for the sentence a person sees ("the menu offers “Snap a receipt”").
 * The sentence is a row of the text table now and the code names the row, so a guard that read the file as it is
 * would only find the ID. This reads each `t('row.id', { … })` through the English (and, for a two-language table,
 * the Hebrew) column of the areas the file imports and writes the words in its place, the way the code read before:
 *
 *   `<button title={t('menu.snap')}>`       → `<button title="Snap a receipt">`
 *   `<p>{t('menu.count', { count: n })}</p>` → `<p>{n} receipts</p>`
 *   `toast.error(t('menu.failed'))`          → `toast.error('Not saved')`
 *
 * Nothing about a guard is loosened: if the button loses its row, or the row loses its words, the words are gone here too.
 */
const cache = new Map<string, Record<string, string>>();

function column(language: string, area: string): Record<string, string> {
  const file = path.join('src', 'locales', language, `${area}.json`);
  const kept = cache.get(file);
  if (kept) return kept;
  const rows = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>) : {};
  cache.set(file, rows);
  return rows;
}

const quoted = (text: string) => {
  const safe = text.replace(/\\/g, '\\\\');
  return safe.includes("'") && !safe.includes('"') ? `"${safe}"` : `'${safe.replace(/'/g, "\\'")}'`;
};

export function withShownText(source: string, file = 'screen.tsx'): string {
  const areas = [...source.matchAll(/locales\/(?:areas|both)\/([\w-]+)'/g)].map(found => found[1]);
  if (areas.length === 0) return source;
  const row = (id: string, language = 'en') => areas.map(area => column(language, area)[id]).find(text => text !== undefined);
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const edits: { start: number; end: number; text: string }[] = [];

  /** The row's words with its places filled from the call: as JSX text (`{n} receipts`) or as a template (`${n} receipts`). */
  const filled = (text: string, values: ts.Expression | undefined, open: string): string => {
    if (!values || !ts.isObjectLiteralExpression(values)) return text;
    const given = new Map(values.properties.flatMap(property => {
      if (ts.isShorthandPropertyAssignment(property)) return [[property.name.text, property.name.text] as const];
      return ts.isPropertyAssignment(property) ? [[property.name.getText(parsed), property.initializer.getText(parsed)] as const] : [];
    }));
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => (given.has(name) ? `${open}${given.get(name)}}` : whole));
  };
  const ids = (argument: ts.Expression | undefined): string[] => {
    if (argument && ts.isStringLiteralLike(argument)) return [argument.text];
    return argument && ts.isConditionalExpression(argument) ? [...ids(argument.whenTrue), ...ids(argument.whenFalse)] : [];
  };

  const visit = (node: ts.Node): void => {
    if (ts.isElementAccessExpression(node) && /Rows$/.test(node.expression.getText(parsed)) && ts.isStringLiteralLike(node.argumentExpression)) {
      const id = node.argumentExpression.text;
      const member = ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;
      if (row(id) !== undefined) {
        if (member) edits.push({ start: member.getStart(parsed), end: member.end, text: quoted(row(id, member.name.text) ?? '') });
        else edits.push({ start: node.getStart(parsed), end: node.end, text: `{ en: ${quoted(row(id) ?? '')}, he: ${quoted(row(id, 'he') ?? '')} }` });
        return;
      }
    }
    if (ts.isCallExpression(node) && /^(\w+)(\.t)?$/.test(node.expression.getText(parsed))) {
      const found = ids(node.arguments[0]);
      const texts = found.map(id => row(id));
      if (found.length > 0 && texts.every(text => text !== undefined)) {
        const values = node.arguments[1];
        const inBraces = ts.isJsxExpression(node.parent) ? node.parent : undefined;
        if (inBraces && found.length === 1) {
          const shown = filled(texts[0]!, values, '{');
          const whole = ts.isJsxAttribute(inBraces.parent) ? (values ? `{\`${filled(texts[0]!, values, '${')}\`}` : `"${shown}"`) : shown;
          edits.push({ start: inBraces.getStart(parsed), end: inBraces.end, text: whole });
        } else {
          const word = (text: string) => (values && /\{\w+\}/.test(text) ? `\`${filled(text, values, '${')}\`` : quoted(text));
          const condition = node.arguments[0] as ts.ConditionalExpression;
          const text = found.length === 1 ? word(texts[0]!)
            : found.length === 2 ? `${condition.condition.getText(parsed)} ? ${word(texts[0]!)} : ${word(texts[1]!)}` : texts.map(each => word(each!)).join(' : ');
          edits.push({ start: node.getStart(parsed), end: node.end, text });
        }
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  let text = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  return text;
}

/** `fs.readFileSync(file, 'utf8')` for a guard that looks for the words a screen shows. */
export function readScreenSource(file: string | URL): string {
  const name = typeof file === 'string' ? file : file.pathname;
  return withShownText(fs.readFileSync(file, 'utf8'), name);
}
