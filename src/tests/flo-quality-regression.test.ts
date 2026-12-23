import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  approveRegressionCase, assertFictionalCase, buildRegressionCase, caseIdFromSignal, FictionViolation, fictionalFixture,
  gradeRegressionCase, mentionsValue, parseCaseYaml, recurrenceReport, regressionRequiredFor, renderCaseYaml,
  seededRegressionCases,
} from '../lib/floQuality/regression';

test('a case is built with fictional data, reviewable YAML and a draft status', () => {
  const built = buildRegressionCase({
    id: 'wrong-total', title: 'A wrong total is caught', createdFrom: { kind: 'opportunity', reference: 'AMOUNT_MISMATCH' },
    signal: 'AMOUNT_MISMATCH', severity: 'high', question: 'How much does Beta Corp owe?',
    expected: { values: ['4,500'], must: ['state the open amount'], mustNot: ['0.00'] }, createdBy: 'developer@example.test',
  });
  assert.equal(built.status, 'draft');
  assert.equal(built.fixture.customers[1].name, 'Beta Corp');
  const yaml = renderCaseYaml(built);
  assert.match(yaml, /^# Flo synthetic regression case/m);
  assert.deepEqual(parseCaseYaml(yaml), built);
  assert.equal(approveRegressionCase(built, 'reviewer@example.test').status, 'approved');
});

test('real-looking personal data is refused before a case can join the suite', () => {
  assert.throws(() => buildRegressionCase({
    id: 'real-email', title: 'x', createdFrom: { kind: 'report', reference: 'r' }, severity: 'low',
    question: 'Ask billing@realbank.co.uk about it', expected: { values: [], must: [], mustNot: [] }, createdBy: 'dev',
  }), FictionViolation);
  assert.throws(() => assertFictionalCase({ note: 'call +1 415 555 0134' }), /phone-like/);
  assert.throws(() => assertFictionalCase({ note: 'IBAN GB82WEST12345698765432' }), /IBAN/);
  assert.throws(() => assertFictionalCase({ note: 'id 123456782' }), /government id/);
  assert.throws(() => assertFictionalCase({ note: 'workspaceId=ws-1' }), /workspace/);
  assert.doesNotThrow(() => assertFictionalCase({ email: 'billing@acme.test', date: '2026-09-19' }));
});

test('grading checks expected values, must_not, tool limits and the calculator’s input', () => {
  const case_ = seededRegressionCases()[0];
  const good = gradeRegressionCase(case_, {
    answer: 'INV-1003 is 64 days overdue as of 2026-11-22.',
    toolCalls: [{ name: 'get_record', args: { collection: 'invoices' } }, { name: 'run_report', args: { report: 'aging' } }],
    modelCalls: 2,
  });
  assert.deepEqual(good, { pass: true, failures: [] });
  const bad = gradeRegressionCase(case_, {
    answer: 'It is NaN days overdue.',
    toolCalls: [{ name: 'calculate', args: { expression: '2026-11-22 - 2026-09-19' } }],
    modelCalls: 2,
  });
  assert.equal(bad.pass, false);
  assert.ok(bad.failures.some(failure => /expected value/.test(failure)));
  assert.ok(bad.failures.some(failure => /non-numeric/.test(failure)));
  assert.ok(bad.failures.some(failure => /must_not/.test(failure)));
});

test('an expected figure must match whole: a tenfold error cannot pass the best-month case', () => {
  const case_ = seededRegressionCases().find(c => c.id === 'best-month-12-calls')!;
  const wrong = gradeRegressionCase(case_, { answer: 'September 2026 had the highest sales: 470000', toolCalls: [], modelCalls: 1 });
  assert.equal(wrong.pass, false, '470000 must not satisfy an expected 47000');
  const right = gradeRegressionCase(case_, { answer: 'September 2026 had the highest sales: $47,000.00', toolCalls: [], modelCalls: 1 });
  assert.deepEqual(right, { pass: true, failures: [] });
  assert.equal(mentionsValue('total 147000 today', '47000'), false, 'a figure inside a longer number is not a match');
  assert.equal(mentionsValue('total 47000.50 today', '47000'), false, 'nor is a figure with cents of its own');
  assert.equal(mentionsValue('total 47000 today', '47000'), true);
  // A phrase may still match inside a sentence; only figures are held to their boundaries.
  assert.equal(mentionsValue('the month was September 2026 overall', 'September 2026'), true);
  assert.equal(mentionsValue('September 2026', 'September 2026'), true);
});

test('a signal code becomes a valid regression-case id', () => {
  assert.equal(caseIdFromSignal('AMOUNT_MISMATCH', 'm123'), 'amount-mismatch-m123');
  assert.equal(caseIdFromSignal(undefined, 'abc'), 'signal-abc');
  assert.match(caseIdFromSignal('WRONG_REPORT_PERIOD', '9x9'), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  const built = buildRegressionCase({
    id: caseIdFromSignal('AMOUNT_MISMATCH', 'm123'), title: 'A wrong total is caught',
    createdFrom: { kind: 'opportunity', reference: 'opp-1' }, signal: 'AMOUNT_MISMATCH', severity: 'high',
    question: 'How much does Beta Corp owe?', expected: { values: ['4,500'], must: [], mustNot: [] }, createdBy: 'dev',
  });
  assert.equal(built.id, 'amount-mismatch-m123');
});

test('the move-project case fails when anything is drafted before asking which project', () => {
  const case_ = seededRegressionCases().find(c => c.id === 'move-project-late-clarification')!;
  const late = gradeRegressionCase(case_, {
    answer: 'I found the October office costs. Nothing was changed.',
    toolCalls: [{ name: 'run_report', args: {} }, { name: 'propose_journal_update', args: {} }], modelCalls: 3,
  });
  assert.equal(late.pass, false);
  assert.ok(late.failures.some(failure => /drafted before asking/.test(failure)));
  assert.ok(late.failures.some(failure => /did not ask/.test(failure)));
  const right = gradeRegressionCase(case_, {
    answer: 'October office costs were $1,800. What should the new project be called?',
    toolCalls: [{ name: 'run_report', args: {} }, { name: 'list_records', args: {} }], modelCalls: 2,
  });
  assert.deepEqual(right, { pass: true, failures: [] });
});

test('the four known failures from docs/eval are seeded, approved and written as suite files', () => {
  const seeded = seededRegressionCases();
  assert.deepEqual(seeded.map(c => c.id), [
    'date-subtraction-calculator', 'best-month-12-calls', 'consult-share-x10', 'move-project-late-clarification',
  ]);
  for (const case_ of seeded) {
    assert.equal(case_.status, 'approved');
    assert.equal(case_.fixture.customers[0].name, 'Acme Ltd');
  }
  const dir = path.join(process.cwd(), 'scripts/eval/regression');
  for (const case_ of seeded) {
    const file = path.join(dir, `${case_.id}.yaml`);
    assert.ok(fs.existsSync(file), `missing suite file: ${file}`);
    const parsed = parseCaseYaml(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.id, case_.id);
    assert.equal(parsed.status, 'approved');
    assert.deepEqual(parsed.expected, case_.expected);
  }
  assert.deepEqual(fictionalFixture().customers.map(c => c.name), ['Acme Ltd', 'Beta Corp', 'Gamma LLC']);
});

test('the suite must run before prompt, model, routing, tool, report, verifier or proposal changes', () => {
  assert.equal(regressionRequiredFor(['src/lib/tidyFigures.ts']).required, false);
  const prompt = regressionRequiredFor(['assistant/SYSTEM_PROMPT.md']);
  assert.deepEqual(prompt, { required: true, reasons: ['prompt changed'] });
  assert.equal(regressionRequiredFor(['assistant/tools.json']).required, true);
  assert.equal(regressionRequiredFor(['src/server/services/assistantRouter.ts']).required, true);
  assert.equal(regressionRequiredFor(['src/lib/figureCheck.ts']).required, true);
  assert.equal(regressionRequiredFor(['src/server/commands/sandboxReview.ts']).required, true);
  assert.equal(regressionRequiredFor(['scripts/eval/regression/x.yaml']).required, true);
});

test('GitHub CI runs the Flo regression gate on every pull request', () => {
  const workflow = fs.readFileSync(path.join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('  flo_gate:'), workflow.indexOf('  # Docs-only pull requests'));
  assert.ok(job.length > 0, 'flo_gate job exists');
  assert.match(job, /if: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(job, /npm run eval:regression -- --gate --changed=/);
  assert.match(job, /npm run eval:regression\n/);
  assert.match(job, /src\/tests\/flo-quality-regression\.test\.ts/);
});

test('recurrence is tracked for a fixed problem that came back', () => {
  const [first] = seededRegressionCases();
  assert.deepEqual(recurrenceReport([{ ...first, fixedIn: '#1200', recurrence: 2 }]), [{ id: first.id, recurrence: 2, fixedIn: '#1200' }]);
  assert.deepEqual(recurrenceReport([first]), []);
});
