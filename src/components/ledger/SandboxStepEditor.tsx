import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import AsyncButton from '../ui/AsyncButton';
import { MoneyInput } from '../ui/MoneyInput';
import ExpandableSection from '../ui/ExpandableSection';
import { useAssistantText } from '../intelligence/assistantText';
import { useReportDates } from '../reporting/useReportDates';
import {
  billFieldsOf, editableKind, invoiceFieldsOf, journalFieldsOf, losesPaymentCurrency, matchFieldsOf, paymentFieldsOf, withBillFields, withInvoiceFields, withInvoiceItemAmount,
  withJournalFields, withMatchFields, withPaymentFields,
  type BillProposalFields, type InvoiceProposalFields, type JournalProposalFields, type MatchProposalFields, type PaymentProposalFields, type ReviewStep,
} from '../../lib/sandboxReviewContract';
import { numberedLines } from '../../areas/platform/domain/numberedLines';
import { formatCurrency } from '../../lib/moneyFormat';
import { LabelSelects } from './SandboxLabelSelects';
import { useLabelAxes } from './useLabelAxes';
import { MatchFields, PaymentFields } from './SandboxMatchFields';

interface NamedRecord { id: string; name?: string; type?: string; category?: string; code?: string }

export interface SandboxStepEditorProps {
  step: ReviewStep;
  /** The whole draft: a payment may settle a document an earlier step creates. */
  steps: ReviewStep[];
  currency: string;
  projects: NamedRecord[];
  /** The workspace's name for the project dimension (neutral label). */
  dimensionLabel?: string;
  accounts: NamedRecord[];
  busy: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSave: (input: unknown) => Promise<void>;
  onCancel: () => void;
  /** Takes the step out of the draft: the way forward for a step that has no editor. */
  onRemove: () => void;
}

/**
 * The typed proposal editor. It edits only the input held in the sandbox and sends it to the existing
 * sandbox step route; it never writes to a live entity. Untouched fields, source identity and IDs stay
 * as the assistant sent them because every save merges the edited fields into the full command input.
 */
export default function SandboxStepEditor({ step, steps, currency, projects, dimensionLabel, accounts, busy, onDirtyChange, onSave, onCancel, onRemove }: SandboxStepEditorProps) {
  const t = useAssistantText();
  const dimensionName = dimensionLabel || t('Project');
  const reportDates = useReportDates();
  const baseId = useId();
  const kind = editableKind(step.command, step.input);
  const axes = useLabelAxes();
  const billInitial = useMemo(() => billFieldsOf(step.input), [step.input]);
  const invoiceInitial = useMemo(() => invoiceFieldsOf(step.input), [step.input]);
  const journalInitial = useMemo(() => journalFieldsOf(step.input), [step.input]);
  const matchInitial = useMemo(() => matchFieldsOf(step.input), [step.input]);
  const paymentInitial = useMemo(() => paymentFieldsOf(step.input), [step.input]);
  const originalBill = useMemo(() => billFieldsOf(step.preview.originalInput), [step.preview.originalInput]);
  const lineKeys = useMemo(() => (journalInitial?.lines ?? []).map((_, position) => `${baseId}-journal-line-${position}`), [baseId, journalInitial]);
  const splitKeys = useMemo(() => (billInitial?.splits ?? []).map((_, position) => `${baseId}-bill-split-${position}`), [baseId, billInitial]);
  const itemKeys = useMemo(() => (invoiceInitial?.items ?? []).map((_, position) => `${baseId}-invoice-item-${position}`), [baseId, invoiceInitial]);
  const [bill, setBill] = useState<BillProposalFields>(() => billInitial ?? { vendorName: '', number: '', date: '', dueDate: '', amountCents: 0, currency, projectId: '', accountId: '', dimensions: {}, splits: [] });
  const [invoice, setInvoice] = useState<InvoiceProposalFields>(() => invoiceInitial ?? { customerName: '', number: '', date: '', dueDate: '', amountCents: 0, currency, items: [] });
  const [journal, setJournal] = useState<JournalProposalFields>(() => journalInitial ?? { date: '', description: '', lines: [] });
  const [match, setMatch] = useState<MatchProposalFields>(() => matchInitial ?? { bankLineId: '', transactionId: '' });
  const [payment, setPayment] = useState<PaymentProposalFields>(() => paymentInitial ?? { amountCents: null, date: null, allocations: [] });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const firstField = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const locked = saving || busy;

  /** What each kind started as, what it is now, and the command input that saves it. */
  const forms = {
    bill: { initial: billInitial, now: bill, input: () => withBillFields(step.input, bill) },
    invoice: { initial: invoiceInitial, now: invoice, input: () => withInvoiceFields(step.input, invoice) },
    journal: { initial: journalInitial, now: journal, input: () => withJournalFields(step.input, journal) },
    match: { initial: matchInitial, now: match, input: () => withMatchFields(step.input, match) },
    payment: { initial: paymentInitial, now: payment, input: () => withPaymentFields(step.input, payment) },
  };
  const form = kind ? forms[kind] : null;
  const dirty = form !== null && JSON.stringify(form.initial) !== JSON.stringify(form.now);

  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => { firstField.current?.focus(); }, [step.id]);
  useEffect(() => {
    if (busy) return;
    const timer = setTimeout(() => setRemoving(false), 0);
    return () => clearTimeout(timer);
  }, [busy]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || locked) return;
      if (!formRef.current || !(event.target instanceof Node) || !formRef.current.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel, locked]);

  if (!form) {
    return (
      <div role="group" aria-label={step.preview.title} className="mt-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
        <p className="text-sm font-medium text-[var(--text)]">{step.position}. {step.preview.title}</p>
        {step.preview.lines.length > 0 && <ul className="text-sm text-[var(--text)] list-disc ps-5">{numberedLines(step.preview.lines).map(({ key, line }) => <li key={key}>{line}</li>)}</ul>}
        <p className="text-sm text-[var(--muted)]">{t('No editor is available for this step yet. Remove it, or ask the assistant to draft it again.')}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-tonal" disabled={busy} aria-label={t('Remove this step')} onClick={() => { if (busy) return; setRemoving(true); onRemove(); }}>{busy && removing ? t('Saving…') : t('Remove this step')}</button>
          <button type="button" className="btn-tonal" onClick={onCancel}>{t('Close')}</button>
        </div>
      </div>
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || busy) return;
    setError(null);
    setSaving(true);
    try {
      const next = form.input();
      if (losesPaymentCurrency(step.command, step.input, next)) throw new Error(t('Keep an amount on at least one document: the payment takes its currency from it. To leave it out, remove this step.'));
      await onSave(next);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('Save failed; your text is kept.'));
    } finally {
      setSaving(false);
    }
  };

  const fieldLabel = (id: string, label: string) => <label htmlFor={id} className="block text-xs font-medium text-[var(--muted)] mb-1">{label}</label>;

  return (
    <form ref={formRef} onSubmit={e => void submit(e)} className="mt-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 space-y-3" aria-label={t('Edit {title}', { title: step.preview.title })}>
      <fieldset className="border-0 p-0 m-0 space-y-3">
        <legend className="sr-only">{t('Edit {title}', { title: step.preview.title })}</legend>
      {kind === 'bill' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            {fieldLabel(`${baseId}-vendor`, t('Vendor'))}
            <input ref={el => { if (el) firstField.current = el; }} id={`${baseId}-vendor`} className="input-field w-full" readOnly={locked} value={bill.vendorName} onChange={e => setBill({ ...bill, vendorName: e.target.value })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-number`, t('Bill number'))}
            <input id={`${baseId}-number`} className="input-field w-full" readOnly={locked} value={bill.number} onChange={e => setBill({ ...bill, number: e.target.value })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-date`, t('Bill date'))}
            <input id={`${baseId}-date`} type="date" className="input-field w-full" readOnly={locked} value={bill.date.slice(0, 10)} onChange={e => setBill({ ...bill, date: e.target.value })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-due`, t('Due date'))}
            <input id={`${baseId}-due`} type="date" className="input-field w-full" readOnly={locked} value={bill.dueDate.slice(0, 10)} onChange={e => setBill({ ...bill, dueDate: e.target.value })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-amount`, t('Amount'))}
            <MoneyInput id={`${baseId}-amount`} value={bill.amountCents} currency={bill.currency || currency} disabled={locked} onChange={amountCents => setBill({ ...bill, amountCents })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-currency`, t('Currency'))}
            <input id={`${baseId}-currency`} className="input-field w-full" maxLength={10} readOnly={locked} value={bill.currency} onChange={e => setBill({ ...bill, currency: e.target.value.toUpperCase() })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-project`, dimensionName)}
            {projects.length > 0 ? (
              <select id={`${baseId}-project`} className="input-field w-full" disabled={locked} value={bill.projectId} onChange={e => setBill({ ...bill, projectId: e.target.value })}>
                <option value="">{t('Choose {name}', { name: dimensionName })}</option>
                {projects.map(project => <option key={project.id} value={project.id}>{project.name || project.id}</option>)}
              </select>
            ) : (
              <input id={`${baseId}-project`} className="input-field w-full" readOnly={locked} value={bill.projectId} onChange={e => setBill({ ...bill, projectId: e.target.value })} />
            )}
          </div>
          <LabelSelects axes={axes} idPrefix={`${baseId}-label`} values={bill.dimensions} disabled={locked} className="w-full" labelClassName="block text-xs font-medium text-[var(--muted)] mb-1"
            onChange={(axis, value) => {
              const { [axis]: _old, ...rest } = bill.dimensions;
              // an empty choice is a change only when the lines had this label
              setBill({ ...bill, dimensions: value || billInitial?.dimensions[axis] ? { ...bill.dimensions, [axis]: value } : rest });
            }} />
          <div>
            {fieldLabel(`${baseId}-account`, t('Category'))}
            {accounts.length > 0 ? (
              <select id={`${baseId}-account`} className="input-field w-full" disabled={locked} value={bill.accountId} onChange={e => {
                const accountId = e.target.value;
                setBill({ ...bill, accountId, splits: bill.splits.map(row => ({ ...row, accountId })) });
              }}>
                <option value="">—</option>
                {accounts.map(account => <option key={account.id} value={account.id}>{[account.code, account.name || account.id].filter(Boolean).join(' ')}</option>)}
              </select>
            ) : (
              <input id={`${baseId}-account`} className="input-field w-full" readOnly={locked} value={bill.accountId} onChange={e => {
                const accountId = e.target.value;
                setBill({ ...bill, accountId, splits: bill.splits.map(row => ({ ...row, accountId })) });
              }} />
            )}
          </div>
        </div>
      )}

      {kind === 'bill' && bill.splits.length > 1 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-[var(--muted)]">{t('Split lines')}</p>
          {bill.splits.map((row, position) => (
            <div key={splitKeys[position]} className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
              <div>
                {fieldLabel(`${baseId}-split-${position}-account`, t('Split {number} category', { number: position + 1 }))}
                {accounts.length > 0 ? (
                  <select id={`${baseId}-split-${position}-account`} className="input-field w-full" disabled={locked} value={row.accountId} onChange={e => {
                    const splits = bill.splits.map((line, index) => index === position ? { ...line, accountId: e.target.value } : line);
                    setBill({ ...bill, accountId: splits[0]?.accountId ?? bill.accountId, splits });
                  }}>
                    <option value="">—</option>
                    {accounts.map(account => <option key={account.id} value={account.id}>{[account.code, account.name || account.id].filter(Boolean).join(' ')}</option>)}
                  </select>
                ) : (
                  <input id={`${baseId}-split-${position}-account`} className="input-field w-full" readOnly={locked} value={row.accountId} onChange={e => {
                    const splits = bill.splits.map((line, index) => index === position ? { ...line, accountId: e.target.value } : line);
                    setBill({ ...bill, accountId: splits[0]?.accountId ?? bill.accountId, splits });
                  }} />
                )}
              </div>
              <div>
                {fieldLabel(`${baseId}-split-${position}-amount`, t('Split {number} amount', { number: position + 1 }))}
                <MoneyInput id={`${baseId}-split-${position}-amount`} value={row.amountCents} currency={bill.currency || currency} disabled={locked} onChange={amountCents => {
                  const splits = bill.splits.map((line, index) => index === position ? { ...line, amountCents } : line);
                  setBill({ ...bill, splits });
                }} />
              </div>
              <div>
                {fieldLabel(`${baseId}-split-${position}-description`, t('Split {number} description', { number: position + 1 }))}
                <input id={`${baseId}-split-${position}-description`} className="input-field w-full" readOnly={locked} value={row.description} onChange={e => {
                  const splits = bill.splits.map((line, index) => index === position ? { ...line, description: e.target.value } : line);
                  setBill({ ...bill, splits });
                }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {kind === 'invoice' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            {fieldLabel(`${baseId}-customer`, t('Customer'))}
            <input ref={el => { if (el) firstField.current = el; }} id={`${baseId}-customer`} className="input-field w-full" readOnly={locked} value={invoice.customerName} onChange={e => setInvoice({ ...invoice, customerName: e.target.value })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-number`, t('Invoice number'))}
            <input id={`${baseId}-number`} className="input-field w-full" readOnly={locked} value={invoice.number} onChange={e => setInvoice({ ...invoice, number: e.target.value })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-date`, t('Bill date'))}
            <input id={`${baseId}-date`} type="date" className="input-field w-full" readOnly={locked} value={invoice.date.slice(0, 10)} onChange={e => setInvoice({ ...invoice, date: e.target.value })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-due`, t('Due date'))}
            <input id={`${baseId}-due`} type="date" className="input-field w-full" readOnly={locked} value={invoice.dueDate.slice(0, 10)} onChange={e => setInvoice({ ...invoice, dueDate: e.target.value })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-amount`, t('Amount'))}
            <MoneyInput id={`${baseId}-amount`} value={invoice.amountCents} currency={invoice.currency || currency} disabled={locked} onChange={amountCents => setInvoice({ ...invoice, amountCents })} />
          </div>
          <div>
            {fieldLabel(`${baseId}-currency`, t('Currency'))}
            <input id={`${baseId}-currency`} className="input-field w-full" maxLength={10} readOnly={locked} value={invoice.currency} onChange={e => setInvoice({ ...invoice, currency: e.target.value.toUpperCase() })} />
          </div>
        </div>
      )}

      {kind === 'invoice' && invoice.items.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-[var(--muted)]">{t('Line items')}</p>
          {invoice.items.map((row, position) => (
            <div key={itemKeys[position]} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
              <div>
                {fieldLabel(`${baseId}-item-${position}-description`, t('Item {number} description', { number: position + 1 }))}
                <input id={`${baseId}-item-${position}-description`} className="input-field w-full" readOnly={locked} value={row.description} onChange={e => {
                  const items = invoice.items.map((line, index) => index === position ? { ...line, description: e.target.value } : line);
                  setInvoice({ ...invoice, items });
                }} />
              </div>
              <div>
                {fieldLabel(`${baseId}-item-${position}-amount`, t('Item {number} amount', { number: position + 1 }))}
                <MoneyInput id={`${baseId}-item-${position}-amount`} value={row.amountCents} currency={invoice.currency || currency} disabled={locked} onChange={amountCents => {
                  const items = invoice.items.map((line, index) => index === position ? withInvoiceItemAmount(line, amountCents) : line);
                  setInvoice({ ...invoice, items });
                }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {kind === 'journal' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              {fieldLabel(`${baseId}-date`, t('Journal date'))}
              <input ref={el => { if (el) firstField.current = el; }} id={`${baseId}-date`} type="date" className="input-field w-full" readOnly={locked} value={journal.date.slice(0, 10)} onChange={e => setJournal({ ...journal, date: e.target.value })} />
            </div>
            <div>
              {fieldLabel(`${baseId}-description`, t('Description'))}
              <input id={`${baseId}-description`} className="input-field w-full" readOnly={locked} value={journal.description} onChange={e => setJournal({ ...journal, description: e.target.value })} />
            </div>
          </div>
          <div className="space-y-2">
            {journal.lines.map((line, position) => (
              <div key={lineKeys[position]} className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                <div>
                  {fieldLabel(`${baseId}-line-${position}-account`, t('Line {number}', { number: position + 1 }))}
                  <select id={`${baseId}-line-${position}-account`} className="input-field w-full" disabled={locked} value={line.accountId} onChange={e => {
                    const lines = journal.lines.map((row, i) => i === position ? { ...row, accountId: e.target.value } : row);
                    setJournal({ ...journal, lines });
                  }}>
                    <option value="">—</option>
                    {accounts.map(account => <option key={account.id} value={account.id}>{[account.code, account.name || account.id].filter(Boolean).join(' ')}</option>)}
                  </select>
                </div>
                <div>
                  {fieldLabel(`${baseId}-line-${position}-amount`, t('Debit or credit amount'))}
                  <MoneyInput id={`${baseId}-line-${position}-amount`} value={line.amountCents} currency={currency} disabled={locked} onChange={amountCents => {
                    const lines = journal.lines.map((row, i) => i === position ? { ...row, amountCents } : row);
                    setJournal({ ...journal, lines });
                  }} />
                </div>
                <div>
                  {fieldLabel(`${baseId}-line-${position}-description`, t('Description'))}
                  <input id={`${baseId}-line-${position}-description`} className="input-field w-full" readOnly={locked} value={line.description} onChange={e => {
                    const lines = journal.lines.map((row, i) => i === position ? { ...row, description: e.target.value } : row);
                    setJournal({ ...journal, lines });
                  }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {kind === 'match' && <MatchFields id={baseId} value={match} currency={currency} disabled={locked} onChange={setMatch} />}
      {kind === 'payment' && <PaymentFields id={baseId} value={payment} steps={steps} currency={currency} disabled={locked} onChange={setPayment} />}

      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
      <p className="text-xs text-[var(--muted)]">{t('The source reference is kept as it was.')}</p>

      {originalBill && <ExpandableSection title={t('Original suggestion')} className="text-xs text-[var(--muted)]">
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
          <div><dt className="font-medium">{t('Vendor')}</dt><dd>{originalBill.vendorName}</dd></div>
          <div><dt className="font-medium">{t('Bill number')}</dt><dd>{originalBill.number}</dd></div>
          <div><dt className="font-medium">{t('Bill date')}</dt><dd>{reportDates.dateText(originalBill.date)}</dd></div>
          <div><dt className="font-medium">{t('Due date')}</dt><dd>{reportDates.dateText(originalBill.dueDate)}</dd></div>
          <div><dt className="font-medium">{t('Amount')}</dt><dd className="tabular-nums"><bdi>{formatCurrency(originalBill.amountCents, originalBill.currency || currency)}</bdi></dd></div>
          <div><dt className="font-medium">{dimensionName}</dt><dd>{projects.find(project => project.id === originalBill.projectId)?.name || originalBill.projectId || t('Unassigned')}</dd></div>
        </dl>
      </ExpandableSection>}

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-tonal" onClick={onCancel} disabled={locked}>{t('Cancel')}</button>
        <AsyncButton type="submit" variant="primary" size="sm" loading={saving || busy} loadingText={t('Saving…')} aria-label={t('Save changes')}>{t('Save changes')}</AsyncButton>
      </div>
      </fieldset>
    </form>
  );
}
