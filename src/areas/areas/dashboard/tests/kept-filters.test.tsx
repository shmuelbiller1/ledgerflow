import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { useKeptState } from '../hooks/useKeptState';
import { useAuthStore } from '../stores/useAuthStore';

function List() {
  const [search, setSearch] = useKeptState('test.search', '');
  return <input aria-label="Search" value={search} onChange={event => setSearch(event.target.value)} />;
}
const open = (workspaceId: string, uid = 'person-1') => useAuthStore.setState({ user: { uid } as never, currentWorkspaceId: workspaceId });
const box = () => screen.getByLabelText<HTMLInputElement>('Search');

describe('EASY-6: what narrowed a list is there after another page', () => {
  afterEach(cleanup);

  test('it comes back, and an emptied box stays empty', () => {
    open('books-1');
    render(<List />);
    fireEvent.change(box(), { target: { value: 'printer paper' } });
    cleanup();
    render(<List />);
    assert.equal(box().value, 'printer paper');
    fireEvent.change(box(), { target: { value: '' } });
    cleanup();
    render(<List />);
    assert.equal(box().value, '');
  });

  test('other books and another person never see it, also when the list stays on the screen', () => {
    open('books-1');
    render(<List />);
    fireEvent.change(box(), { target: { value: 'private name' } });
    act(() => open('books-2'));
    assert.equal(box().value, '');
    fireEvent.change(box(), { target: { value: 'second' } });
    act(() => open('books-1'));
    assert.equal(box().value, 'private name');
    act(() => open('books-2'));
    assert.equal(box().value, 'second');
    act(() => open('books-1', 'person-2'));
    assert.equal(box().value, '');
    act(() => open('books-1')); // the first person signs in again: nothing was left on the computer
    assert.equal(box().value, '');
  });
});
