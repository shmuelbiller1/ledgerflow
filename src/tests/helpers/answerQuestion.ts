import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

/** Answers the app's own question window (`askFor`): types `text` and presses its button, or closes it for null. Returns what it asked. */
export async function answerQuestion(text: string | null): Promise<string> {
  const box = await screen.findByRole('textbox', { name: (_name, element) => Boolean(element.closest('.z-\\[700\\]')) }, { timeout: 10_000 });
  const dialog = box.closest<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error('No question window');
  const asked = dialog.querySelector('h2')?.textContent ?? '';
  await act(async () => {
    if (text !== null) fireEvent.change(box, { target: { value: text } });
    fireEvent.click(text === null ? within(dialog).getByRole('button', { name: 'Cancel' }) : dialog.querySelector('button[type="submit"]')!);
  });
  if (!within(dialog).queryByRole('alert')) await waitFor(() => { if (dialog.isConnected) throw new Error('The question window is still open'); });
  return asked;
}
