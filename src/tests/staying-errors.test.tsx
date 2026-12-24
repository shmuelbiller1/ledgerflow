import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { AppMessages } from '../components/AppMessages';
import { closeSeenErrors } from '../lib/stayingErrors';

const shown = () => toast.getToasts().map(t => ('title' in t ? [t.title, t.duration] : []));

describe('P2-27: messages', () => {
  afterEach(() => { toast.dismiss(); cleanup(); });

  test('an error stays until it is closed, twice the same is one message, and good news leaves by itself', async () => {
    render(<AppMessages />);
    act(() => { toast.error('The bill was not saved'); toast.error('The bill was not saved'); toast.success('Saved'); });
    assert.deepEqual(shown().sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [['Saved', undefined], ['The bill was not saved', Infinity]]);
    await waitFor(() => assert.equal(screen.getAllByText('The bill was not saved').length, 1));
    assert.ok(screen.getAllByRole('button', { name: 'Close message' }).length > 0);
  });

  test('on another page an error that was seen is closed, one that has only just appeared stays', () => {
    render(<AppMessages />);
    act(() => { toast.error('No connection'); });
    act(() => closeSeenErrors());
    assert.equal(shown().length, 1);
    act(() => closeSeenErrors(Date.now() + 5000));
    assert.equal(shown().length, 0);
  });

  test('a caller that names its own time or id keeps it', () => {
    render(<AppMessages />);
    act(() => { toast.error('Short', { duration: 2000, id: 'mine' }); });
    assert.deepEqual(toast.getToasts().map(t => [t.id, 'duration' in t && t.duration]), [['mine', 2000]]);
  });
});
