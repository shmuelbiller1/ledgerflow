/**
 * What the setup test reads out of a plan. The checks ask what the books could show afterwards ("can Harbour be told from
 * Hilltop?", "does the old figure for fuel come out per truck?"), never what a label or account must be called.
 */
import { plainWords, ruleFor, type SetupLabel, type SetupPlan } from '../../src/lib/setupPlan';

export interface OldRow { name: string; type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'; amount: number }
type Value = SetupLabel['values'][number];

export class PlanView {
  constructor(readonly plan: SetupPlan, readonly old: readonly OldRow[] = []) {}

  /** Where a part of the business lives: the label and the value whose code, name or alias is (or holds) these words. */
  find(name: string): { label: SetupLabel; value: Value } | undefined {
    const want = plainWords(name), all = this.plan.labels.flatMap(label => label.values.map(value => ({ label, value })));
    const names = (v: Value) => [v.code, v.name, ...(v.aliases ?? [])].map(plainWords);
    return all.find(x => names(x.value).includes(want)) ?? all.find(x => names(x.value).some(n => ` ${n} `.includes(` ${want} `)));
  }
  /** All of them are values of one label. */
  together(...names: string[]): boolean {
    const found = names.map(n => this.find(n));
    return found.every(Boolean) && new Set(found.map(f => f!.label.id)).size === 1 && new Set(found.map(f => f!.value.code)).size === names.length;
  }
  /** Two parts sit on different labels, so one line can carry both. */
  apart(a: string, b: string): boolean {
    const x = this.find(a), y = this.find(b);
    return Boolean(x && y && x.label.id !== y.label.id);
  }
  /** Adds up into the larger part: under it, or, when that part has its own balance sheet (nothing may sit under it), on a label of its own. */
  partOf(child: string, parent: string): boolean {
    return this.role(parent) === 'self-balancing' ? this.apart(child, parent) : this.inside(child, parent);
  }
  inside(child: string, parent: string): boolean {
    const c = this.find(child), p = this.find(parent);
    if (!c || !p || c.label.id !== p.label.id) return false;
    const seen = new Set<string>();
    for (let at: string | null | undefined = c.value.parent; at && !seen.has(at); at = c.label.values.find(v => v.code === at)?.parent) {
      if (at === p.value.code) return true;
      seen.add(at);
    }
    return false;
  }
  role(name: string) { return this.find(name)?.label.role; }
  /** Nothing in the labels holds these words. */
  absent(name: string): boolean { return !this.find(name) && !this.plan.labels.some(l => ` ${plainWords(l.name)} `.includes(` ${plainWords(name)} `)); }
  account(type: string, name: RegExp) { return this.plan.accounts.find(a => type.split('|').includes(a.type) && name.test(a.name)); }
  /** A label's name anywhere */
  labelNamed(name: RegExp) { return this.plan.labels.find(l => name.test(l.name) || name.test(l.id)); }
  asks(words: RegExp) { return this.plan.questions.some(q => words.test(`${q.ask} ${q.assumed ?? ''}`)); }
  /** The company may be written by its name or by its value code. */
  owner(company: RegExp, owner: RegExp, percent: number) { const named = (text: string) => `${text} ${this.plan.labels.flatMap(l => l.values).filter(v => v.code === text).map(v => v.name).join(' ')}`; return this.plan.owners.some(o => company.test(named(o.company)) && owner.test(named(o.owner)) && Math.abs(o.percent - percent) < 0.02); }

  private row(from: string) { return this.plan.oldAccounts.find(r => plainWords(r.from) === plainWords(from)); }
  /** These old accounts became one account. */
  merged(...from: string[]): boolean { const to = from.map(f => this.row(f)?.account); return to.every(Boolean) && new Set(to).size === 1; }
  kept(a: string, b: string): boolean { const x = this.row(a)?.account, y = this.row(b)?.account; return Boolean(x && y && x !== y); }
  /** The old account carries this part of the business, wherever it lives. */
  carries(from: string, name: string): boolean {
    const at = this.find(name), row = this.row(from);
    return Boolean(at && row && row.labels?.[at.label.id] === at.value.code);
  }
  /** The old account carries no value of the label this part lives on. */
  open(from: string, siblingOf: string): boolean {
    const at = this.find(siblingOf), row = this.row(from);
    return Boolean(row && (!at || !row.labels?.[at.label.id]));
  }
  /** Income less costs of one part of the business, worked out from the old figures and where the plan puts them. */
  result(name: string): number | undefined {
    const at = this.find(name);
    if (!at) return undefined;
    const under = new Set([at.value.code]);
    for (let grew = true; grew;) { grew = false; for (const v of at.label.values) if (v.parent && under.has(v.parent) && !under.has(v.code)) { under.add(v.code); grew = true; } }
    return this.old.filter(o => o.type === 'revenue' || o.type === 'expense')
      .filter(o => under.has(this.row(o.name)?.labels?.[at.label.id] ?? '')).reduce((sum, o) => sum + (o.type === 'revenue' ? o.amount : -o.amount), 0);
  }
  /** What the rules do with a bank line. */
  bank(line: string): { type?: string; name: string; labels: string[] } | undefined {
    const rule = ruleFor(this.plan, line), account = this.plan.accounts.find(a => a.code === rule?.account);
    return rule && { type: account?.type, name: account?.name ?? '', labels: Object.entries(rule.labels ?? {}).map(([id, v]) => { const l = this.plan.labels.find(x => x.id === id)?.values.find(x => x.code === v); return plainWords(`${v} ${l?.name ?? ''} ${(l?.aliases ?? []).join(' ')}`); }) };
  }
  /** The rule for this line names the part of the business. */
  bankFor(line: string, part: string, type = 'expense'): boolean {
    const hit = this.bank(line), at = this.find(part);
    return Boolean(hit && at && hit.type === type && hit.labels.some(l => ` ${l} `.includes(` ${plainWords(at.value.name)} `)));
  }
}

export interface SetupCase {
  id: string;
  /** what makes it hard */
  tests: string;
  story: string;
  files?: Array<{ name: string; text: string }>;
  old?: OldRow[];
  checks: Record<string, (v: PlanView) => unknown>;
}

export const oldFile = (name: string, rows: readonly OldRow[], currency: string) => ({
  name, text: ['Account,Type,Balance ' + currency, ...rows.map(r => `"${r.name.replaceAll('"', '""')}",${r.type},${r.amount}`)].join('\n'),
});
