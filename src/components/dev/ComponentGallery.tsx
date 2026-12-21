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
import { useId, useState, type ReactNode } from 'react';
import { AlertTriangle, Calculator, CheckCircle2, Clock, FileText, GripVertical, Pencil, RefreshCw, Trash2, Upload } from 'lucide-react';
import { cn } from '../../lib/utils';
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
import FileField from '../ui/FileField';
import { chartColor, chartColors } from '../../lib/chartPalette';
import { GALLERY_PIECES, type GalleryPiece } from './galleryPieces';

type Piece = GalleryPiece;

/** the eight series colours, numbered as in index.css (--chart-1 … --chart-8) */
const SWATCHES = [1, 2, 3, 4, 5, 6, 7, 8];

const sampleRows = [
  { id: 'r1', name: 'Rent received', usd: 120000, jpy: 98765, kwd: 12345 },
  { id: 'r2', name: 'Repairs', usd: -45050, jpy: -1500, kwd: -500 },
];

function TabsAndSegmentedDemo() {
  const id = useId();
  const [segment, setSegment] = useState<'month' | 'quarter' | 'year'>('month');
  const [tab, setTab] = useState('summary');
  const tabs = [
    { id: 'summary', label: 'Summary', body: 'Income and spending at a glance.' },
    { id: 'aging', label: 'Aging', body: 'How much is owed, by how late it is.' },
  ];
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Period" className="inline-flex flex-wrap gap-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-1">
        {(['month', 'quarter', 'year'] as const).map(value => (
          <button key={value} type="button" aria-pressed={segment === value} onClick={() => setSegment(value)} className="option-state btn-quiet min-w-24">
            {value === 'month' ? 'Month' : value === 'quarter' ? 'Quarter' : 'Year'}
          </button>
        ))}
      </div>
      <div>
        <div role="tablist" aria-label="Report views" className="flex flex-wrap gap-1 border-b border-[var(--line)]">
          {tabs.map(item => (
            <button key={item.id} id={`${id}-tab-${item.id}`} type="button" role="tab" aria-selected={tab === item.id} aria-controls={`${id}-panel-${item.id}`} onClick={() => setTab(item.id)} className="option-state btn-quiet min-w-32">
              {item.label}
            </button>
          ))}
        </div>
        {tabs.filter(item => item.id === tab).map(item => (
          <p key={item.id} id={`${id}-panel-${item.id}`} role="tabpanel" aria-labelledby={`${id}-tab-${item.id}`} className="pt-2 text-sm text-[var(--muted)]">{item.body}</p>
        ))}
      </div>
      <p className="text-xs text-[var(--muted)]">Selected period: {segment}</p>
    </div>
  );
}

function ChoicesDemo() {
  const id = useId();
  const [checked, setChecked] = useState(true);
  const [plan, setPlan] = useState('monthly');
  const [notify, setNotify] = useState(false);
  return (
    <div className="space-y-2">
      <label htmlFor={`${id}-check`} className="flex items-center gap-2 text-sm text-[var(--text)]">
        <input id={`${id}-check`} type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} className="accent-[var(--brass)]" />
        Include unposted entries
      </label>
      <fieldset className="space-y-1">
        <legend className="text-xs font-semibold text-[var(--muted)]">Billing plan</legend>
        {['monthly', 'annual'].map(value => (
          <label key={value} htmlFor={`${id}-plan-${value}`} className="flex items-center gap-2 text-sm text-[var(--text)]">
            <input id={`${id}-plan-${value}`} type="radio" name={`${id}-plan`} checked={plan === value} onChange={() => setPlan(value)} className="accent-[var(--brass)]" />
            {value === 'monthly' ? 'Monthly' : 'Annual'}
          </label>
        ))}
      </fieldset>
      <div className="flex items-center gap-2">
        {/* ui-control-exception: switch track keeps its own on/off geometry, not an option-state button */}
        <button type="button" role="switch" aria-checked={notify} aria-label="Email notifications" onClick={() => setNotify(value => !value)}
          className={cn('relative h-6 w-12 cursor-pointer rounded-full p-0.5 transition-colors', notify ? 'bg-[var(--brass)]' : 'border border-[var(--line)] bg-[var(--surface)]')}>
          <span className={cn('block h-5 w-5 rounded-full transition-transform', notify ? 'translate-x-6 bg-[var(--on-brass)] rtl:-translate-x-6' : 'translate-x-0 bg-[var(--muted)]')} />
        </button>
        <span className="text-sm text-[var(--muted)]">Email notifications</span>
      </div>
    </div>
  );
}

function FormFieldsDemo() {
  const id = useId();
  const [reference, setReference] = useState('');
  const invalid = reference.trim() === '';
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${id}-reference`} className="block text-xs font-semibold text-[var(--muted)]">Transaction reference <span aria-hidden="true" className="text-[var(--neg)]">*</span></label>
        <input id={`${id}-reference`} required aria-invalid={invalid} aria-describedby={`${id}-reference-error`} value={reference}
          onChange={event => setReference(event.target.value)} placeholder="INV-0042" className="input-field mt-1 w-full" />
        <p id={`${id}-reference-error`} role={invalid ? 'alert' : undefined} className={invalid ? 'mt-1 text-xs text-[var(--neg)]' : 'sr-only'}>Enter a transaction reference.</p>
      </div>
      <div>
        <label htmlFor={`${id}-currency`} className="block text-xs font-semibold text-[var(--muted)]">Currency</label>
        <select id={`${id}-currency`} defaultValue="USD" className="input-field mt-1 w-full">
          <option value="USD">USD — US dollar</option>
          <option value="EUR">EUR — Euro</option>
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-date`} className="block text-xs font-semibold text-[var(--muted)]">Posting date</label>
        <input id={`${id}-date`} readOnly value="2026-12-21" aria-describedby={`${id}-date-help`} className="input-field mt-1 w-full bg-[var(--surface)] text-[var(--muted)]" />
        <p id={`${id}-date-help`} className="mt-1 text-xs text-[var(--muted)]">Set by the ledger when the entry posts. Read-only.</p>
      </div>
    </div>
  );
}

function TableActionsDemo() {
  const id = useId();
  const [status, setStatus] = useState('all');
  const rows = [
    { id: 'r1', name: 'Rent received', status: 'posted' },
    { id: 'r2', name: 'Repairs', status: 'draft' },
  ];
  const shown = rows.filter(row => status === 'all' || row.status === status);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <label htmlFor={`${id}-status`} className="text-xs font-semibold text-[var(--muted)]">Status</label>
        <select id={`${id}-status`} value={status} onChange={event => setStatus(event.target.value)} className="input-field min-h-11">
          <option value="all">All</option>
          <option value="posted">Posted</option>
          <option value="draft">Draft</option>
        </select>
      </div>
      <RowTable
        caption="Rows with row actions"
        captionClassName="text-start text-sm font-semibold"
        tableClassName="w-full text-sm"
        rows={shown}
        rowKey={row => row.id}
        columns={[
          { header: 'Account', cell: row => row.name },
          { header: 'Status', cell: row => row.status },
          { header: 'Actions', align: 'right', cell: row => (
            <span className="inline-flex gap-1">
              <button type="button" className="btn-quiet btn-icon" aria-label={`Edit ${row.name}`}><Pencil aria-hidden="true" size={16} /></button>
              <button type="button" className="btn-quiet btn-icon" aria-label={`Delete ${row.name}`}><Trash2 aria-hidden="true" size={16} /></button>
            </span>
          ) },
        ]}
      />
    </div>
  );
}

function UploadsAndDragDemo() {
  const id = useId();
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`${id}-file`} className="block text-xs font-semibold text-[var(--muted)]">Attach a receipt</label>
        <FileField id={`${id}-file`} accept="image/*,application/pdf" className="mt-1" />
        <p className="mt-1 flex items-center gap-1 text-xs text-[var(--muted)]"><Upload aria-hidden="true" size={13} /> PDF, PNG or JPEG, up to 10 MB.</p>
      </div>
      <div className="space-y-2">
        <p className="text-xs text-[var(--muted)]">Drag controls show a grip on hover or focus, a lifted item while dragging, and a brass drop line.</p>
        <div className="grid gap-2">
          <button type="button" className="btn-tonal w-full justify-between" data-reorder-item data-reorder-axis="vertical" aria-label="Reorder Cash account">
            <span>Cash account</span><GripVertical aria-hidden="true" size={16} />
          </button>
          <button type="button" className="btn-tonal w-full justify-between" data-reorder-item data-reorder-axis="vertical" data-reorder-dragging aria-label="Reorder Bank account, dragging">
            <span>Bank account</span><GripVertical aria-hidden="true" size={16} />
          </button>
          <button type="button" className="btn-tonal w-full justify-between" data-reorder-item data-reorder-axis="vertical" data-reorder-drop="after" aria-label="Reorder Savings account, drop target">
            <span>Savings account</span><GripVertical aria-hidden="true" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

function FinancialStatesDemo() {
  const states = [
    { id: 'posted', label: 'Posted', icon: CheckCircle2, className: 'border-[var(--pos)]/30 bg-[var(--pos)]/10 text-[var(--pos)]' },
    { id: 'pending', label: 'Pending', icon: Clock, className: 'border-[var(--warn-line)] bg-[var(--warn)]/10 text-[var(--warn)]' },
    { id: 'draft', label: 'Draft', icon: FileText, className: 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]' },
    { id: 'overdue', label: 'Overdue', icon: AlertTriangle, className: 'border-[var(--neg)]/30 bg-[var(--neg)]/10 text-[var(--neg)]' },
    { id: 'estimated', label: 'Estimated', icon: Calculator, className: 'border-[var(--brass-line)] bg-[var(--brass-soft)] text-[var(--brass-text)]' },
    { id: 'stale', label: 'Stale', icon: RefreshCw, className: 'border-dashed border-[var(--line)] bg-[var(--panel)] text-[var(--muted)]' },
  ];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {states.map(state => (
          <span key={state.id} data-financial-state={state.id} className={cn('inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-semibold', state.className)}>
            <state.icon aria-hidden="true" size={13} />
            {state.label}
          </span>
        ))}
      </div>
      <p className="text-xs text-[var(--muted)]">Every state has a distinct label and icon, so meaning never depends on colour alone.</p>
    </div>
  );
}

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
    'Financial states': <FinancialStatesDemo />,
    'Tabs and segmented': <TabsAndSegmentedDemo />,
    Choices: <ChoicesDemo />,
    'Form fields': <FormFieldsDemo />,
    'Table actions': <TableActionsDemo />,
    'Uploads and drag controls': <UploadsAndDragDemo />,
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
