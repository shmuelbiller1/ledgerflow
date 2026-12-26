/** A project keeps its history under a new name, and two projects of one name are never one row or counted twice. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jobReader, planJobName } from '../areas/work/domain/jobNames';
import { accountKeys, valuesWithProjects } from '../areas/reports/domain/labelTitles';
import { entriesByValueCode, labelValueReader } from '../lib/labelShares';
import { projectResults, resultsByProjectName } from '../lib/projectResults';
import { computeProjectProfitability } from '../lib/projectProfitability';
import type { ChartAccount, DimensionNode, Project, Transaction } from '../types';

const older = { id: 'p1', name: 'Kitchen', createdAt: '2026-01-01', budgetCents: 500 };
const newer = { id: 'p2', name: 'Kitchen', createdAt: '2026-02-01', budgetCents: 700 };
const projects = [newer, older] as unknown as Project[];
const accounts = [{ id: 'x', code: '5000', name: 'Repairs', type: 'expense', category: 'Expense' }] as unknown as ChartAccount[];
const value = (id: string, description: string, aliases: string[] = []) => ({ id, dimensionId: 'project', description, aliases }) as DimensionNode;
const cost = (amountCents: number, project: string) => ({ accountId: 'x', accountName: 'Repairs', amountCents, dimensions: { project } });

test('two projects saved with one name long ago: the name means the older, an id its own, nothing counts twice', () => {
  const entries = [{ id: 'e', date: '2026-03-01', status: 'completed', type: 'actual', currency: 'USD', lines: [cost(100, 'Kitchen'), cost(250, 'p2'), cost(-350, '')] }] as unknown as Transaction[];
  const screen = projectResults(projects, entries, accounts, [], 'USD');
  assert.deepEqual([screen.p1.expenseCents, screen.p2.expenseCents], [100, 250]);
  const rows = resultsByProjectName(entries, { accounts, projects, nodes: [], homeCurrency: 'USD' });
  assert.deepEqual(rows.filter(r => r.project).map(r => [r.project, r.expense]).sort((a, b) => Number(a[1]) - Number(b[1])), [['Kitchen', 100], ['Kitchen (2)', 250]]);
  const profit = computeProjectProfitability({ invoices: [], transactions: entries, accounts, projects, dimensionNodes: [], baseCurrency: 'USD', startDate: '2026-01-01', endDate: '2026-12-31' } as never);
  assert.deepEqual(profit.filter(r => r.project !== 'Unassigned').map(r => [r.project, r.expenseCents, r.budgetCents]).sort((a, b) => Number(a[1]) - Number(b[1])), [['Kitchen', 100, 500], ['Kitchen (2)', 250, 700]]);
});

test('a new name takes the older entries along', () => {
  const made = planJobName({ id: 'p1', name: 'Loft', before: 'Kitchen', createdAt: '2026-01-01' }, [], []);
  assert.deepEqual([made.name, made.value?.id, made.value?.description, made.value?.aliases], ['Loft', 'p1', 'Loft', ['Kitchen']]);
  const jobs = jobReader([{ ...older, name: 'Loft' }], [made.value!]);
  assert.deepEqual(['p1', 'Loft', ' kitchen ', 'Shed'].map(v => jobs.of(v)?.id), ['p1', 'p1', 'p1', undefined]);
  const again = planJobName({ id: 'p1', name: 'Kitchen', before: 'Loft' }, [], [made.value!]);
  assert.deepEqual([again.name, again.value?.aliases], ['Kitchen', ['Loft']], 'its own older name is free to take back');
});

test('a name is one project\'s own, also when another project only had it before', () => {
  const others = [{ id: 'p1', name: 'Loft' }];
  assert.equal(planJobName({ id: 'p9', name: 'loft ' }, others, []).name, 'loft (2)');
  assert.equal(planJobName({ id: 'p9', name: 'Kitchen' }, others, [value('p1', 'Loft', ['Kitchen'])]).name, 'Kitchen (2)');
  assert.equal(planJobName({ id: 'p9', name: 'Garden' }, others, [value('GRD', 'Garden')]).name, 'Garden', 'a value no project has is linked by its name');
});

test('renaming the newer of two that share a name leaves the older one its entries', () => {
  const plan = planJobName({ id: 'p2', name: 'Pantry', before: 'Kitchen', createdAt: newer.createdAt }, [older], [value('K', 'Kitchen')]);
  assert.deepEqual([plan.name, plan.value], ['Pantry', undefined]);
  const first = planJobName({ id: 'p1', name: 'Pantry', before: 'Kitchen', createdAt: older.createdAt }, [newer], [value('K', 'Kitchen')]);
  assert.deepEqual([first.value?.id, first.value?.description, first.value?.aliases], ['K', 'Pantry', ['Kitchen']]);
  assert.equal(jobReader([{ ...older, name: 'Pantry' }, newer], [first.value!]).of('Kitchen')?.id, 'p1', 'what was written stays with the older one');
});

test('an older name has one owner: the newer of two gets none of it, whichever is renamed first', () => {
  const first = planJobName({ id: 'p1', name: 'Pantry', before: 'Kitchen', createdAt: older.createdAt }, [newer], []);
  const left = jobReader([{ ...older, name: 'Pantry' }, newer], [first.value!]);
  assert.deepEqual([left.of('Kitchen')?.id, left.title(newer as never)], ['p1', 'Kitchen (2)'], 'the one still called so is told apart from the history');
  const second = planJobName({ id: 'p2', name: 'Garden', before: 'Kitchen', createdAt: newer.createdAt }, [{ ...older, name: 'Pantry' }], [first.value!]);
  assert.deepEqual([second.name, second.value], ['Garden', undefined]);
});

test('a value that was called something else than its project keeps that name too', () => {
  const plan = planJobName({ id: 'p1', name: 'Pantry', before: 'Kitchen' }, [], [value('K', 'Refit', ['Kitchen'])]);
  assert.deepEqual([plan.value?.id, plan.value?.description, plan.value?.aliases], ['K', 'Pantry', ['Kitchen', 'Refit']]);
});

test('a value read by another name of a project is that project\'s: a new project may not take it over', () => {
  const values = [value('K', 'Refit', ['Kitchen'])];
  assert.equal(planJobName({ id: 'p9', name: 'Refit' }, [older], values).name, 'Refit (2)');
  assert.equal(planJobName({ id: 'p9', name: 'k' }, [older], values).name, 'k (2)', 'nor its code');
});

test('a value written as a path under another value finds the project of that path', () => {
  const read = jobReader([{ id: 'p1', name: 'Kitchen' }, { id: 'p2', name: 'Kitchen/Phase' }], [value('K', 'Kitchen', ['Scullery'])]);
  assert.deepEqual(['K/Phase', 'Kitchen/Phase', 'Scullery/Phase', 'K', 'K/Roof'].map(text => read.of(text)?.id), ['p2', 'p2', 'p2', 'p1', undefined]);
});

test('a project without a value is known by its id, so balances kept by code still find it', () => {
  const nodes = [value('K', 'Kitchen')], entry = { id: 'e', date: '2026-03-01', status: 'completed', type: 'actual', currency: 'USD', lines: [cost(700, 'p2')] } as unknown as Transaction;
  const [coded] = entriesByValueCode([entry], 'project', valuesWithProjects(nodes, projects));
  const screen = projectResults(projects, [coded], accounts, nodes, 'USD');
  assert.deepEqual([screen.p1.expenseCents, screen.p2.expenseCents], [0, 700]);
});

test('a number made up for one of two alike is never what another project is really called', () => {
  const three = [...projects, { id: 'p3', name: 'Kitchen (2)', createdAt: '2026-03-01' }] as unknown as Project[], read = jobReader(three);
  assert.deepEqual(three.map(p => read.title(p)), ['Kitchen (3)', 'Kitchen', 'Kitchen (2)']);
  const code = labelValueReader('project', valuesWithProjects([], three));
  assert.deepEqual(['Kitchen', 'p2', 'Kitchen (2)'].map(code), ['p1', 'p2', 'p3']);
});

test('a project called by a path is one value, whichever name of the value above it is written', () => {
  const code = labelValueReader('project', valuesWithProjects([value('K', 'Kitchen', ['Scullery'])], [{ id: 'p2', name: 'Kitchen/Phase' }]));
  assert.deepEqual(['K/Phase', 'Kitchen/Phase', 'Scullery/Phase', 'p2', 'K'].map(code), ['p2', 'p2', 'p2', 'p2', 'K']);
});

test('a project called by a path keeps every way that path was written when it gets another name', () => {
  const nodes = [value('K', 'Kitchen', ['Scullery'])], plan = planJobName({ id: 'p2', name: 'Pantry', before: 'Kitchen/Phase' }, [], nodes);
  assert.deepEqual(plan.value?.aliases, ['Kitchen/Phase', 'K/Phase', 'Scullery/Phase']);
  const after = [...nodes, plan.value!], code = labelValueReader('project', valuesWithProjects(after, [{ id: 'p2', name: 'Pantry' }]));
  assert.deepEqual(['K/Phase', 'Kitchen/Phase', 'Scullery/Phase', 'Pantry', 'K'].map(code), ['p2', 'p2', 'p2', 'p2', 'K']);
  assert.equal(jobReader([{ id: 'p2', name: 'Pantry' }], after).of('K/Phase')?.id, 'p2');
});

test('a path is one value too when its project has a value of its own, however the label is spelled', () => {
  const nodes = [value('K', 'Kitchen'), value('V', 'Kitchen/Phase')].map(node => ({ ...node, dimensionId: 'Project' }));
  const all = valuesWithProjects(nodes, [{ id: 'p2', name: 'Kitchen/Phase' }, { id: 'p3', name: 'Garden' }]), code = labelValueReader('project', all);
  assert.deepEqual(['K/Phase', 'V', 'p2', 'Garden'].map(code), ['V', 'V', 'V', 'p3']);
  assert.deepEqual([...new Set(all.map(node => node.dimensionId))], ['Project']);
});

test('two projects whose ids differ only in capital letters keep their own amounts', () => {
  const two = [{ id: 'Job', name: 'Kitchen', createdAt: '2026-01-01' }, { id: 'job', name: 'Garden', createdAt: '2026-02-01' }] as unknown as Project[];
  const entries = [{ id: 'e', date: '2026-03-01', status: 'completed', type: 'actual', currency: 'USD', lines: [cost(100, 'Job'), cost(200, 'job'), cost(-300, '')] }] as unknown as Transaction[];
  const results = projectResults(two, entries, accounts, [], 'USD');
  assert.deepEqual([results.Job.expenseCents, results.job.expenseCents], [100, 200]);
});

test('a category whose code looks like an account\'s key is not that account', () => {
  const keys = accountKeys(accounts);
  assert.notEqual(keys.of('x', ''), 'account:x');
  assert.deepEqual([keys.title(keys.of('x', '')), keys.title('account:x')], ['Repairs', 'account:x']);
});
