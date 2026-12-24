/**
 * Behavioural proofs for the design-system PR #1457 review findings.
 * Each test renders the real component and checks the user-visible result, not only source strings.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import AssetBarcode from '../components/assets/AssetBarcode';
import CategoryWhyPopover from '../components/common/CategoryWhyPopover';
import SavedViewsManagerModal from '../components/ui/SavedViewsManagerModal';
import InlineEdit from '../components/ui/InlineEdit';
import { transactionRowHeight } from '../lib/transactionColumns';
import { MatchingEngine } from '../lib/MatchingEngine';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';

afterEach(() => cleanup());

describe('PR #1457 review regressions', () => {
  test('AssetBarcode draws black-on-white bars with distinct theme-independent fills', () => {
    render(<AssetBarcode tag="AT-0001" />);
    const svg = screen.getByRole('img', { name: 'Code 128 barcode of AT-0001' });
    const rects = [...svg.querySelectorAll('rect')];
    assert.ok(rects.length > 2, 'the symbol has a background and multiple bars');
    assert.equal(rects[0].getAttribute('fill'), 'var(--paper)', 'background uses the print paper token');
    assert.ok(rects.slice(1).every(rect => rect.getAttribute('fill') === 'var(--paper-ink)'), 'bars use paper ink');
    assert.notEqual(rects[0].getAttribute('fill'), rects[1].getAttribute('fill'), 'background and bars are visibly different');
  });

  test('CategoryWhyPopover confidence badges pair each filled background with its on-colour', async () => {
    const original = MatchingEngine.prototype.debugResolveCategory;
    try {
      for (const [confidence, layer, expected] of [
        [0.82, 'Rule: test', { label: 'Confident (82%)', bg: 'bg-[var(--pos)]', fg: 'text-[var(--on-pos)]' }],
        [0.52, 'Learned from your earlier entries', { label: 'Weak Evidence (52%)', bg: 'bg-[var(--warn)]', fg: 'text-[var(--on-warn)]' }],
      ] as const) {
        MatchingEngine.prototype.debugResolveCategory = () => ({
          accountName: 'Office supplies', layer, confidence,
        });
        const view = render(<CategoryWhyPopover description="Paper and pens" />);
        fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
        const badge = screen.getByText(expected.label, { exact: true });
        assert.match(badge.className, new RegExp(expected.bg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.match(badge.className, new RegExp(expected.fg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.doesNotMatch(badge.className, new RegExp(`${expected.bg}\\s+text-\\[var\\(--(pos|warn)\\)\\]`));
        view.unmount();
      }
    } finally {
      MatchingEngine.prototype.debugResolveCategory = original;
    }
  });

  test('SavedViewsManager keeps nine distinct preset colours and selects one at a time', async () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ transactions: [], accounts: [], invoices: [], bills: [] });
    globalThis.fetch = (async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    await act(async () => { render(<SavedViewsManagerModal isOpen onClose={() => {}} />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create Custom View' })); });
    const group = screen.getByRole('group', { name: 'Badge color' });
    const buttons = [...group.querySelectorAll<HTMLButtonElement>('button')];
    assert.equal(buttons.length, 9, 'all nine saved-view colour presets stay selectable');
    const fills = buttons.map(button => button.style.backgroundColor);
    assert.equal(new Set(fills).size, 9, 'every preset paints a different colour');
    assert.ok(fills.every(Boolean), 'every preset has a concrete colour');
    const pressed = () => buttons.filter(button => button.getAttribute('aria-pressed') === 'true');
    assert.equal(pressed().length, 1, 'a new view starts with one selected preset');
    assert.equal(pressed()[0].getAttribute('aria-label'), 'Colour #3b82f6', 'the default new-view colour is the blue preset');
    fireEvent.click(group.querySelector('button[aria-label="Colour #ef4444"]')!);
    assert.equal(pressed().length, 1, 'choosing another preset leaves only one selected');
    assert.equal(pressed()[0].getAttribute('aria-label'), 'Colour #ef4444');
  });

  test('virtualized transaction rows fit the shared inline editor height in compact and Pro modes', async () => {
    assert.equal(transactionRowHeight(false, false), 52);
    assert.equal(transactionRowHeight(true, false), 44);
    assert.equal(transactionRowHeight(false, true), 44);
    assert.equal(transactionRowHeight(true, true), 44);
    render(<InlineEdit value="Office supplies" label="Description" onSave={() => {}} />);
    fireEvent.click(screen.getByTitle('Click to edit description'));
    const input = screen.getByLabelText('Description');
    assert.ok(input.classList.contains('input-field'), 'the inline editor uses the shared 44px field class');
    assert.ok(transactionRowHeight(true, false) >= 44, 'compact virtual rows leave room for the shared editor');
  });
});
