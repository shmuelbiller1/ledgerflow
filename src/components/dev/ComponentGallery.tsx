/**
 * D-25 (tracker BP-04) "Storybook-lite": the shared UI pieces on one page, in the light and the dark theme
 * side by side, so a change to a shared piece can be looked at in both before it ships. Opened at
 * /dev/components in development builds only (App.tsx mounts it behind import.meta.env.DEV, so a production
 * build leaves this file out). Not translated: it is a page for developers.
 *
 * Themes: the dark colours are the :root defaults and `.light` overrides them, so the page keeps <html>
 * dark while it is open and draws the light half inside a `.light` box. The dark half carries `.dark` for
 * the Tailwind dark: variant.
 */
import { useState, type ReactNode } from 'react';
import { FileText } from 'lucide-react';
import { PageHeader } from '../ui/PageHeader';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import Money from '../ui/Money';
import AsyncButton from '../ui/AsyncButton';
import { ConfirmButton } from '../ui/ConfirmButton';
import { Labelled } from '../ui/Labelled';
import MonthNavigator from '../ui/MonthNavigator';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { RowTable } from '../ui/RowTable';
import ExpandableSection from '../ui/ExpandableSection';
import InlineEdit from '../ui/InlineEdit';
import { chartColor, chartColors } from '../../lib/chartPalette';
import { GALLERY_PIECES, type GalleryPiece } from './galleryPieces';

type Piece = GalleryPiece;

/** the eight series colours, numbered as in index.css (--chart-1 … --chart-8) */
const SWATCHES = [1, 2, 3, 4, 5, 6, 7, 8];

const sampleRows = [
  { id: 'r1', name: 'Rent received', usd: 120000, jpy: 98765, kwd: 12345 },
  { id: 'r2', name: 'Repairs', usd: -45050, jpy: -1500, kwd: -500 },
];

function PieceBox({ name, children }: { name: Piece; children: ReactNode }) {
  return (
    <section aria-label={name} className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">{name}</h3>
      {children}
    </section>
  );
}

function Pieces({ theme }: { theme: 'light' | 'dark' }) {
  const [month, setMonth] = useState('2026-12');
  const pieces: Record<Piece, ReactNode> = {
    PageHeader: <PageHeader icon={<FileText aria-hidden="true" size={18} />} title="A screen title" description="One plain sentence under it." />,
    Buttons: (
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary">Primary</button>
        <button type="button" className="btn-tonal">Tonal</button>
        <button type="button" className="btn-quiet">Quiet</button>
        <button type="button" className="btn-danger">Delete</button>
        <button type="button" disabled className="btn-tonal">Disabled</button>
      </div>
    ),
    AsyncButton: (
      <div className="flex flex-wrap gap-2">
        {(['primary', 'secondary', 'danger', 'ghost', 'outline'] as const).map(variant => (
          <AsyncButton key={variant} variant={variant} onClick={() => new Promise(resolve => setTimeout(resolve, 800))}>{variant}</AsyncButton>
        ))}
        <AsyncButton loading loadingText="Saving…">Save</AsyncButton>
      </div>
    ),
    ConfirmButton: <ConfirmButton onConfirm={async () => {}} confirmMessage="Delete the sample?">Delete</ConfirmButton>,
    ExpandableSection: (
      <ExpandableSection title="Expandable section" defaultOpen>
        <p className="text-sm text-[var(--muted)]">One interactive header with a visible boundary and a rotating chevron.</p>
      </ExpandableSection>
    ),
    'Selection states': (
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-pressed="true" className="option-state btn-tonal">Selected</button>
        <button type="button" aria-pressed="false" className="option-state btn-tonal">Unselected</button>
        <button type="button" aria-pressed="true" aria-label="Selected icon action" className="option-state btn-tonal btn-icon"><FileText aria-hidden="true" size={18} /></button>
        <a href="#gallery" className="link-affordance text-sm">Text link</a>
      </div>
    ),
    InlineEdit: (
      <InlineEdit value="Office supplies" label="Description" onSave={() => {}} />
    ),
    'Semantic badges': (
      <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
        <span className="rounded border border-[var(--pos)]/30 bg-[var(--pos)] px-1.5 py-0.5 text-[var(--on-pos)]">Confident (82%)</span>
        <span className="rounded border border-[var(--warn-line)] bg-[var(--warn)] px-1.5 py-0.5 text-[var(--on-warn)]">Weak Evidence (52%)</span>
        <span className="rounded border border-[var(--neg)]/30 bg-[var(--neg)] px-1.5 py-0.5 text-[var(--on-neg)]">-29.4% vs Budget</span>
        <span className="rounded bg-[var(--brass)]/20 px-1.5 py-0.5 text-[var(--brass-text)]">Default View</span>
        <span className="rounded bg-[var(--brass)] px-1.5 py-0.5 text-[var(--on-brass)]">Accent</span>
      </div>
    ),
    Labelled: (
      <Labelled label="Reference">
        <input className="input-field min-h-11" defaultValue="INV-0042" />
      </Labelled>
    ),
    Money: (
      <ul className="space-y-1 font-mono text-sm">
        <li><Money cents={123456} currency="USD" /></li>
        <li><Money cents={-45050} currency="USD" colored sign /></li>
        <li><Money cents={98765} currency="JPY" /></li>
        <li><Money cents={12345} currency="KWD" colored /></li>
        <li><Money cents={150000} currency="ILS" isPrivacyMode /></li>
      </ul>
    ),
    MonthNavigator: (
      <div className="space-y-1">
        <MonthNavigator currentDate={`${month}-01`} onMonthChange={range => setMonth(range.start.slice(0, 7))} />
        <p className="text-xs text-[var(--muted)]">Showing {month}</p>
      </div>
    ),
    RowTable: (
      <RowTable
        caption="A sample table"
        captionClassName="text-start text-sm font-semibold"
        tableClassName="w-full text-sm"
        rows={sampleRows}
        rowKey={row => row.id}
        columns={[
          { header: 'Account', cell: row => row.name },
          { header: 'USD', align: 'right', cell: row => <Money cents={row.usd} currency="USD" /> },
          { header: 'JPY', align: 'right', cell: row => <Money cents={row.jpy} currency="JPY" /> },
          { header: 'KWD', align: 'right', cell: row => <Money cents={row.kwd} currency="KWD" /> },
        ]}
      />
    ),
    EmptyState: <EmptyState title="Nothing here yet" description="Add the first record and it appears here." actionLabel="Add one" onAction={() => {}} />,
    LoadingState: <LoadingState what="the sample" rows={3} />,
    ScreenDataNotice: <ScreenDataNotice failedKeys={['invoices']} message="offline" onRetry={() => {}} what="this screen" />,
    'Chart palette': (
      <div className="flex flex-wrap gap-2" data-testid={`palette-${theme}`}>
        {SWATCHES.map(swatch => (
          <span key={swatch} className="inline-flex h-11 w-11 items-center justify-center rounded text-xs font-semibold" style={{ background: chartColor(swatch - 1), color: chartColors.onFill }}>{swatch}</span>
        ))}
        <span className="inline-flex h-11 items-center rounded px-2 text-xs font-semibold" style={{ background: chartColors.revenue, color: chartColors.onFill }}>revenue</span>
        <span className="inline-flex h-11 items-center rounded px-2 text-xs font-semibold" style={{ background: chartColors.expense, color: chartColors.onFill }}>expense</span>
      </div>
    ),
  };
  return <>{GALLERY_PIECES.map(name => <PieceBox key={name} name={name}>{pieces[name]}</PieceBox>)}</>;
}

export default function ComponentGallery() {
  // <html>'s theme class stays the app's. Each half carries its own class: .light and .dark both set their colours
  // (src/index.css), and dark: styles stop at a .light inside a .dark, so the nearer one wins whatever the saved theme
  return (
    <main className="min-h-screen bg-[var(--ink)] p-4 text-[var(--text)]">
      <h1 className="mb-1 text-xl font-semibold">Shared UI pieces</h1>
      <p className="mb-4 text-sm text-[var(--muted)]">Development builds only. Each piece in the light and the dark theme.</p>
      <div className="grid gap-4 lg:grid-cols-2">
        {(['light', 'dark'] as const).map(theme => (
          <div key={theme} className={`${theme} space-y-4 rounded-2xl bg-[var(--ink)] p-4 text-[var(--text)]`} data-testid={`gallery-${theme}`}>
            <h2 className="text-sm font-semibold">{theme === 'light' ? 'Light' : 'Dark'}</h2>
            <Pieces theme={theme} />
          </div>
        ))}
      </div>
    </main>
  );
}
