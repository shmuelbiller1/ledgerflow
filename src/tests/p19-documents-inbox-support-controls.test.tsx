/**
 * #1333 P1.9 batch 4: Documents, Inbox (with the assistant/inbox cards) and Support buttons,
 * selected states and custom clickables.
 *
 * The Documents, Inbox and Support screens and cards had copies of the shared primary, tonal,
 * quiet, danger and icon button styles. They now use the shared .btn-* classes, selected toggles
 * pair .option-state with a shared button variant, the Vault card is a real button, and the two
 * dialog backdrops stay plain click-to-close elements that Tab cannot reach.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DocumentBulkBar from '../components/ui/DocumentBulkBar';
import Vault from '../components/forensics/Vault';
import DocumentEntanglement from '../components/forensics/DocumentEntanglement';
import SupportView from '../components/support/SupportView';
import { AssistantWelcome, AssistantMessage } from '../components/intelligence/AssistantMessage';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetchWithBodies } from './helpers/dom';
import { useSupportStore } from '../stores/useSupportStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { hasShared, noOld, source } from './helpers/p19SourceControls';

const selectedPair = (relativePath: string) => {
  const text = source(relativePath);
  for (const match of text.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{"([^"]*)"\})/g)) {
    const className = match[1] ?? match[2] ?? match[3] ?? '';
    if (!/\boption-state\b/.test(className)) continue;
    assert.match(className, /\bbtn-(primary|tonal|quiet|danger)\b/, `${relativePath} pairs option-state with a shared button variant: ${className}`);
  }
};

afterEach(async () => {
  cleanup();
  await getSupabase().removeAllChannels();
  getSupabase().realtime.disconnect();
});

test('P1.9 source: Documents controls use shared button variants and keep their gates', () => {
  hasShared('src/components/ui/DocumentBulkBar.tsx', 'btn-tonal', 'btn-quiet', 'btn-icon');
  noOld('src/components/ui/DocumentBulkBar.tsx', 'px-3 py-1.5 rounded-lg bg-[var(--surface)]', 'ml-auto p-1 rounded-lg');
  hasShared('src/components/common/DocumentLineEditor.tsx', 'btn-tonal', 'btn-quiet', 'btn-icon');
  noOld('src/components/common/DocumentLineEditor.tsx', 'px-2 flex items-center gap-2 text-xs font-bold text-[var(--muted)]', 'min-h-11 min-w-11 flex items-center justify-center p-2');
  hasShared('src/components/common/AttachmentsPanel.tsx', 'btn-quiet', 'btn-danger', 'btn-icon');
  noOld('src/components/common/AttachmentsPanel.tsx', 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md', 'underline min-h-11 px-2');
  hasShared('src/components/forensics/Vault.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-danger', 'btn-icon');
  hasShared('src/components/forensics/EvidenceIntakePanel.tsx', 'btn-primary', 'btn-quiet');
  hasShared('src/components/forensics/DocumentEntanglement.tsx', 'btn-primary', 'btn-tonal');
  const bulk = source('src/components/ui/DocumentBulkBar.tsx');
  assert.match(bulk, /role="toolbar"/);
  assert.match(bulk, /canAct && type === 'invoice'/);
  assert.match(bulk, /disabled=\{busy\}/);
  const vault = source('src/components/forensics/Vault.tsx');
  for (const gate of ['role="status"', 'aria-label={words(\'vault.open\', { name: docItem.name })}', 'aria-label={words(\'vault.deleteDocument\'']) {
    assert.ok(vault.includes(gate) || vault.includes(gate.replace('\'', '\'')), `Vault keeps ${gate}`);
  }
});

test('P1.9 source: Inbox and assistant card controls use shared button variants', () => {
  hasShared('src/components/ledger/InboxView.tsx', 'btn-primary', 'btn-tonal');
  noOld('src/components/ledger/InboxView.tsx', 'bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] px-5 py-2.5', 'bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] px-5 py-2.5');
  hasShared('src/components/intelligence/AssistantMessage.tsx', 'btn-quiet', 'btn-icon', 'btn-tonal');
  hasShared('src/components/intelligence/FloDraftSteps.tsx', 'btn-tonal', 'btn-primary', 'btn-quiet');
  noOld('src/components/intelligence/FloDraftSteps.tsx', 'inline-flex min-h-11 items-center gap-1 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold', 'ms-2 underline');
  hasShared('src/components/intelligence/RuleOffers.tsx', 'btn-primary', 'btn-quiet');
  hasShared('src/components/intelligence/FloMemoryOffer.tsx', 'btn-primary', 'btn-tonal');
  const inbox = source('src/components/ledger/InboxView.tsx');
  assert.match(inbox, /role="listbox"/);
  assert.match(inbox, /data-review-row/);
  assert.match(inbox, /aria-selected=\{false\}/);
});

test('P1.9 source: Support controls use shared button variants and keep their gates', () => {
  hasShared('src/components/support/SupportView.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-icon');
  noOld('src/components/support/SupportView.tsx', 'p-2 bg-[var(--brass)] text-[var(--on-brass)]', 'w-full py-4 bg-[var(--brass)]', 'border-r-4 border-r-blue-600');
  hasShared('src/components/support/HelpGuideView.tsx', 'btn-tonal', 'btn-quiet', 'link-affordance');
  noOld('src/components/support/HelpGuideView.tsx', 'min-h-11 px-4 border rounded-lg', 'bg-[var(--brass)] text-[var(--ink)] font-bold shadow-xs');
  hasShared('src/components/support/MainPathGuide.tsx', 'btn-tonal', 'link-affordance');
  noOld('src/components/support/MainPathGuide.tsx', 'className="underline"');
  hasShared('src/components/support/ScreenHelpHeader.tsx', 'btn-tonal');
  hasShared('src/components/support/ScreenTextCoverageSection.tsx', 'btn-tonal');
  hasShared('src/components/support/TestEnvironmentBanner.tsx', 'btn-quiet');
  hasShared('src/components/support/WhatsNewPanel.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-icon');
  noOld('src/components/support/WhatsNewPanel.tsx', 'min-h-11 px-4 py-2 rounded-xl');
  const support = source('src/components/support/SupportView.tsx');
  assert.match(support, /\{!isAdmin && \(/);
  assert.match(support, /\{canTriage && \(/);
  assert.match(support, /type="submit"[\s\S]*?btn-primary w-full py-4/);
  assert.match(support, /type="submit"[\s\S]*?btn-tonal btn-icon h-12 w-12/);
  assert.match(support, /updateStatus\('resolved'\)/);
  assert.match(support, /updateStatus\('closed'\)/);
});

test('P1.9 source: selected controls pair option-state with a shared button variant', () => {
  for (const file of [
    'src/components/support/SupportView.tsx',
    'src/components/support/HelpGuideView.tsx',
    'src/components/support/HelpLanguagePicker.tsx',
    'src/components/support/AccessibilityAndLanguagePanel.tsx',
    'src/components/support/FirstMonthOnboardingHub.tsx',
    'src/components/support/GuestCountrySamplePicker.tsx',
    'src/components/support/ReleaseNotes.tsx',
    'src/components/intelligence/AssistantMessage.tsx',
  ]) selectedPair(file);
  const support = source('src/components/support/SupportView.tsx');
  assert.match(support, /aria-pressed=\{adminFilter === f\}/);
  assert.match(support, /aria-pressed=\{tagFilter === 'all'\}/);
  assert.match(support, /aria-current=\{selectedTicketId === ticket.id \? 'true' : undefined\}/);
  const guide = source('src/components/support/HelpGuideView.tsx');
  assert.match(guide, /aria-pressed=\{activeCategory === cat\}/);
  assert.match(guide, /aria-pressed=\{isSelected\}/);
  const vault = source('src/components/forensics/Vault.tsx');
  assert.match(vault, /aria-pressed=\{filterTag === tag \|\| \(tag === 'all' && !filterTag\)\}/);
});

test('P1.9 source: custom clickables became real buttons without losing the click anywhere behaviour', () => {
  const vault = source('src/components/forensics/Vault.tsx');
  assert.equal(vault.includes('onClick={() => selectDoc(docItem)}'), true);
  assert.match(vault, /<button\s+type="button"\s+aria-label=\{words\('vault\.open'/);
  assert.doesNotMatch(vault, /<motion\.div[\s\S]{0,160}onClick=/);
  for (const file of ['src/components/forensics/Vault.tsx', 'src/components/forensics/DocumentEntanglement.tsx']) {
    const text = source(file);
    assert.match(text, /<div role="presentation" aria-hidden="true"[^>]*onClick=/);
    assert.doesNotMatch(text, /<button type="button" tabIndex=\{-1\} aria-hidden="true"/);
  }
  const entanglement = source('src/components/forensics/DocumentEntanglement.tsx');
  assert.match(entanglement, /aria-label=\{t\('documentEntanglement\.reject'\)\}/);
  assert.match(entanglement, /aria-label=\{t\('documentEntanglement\.commitLedger'\)\}/);
});

describe('P1.9 rendering: shared primitives keep their behaviour', () => {
  test('DocumentBulkBar renders shared tonal actions and a shared quiet icon clear button', async () => {
    setComponentWorkspace();
    stubFetchWithBodies(200, {});
    URL.createObjectURL = () => 'blob:zip';
    URL.revokeObjectURL = () => {};
    let cleared = 0;
    render(<DocumentBulkBar type="invoice" noun="invoice" ids={['i1', 'i2']} workspaceId="w1" onClear={() => { cleared++; }} />);
    for (const name of [/Download PDFs/, 'Clear selection']) {
      const button = screen.getByRole('button', { name });
      assert.match(button.className, /\bbtn-(tonal|quiet)\b/);
    }
    assert.match(screen.getByRole('button', { name: 'Clear selection' }).className, /\bbtn-quiet\b[\s\S]*\bbtn-icon\b|\bbtn-icon\b[\s\S]*\bbtn-quiet\b/);
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    assert.equal(cleared, 1);
  });

  test('DocumentEntanglement backdrop is not a focus target and still closes on click or Escape', () => {
    let closed = 0;
    const parsedData = {
      vendorName: 'Acme',
      date: '2026-11-19',
      totalAmountCents: 1000,
      taxAmountCents: 0,
      currency: 'USD',
      lineItems: [{ description: 'Item', amountCents: 1000, categorySuggestion: 'Supplies' }],
      confidenceScore: 95,
    };
    render(<DocumentEntanglement isOpen onClose={() => { closed += 1; }} onVerify={() => {}} parsedData={parsedData} />);
    const dialog = screen.getByRole('dialog');
    assert.notEqual(document.activeElement?.getAttribute('aria-hidden'), 'true');
    const backdrop = dialog.querySelector('[role="presentation"][aria-hidden="true"]') as HTMLElement | null;
    assert.ok(backdrop, 'the dialog has a plain backdrop');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    assert.equal(closed, 1);
    fireEvent.click(backdrop);
    assert.equal(closed, 2);
  });

  test('Vault cards are real buttons, the backdrop closes on click and is not a focus target', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ transactions: [], accounts: [] });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/rest/v1/documents')) {
        return Response.json([{ id: 'd1', updated_at: '2026-10-01T00:00:00.000Z', data: {
          workspaceId: 'component-workspace', uid: 'test-user', name: 'receipt.pdf',
          fileUrl: 'data:application/pdf;base64,JVBERi0xLjQK', mimeType: 'application/pdf', sizeBytes: 100, createdAt: '2026-10-01T00:00:00.000Z',
        } }]);
      }
      return Response.json({});
    }) as typeof fetch;
    render(<Vault />);
    await waitFor(() => assert.ok(screen.getByText('receipt.pdf')));
    const open = screen.getByRole('button', { name: 'Open receipt.pdf' });
    assert.equal(open.tagName, 'BUTTON');
    assert.match(open.className, /absolute inset-0 z-0/);
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog');
    assert.notEqual(document.activeElement?.getAttribute('aria-hidden'), 'true');
    const backdrop = dialog.querySelector('[role="presentation"][aria-hidden="true"]') as HTMLElement | null;
    assert.ok(backdrop, 'the drawer has a plain backdrop');
    await act(async () => { fireEvent.click(backdrop); });
    await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
    fireEvent.click(screen.getByRole('button', { name: 'Open receipt.pdf' }));
    const close = screen.getByRole('button', { name: 'Close document details' });
    assert.match(close.className, /\bbtn-quiet\b/);
    assert.match(close.className, /\bbtn-icon\b/);
    await act(async () => { fireEvent.click(close); });
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Close document details' }), null));
  });

  test('Support filter chips, priority options and the create form use shared variants with their submit types and gates', async () => {
    setComponentWorkspace('owner');
    useSupportStore.setState({ tickets: [], messages: [], selectedTicketId: null });
    globalThis.fetch = (async () => Response.json([])) as typeof fetch;
    render(<SupportView />);
    const all = screen.getByRole('button', { name: 'All' });
    assert.equal(all.getAttribute('aria-pressed'), 'true');
    assert.match(all.className, /\boption-state\b/);
    assert.match(all.className, /\bbtn-tonal\b/);
    const open = screen.getByRole('button', { name: 'Open' });
    assert.equal(open.getAttribute('aria-pressed'), 'false');
    fireEvent.click(open);
    assert.equal(open.getAttribute('aria-pressed'), 'true');
    const create = screen.getByRole('button', { name: 'Create support ticket' });
    assert.match(create.className, /\bbtn-tonal\b/);
    assert.match(create.className, /\bbtn-icon\b/);
    fireEvent.click(create);
    for (const name of ['Low', 'Normal', 'High']) {
      const option = screen.getByRole('button', { name });
      assert.equal(option.getAttribute('type'), 'button');
      assert.match(option.className, /\boption-state\b/);
      assert.match(option.className, /\bbtn-tonal\b/);
    }
    const submit = screen.getByRole('button', { name: 'Create Ticket' });
    assert.equal(submit.getAttribute('type'), 'submit');
    assert.match(submit.className, /\bbtn-primary\b/);
  });

  test('Assistant answer and welcome cards use shared quiet icon buttons and tonal prompts', () => {
    setComponentWorkspace('owner');
    render(<>
      <AssistantWelcome onPick={() => {}} canDraft={false} />
      <AssistantMessage workspaceId="w1" message={{
        id: 1, role: 'assistant', text: 'Books say hello', page: undefined,
        executionId: 'run-1',
      }} />
    </>);
    const helpful = screen.getByRole('button', { name: 'Helpful' });
    assert.match(helpful.className, /\boption-state\b/);
    assert.match(helpful.className, /\bbtn-quiet\b/);
    assert.match(helpful.className, /\bbtn-icon\b/);
    assert.equal(helpful.getAttribute('aria-pressed'), 'false');
    const copy = screen.getByRole('button', { name: 'Copy this answer' });
    assert.match(copy.className, /\bbtn-quiet\b/);
    assert.match(copy.className, /\bbtn-icon\b/);
    const prompt = screen.getAllByRole('button')[0];
    assert.match(prompt.className, /\bbtn-tonal\b/);
  });
});
