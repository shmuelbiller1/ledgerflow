import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import CustomFieldInputs from '../components/ui/CustomFieldInputs';
import type { CustomFieldDef } from '../lib/customFields';

test('custom fields render and edit invoice, bill and journal metadata values', () => {
  const defs: CustomFieldDef[] = [
    { id: 'inv-1', entityType: 'invoice', key: 'contractRef', label: 'Contract reference', type: 'text', required: true },
    { id: 'bill-1', entityType: 'bill', key: 'leaseId', label: 'Lease ID', type: 'text' },
    { id: 'journal-1', entityType: 'journal', key: 'departmentCode', label: 'Department code', type: 'choice', choices: ['OPS', 'FIN'] },
  ];
  let invoiceValues: Record<string, unknown> = { contractRef: 'LEASE-9' };
  const { rerender } = render(<CustomFieldInputs definitions={defs} entityType="invoice" values={invoiceValues} onChange={next => { invoiceValues = next; }} />);
  assert.equal((screen.getByLabelText('Contract reference *') as HTMLInputElement).value, 'LEASE-9');
  fireEvent.change(screen.getByLabelText('Contract reference *'), { target: { value: 'LEASE-10' } });
  assert.equal(invoiceValues.contractRef, 'LEASE-10');
  rerender(<CustomFieldInputs definitions={defs} entityType="bill" values={{ leaseId: 'B-4' }} onChange={() => undefined} />);
  assert.equal((screen.getByLabelText('Lease ID') as HTMLInputElement).value, 'B-4');
  rerender(<CustomFieldInputs definitions={defs} entityType="journal" values={{ departmentCode: 'FIN' }} onChange={() => undefined} />);
  assert.equal((screen.getByLabelText('Department code') as HTMLSelectElement).value, 'FIN');
});
