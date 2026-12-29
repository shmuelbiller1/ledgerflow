/** Opening another page by a link or notification asks before dropping a half-filled form. */
import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers/dom';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { useUnsavedChangesGuard } from '../hooks/useDialog';
import { useUIStore } from '../stores/useUIStore';

function DirtyForm() {
  useUnsavedChangesGuard(true, 'Leave?');
  return null;
}

test('goToPage keeps the form when the person says no, and leaves when they say yes', () => {
  const confirm = window.confirm;
  try {
    useUIStore.getState().goToPage({ tab: 'sales' });
    render(<DirtyForm />);
    window.confirm = () => false;
    useUIStore.getState().goToPage({ tab: 'settings', sub: 'developer' });
    assert.equal(useUIStore.getState().activeTab, 'sales');
    window.confirm = () => true;
    useUIStore.getState().goToPage({ tab: 'settings', sub: 'developer' });
    assert.equal(useUIStore.getState().activeTab, 'settings');
    assert.equal(useUIStore.getState().activeSettingsTab, 'developer');
    // inside Settings: back to the list, or another page, asks too
    window.confirm = () => false;
    useUIStore.getState().setActiveSettingsTab('');
    useUIStore.getState().goToPage({ tab: 'settings', sub: 'billing' });
    assert.equal(useUIStore.getState().activeSettingsTab, 'developer');
    // choosing Settings again in the menu, and the browser's Back button
    useUIStore.getState().setActiveTab('settings');
    assert.equal(useUIStore.getState().activeSettingsTab, 'developer');
    window.history.replaceState(null, '', '#settings');
    window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    assert.equal(useUIStore.getState().activeSettingsTab, 'developer');
    assert.equal(window.location.hash, '#settings/developer');
    window.confirm = () => true;
    useUIStore.getState().setActiveSettingsTab('');
    assert.equal(useUIStore.getState().activeSettingsTab, '');
  } finally {
    window.confirm = confirm;
    cleanup();
  }
});
