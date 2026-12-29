/** Settings by category: groups closed first, one page at a time, More for long groups, search across closed groups. */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Settings from '../components/platform/Settings';
import { useUIStore } from '../stores/useUIStore';
import { SETTINGS_TABS_REGISTRY } from '../config/registry';

const GROUP_IDS = ['workspace', 'accounting', 'documents', 'automation', 'data'];

describe('Settings by category', () => {
  beforeEach(() => {
    useUIStore.setState({ activeTab: 'settings', activeSettingsTab: '', language: 'en', reduceMotion: true });
  });
  afterEach(() => {
    cleanup();
    useUIStore.setState({ activeTab: 'dashboard', activeSettingsTab: '', language: 'en' });
  });
  const renderSettings = async () => { await act(async () => { render(<Settings />); }); };

  test('opening Settings shows only the five groups, all closed with a right arrow', async () => {
    await renderSettings();
    assert.equal(screen.queryByRole('region'), null, 'no setting page is open');
    for (const id of GROUP_IDS) {
      const group = screen.getByTestId(`settings-group-${id}`);
      assert.equal(group.hasAttribute('open'), false, `${id} starts closed`);
      assert.ok(group.querySelector('.lucide-chevron-right'), `${id} has the closed arrow`);
      assert.equal(group.querySelector('.lucide-chevron-down'), null);
    }
    const names = GROUP_IDS.map(id => screen.getByTestId(`settings-group-${id}`).querySelector('summary')?.textContent || '');
    assert.match(names[0], /Workspace/);
    assert.match(names[1], /Accounting/);
    assert.match(names[2], /Documents and sales/);
    assert.match(names[3], /Automation/);
    assert.match(names[4], /Data and developer/);
    for (const text of names) assert.ok(text.length > 20, 'each group says what is in it');
    assert.equal(screen.getByTestId('settings-group-workspace').querySelector('summary')?.getAttribute('aria-expanded'), null, 'native summary owns expanded state');
  });

  test('the closed arrow turns left in Hebrew and down when a group opens', async () => {
    useUIStore.setState({ language: 'he' });
    await renderSettings();
    const closed = screen.getByTestId('settings-group-workspace').querySelector('.lucide-chevron-right');
    assert.ok(closed?.classList.contains('rtl:rotate-180'), 'Hebrew closed arrow points left');
    await act(async () => { fireEvent.click(screen.getByTestId('settings-group-workspace').querySelector('summary')!); });
    const group = screen.getByTestId('settings-group-workspace');
    assert.equal(group.hasAttribute('open'), true);
    assert.ok(group.querySelector('.lucide-chevron-down'), 'open group points down');
    assert.equal(screen.queryByRole('region'), null, 'opening a group does not open a setting page');
  });

  test('Documents and sales keeps eight choices and puts the two rare ones under More', async () => {
    await renderSettings();
    const group = screen.getByTestId('settings-group-documents');
    await act(async () => { fireEvent.click(group.querySelector('summary')!); });
    const more = within(group).getByTestId('settings-more-documents');
    assert.equal(more.hasAttribute('open'), false, 'More starts closed');
    const moreButtons = within(more).getAllByRole('button');
    assert.deepEqual(moreButtons.map(button => button.getAttribute('data-setting-id')), ['price-list-import', 'stages']);
    const allButtons = within(group).getAllByRole('button');
    assert.equal(allButtons.length, 10);
    assert.equal(allButtons.length - moreButtons.length, 8, 'eight choices stay in the group itself');
  });

  test('choosing a setting opens that one page at the top with a way back; desktop keeps only its group open', async () => {
    await renderSettings();
    await act(async () => { fireEvent.click(screen.getByTestId('settings-group-workspace').querySelector('summary')!); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Security' })); });
    assert.equal(useUIStore.getState().activeSettingsTab, 'security');
    assert.equal(useUIStore.getState().activeTab, 'settings');
    const region = screen.getByRole('region', { name: 'Security settings' });
    assert.equal(region.id, 'settings-panel');
    assert.ok(screen.getByTestId('settings-back'), 'a way back to the groups is visible');
    for (const id of GROUP_IDS) {
      const group = screen.getByTestId(`settings-group-${id}`);
      assert.equal(group.hasAttribute('open'), id === 'workspace', `only the page's own group is open: ${id}`);
    }
    await act(async () => { fireEvent.click(screen.getByTestId('settings-back')); });
    assert.equal(useUIStore.getState().activeSettingsTab, '');
    assert.equal(screen.queryByRole('region'), null);
    for (const id of GROUP_IDS) assert.equal(screen.getByTestId(`settings-group-${id}`).hasAttribute('open'), false, `${id} closed after going back`);
    assert.equal(document.activeElement?.tagName, 'H1', 'focus moves back to the Settings heading');
  });

  test('search finds every setting, including ones inside closed groups, and opens the page', async () => {
    await renderSettings();
    const input = screen.getByLabelText('Search settings');
    await act(async () => { fireEvent.change(input, { target: { value: 'price list import' } }); });
    assert.ok(screen.getByRole('heading', { name: 'Documents and sales' }), 'the match is listed under its group while the group view is closed');
    const result = screen.getByRole('button', { name: 'Import price lists' });
    await act(async () => { fireEvent.click(result); });
    assert.equal(useUIStore.getState().activeSettingsTab, 'price-list-import');
    assert.ok(screen.getByRole('region', { name: 'Import price lists settings' }));
    assert.equal((input as HTMLInputElement).value, '', 'choosing a result clears the search');

    await act(async () => { fireEvent.click(screen.getByTestId('settings-back')); });
    for (const tab of SETTINGS_TABS_REGISTRY) {
      await act(async () => { fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: tab.id } }); });
      const button = screen.getByRole('button', { name: (tab.label as Record<string, string>)[useUIStore.getState().language] || tab.label.en });
      assert.ok(button, `${tab.id} is found by search`);
      await act(async () => { fireEvent.click(button); });
      assert.equal(useUIStore.getState().activeSettingsTab, tab.id);
      assert.ok(screen.getByRole('region', { name: `${(tab.label as Record<string, string>)[useUIStore.getState().language] || tab.label.en} settings` }));
      await act(async () => { fireEvent.click(screen.getByTestId('settings-back')); });
    }
  });

  test('going to Settings resets to groups; a setting link opens its page', () => {
    useUIStore.setState({ activeTab: 'dashboard', activeSettingsTab: 'appearance' });
    useUIStore.getState().setActiveTab('settings');
    assert.equal(useUIStore.getState().activeSettingsTab, '');
    useUIStore.getState().goToPage({ tab: 'settings', sub: 'security' });
    assert.equal(useUIStore.getState().activeTab, 'settings');
    assert.equal(useUIStore.getState().activeSettingsTab, 'security');
    useUIStore.getState().setActiveSettingsTab('');
    assert.equal(useUIStore.getState().activeSettingsTab, '');
  });
});
