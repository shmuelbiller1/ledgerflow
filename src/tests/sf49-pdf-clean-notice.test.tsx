import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PdfCleanedNotice from '../areas/platform/ui/PdfCleanedNotice';
import { loadAreaText } from '../locales/load';
import { useUIStore } from '../stores/useUIStore';

afterEach(() => {
  cleanup();
  useUIStore.setState({ language: 'en' });
});

test('SF-49 (4): the mark shows in English, Hebrew and Spanish with what was taken out and the signature note', async () => {
  await loadAreaText('he', 'common');
  await loadAreaText('es', 'common');
  const mark = { pdfCleaned: true, pdfCleanedItems: ['script', 'program-start', 'hidden-file'], pdfCleanedSigned: true };
  useUIStore.setState({ language: 'en' });
  render(<PdfCleanedNotice mark={mark} />);
  assert.ok(screen.getByText('For your security we took a program out of this PDF. A program hidden in a file can harm your computer or steal data. The pages look the same.'));
  assert.ok(screen.getByText(/a script, a program start, a hidden file/));
  assert.ok(screen.getByText('What stayed: the pages and their text, pictures and fonts.'));
  assert.ok(screen.getByText(/The signature no longer counts/));
  act(() => useUIStore.setState({ language: 'he' }));
  await waitFor(() => assert.ok(screen.getByText(/למען הביטחון שלכם/)));
  assert.ok(screen.getByText(/סקריפט/));
  assert.ok(screen.getByText(/מה נשאר/));
  assert.ok(screen.getByText(/החתימה כבר לא תקפה/));
  act(() => useUIStore.setState({ language: 'es' }));
  await waitFor(() => assert.ok(screen.getByText(/Por su seguridad/)));
  assert.ok(screen.getByText(/un script/));
  assert.ok(screen.getByText(/Lo que se quedó/));
  assert.ok(screen.getByText(/La firma ya no cuenta/));
});

test('SF-49: the notice offers the cleaned copy in English, Hebrew and Spanish', async () => {
  await loadAreaText('he', 'common');
  await loadAreaText('es', 'common');
  let downloads = 0;
  useUIStore.setState({ language: 'en' });
  render(<PdfCleanedNotice mark={{ pdfCleaned: true, pdfCleanedItems: ['script'] }} onDownload={() => { downloads++; }} downloadName="offer.pdf" />);
  const english = screen.getByRole('button', { name: 'Download cleaned copy of offer.pdf' });
  fireEvent.click(english);
  assert.equal(downloads, 1);
  act(() => useUIStore.setState({ language: 'he' }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'הורדת העותק המנוקה של offer.pdf' })));
  act(() => useUIStore.setState({ language: 'es' }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Descargar la copia limpia de offer.pdf' })));
});
