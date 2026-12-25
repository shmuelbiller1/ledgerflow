/**
 * Prompt 2, part 1 — "one list": the simplest shape of a table, declared instead of hand-written.
 *
 * The shared grid (`TanStackDataGrid`) is the destination, but most of the remaining raw tables are not
 * ready for it: they are a small block *inside* a document (a schedule under a chart, the lines of one
 * journal entry, a preview in a dialog) where sort, search, saved views and a toolbar would be noise. They
 * still should not each hand-write a head, a header cell per column and a row per record — that is the same
 * fifteen lines repeated, and it is where a column drifts out of line with its header.
 *
 * So this is the middle step, and it is deliberately **not** a new look. It renders the markup the screens
 * render today — same table class, same head class, same row-header class, same cell classes — because the
 * point is to remove the repetition, not to restyle a screen that already looks right. A caller that passes
 * the classes it used to write by hand gets the same table back, with four things it was missing:
 *
 *  - a caption, so the table has an accessible name;
 *  - a row header for the first column, which is what makes a screen reader read "Depreciation, 2026,
 *    $1,200" instead of a stream of unattributed numbers;
 *  - `align: 'right'` per column, so figures stay right-aligned when a column moves;
 *  - the same columns again as CSV rows, so an exported file cannot disagree with the screen.
 *
 * The shared grid is still the answer for a list that needs sorting, searching, column choice or a saved
 * view. This is for the table that is part of a sentence.
 */
import { Fragment, useContext, type HTMLAttributes, type ReactNode } from 'react';
import { ReportColumnOrder, ReportHiddenColumns, orderReportCells } from './reportColumnOrder';
import { useWindowedRows } from './useWindowedRows';
import { windowSpacers } from '../../lib/windowRange';
import type { Bands, BandRow, RowGroup } from "../../lib/tableBands";
import { planColumns, type RowTableColumns } from '../../lib/rowTable';

export type { RowTableColumn, RowTableColumns } from '../../lib/rowTable';

export interface RowTableProps<T, C = never> {
  /** The table's accessible name, rendered as a `<caption>`. Screen-reader only unless `captionClassName` says
   *  otherwise; the screen usually shows its own heading. */
  caption: ReactNode;
  /** A class for the caption. A screen that showed the caption as a visible line above the table — "Sales by
   *  month", a schedule's own title — passes the class it used, so the sweep does not hide that line. */
  captionClassName?: string;
  rows: readonly T[];
  columns: RowTableColumns<T, C>;
  /** A stable identity per row. Defaults to the index, which is only safe for a static table. */
  rowKey?: (row: T, index: number) => string | number;
  /** Name rows by the marked column (the first by default); false for tables without a row header. */
  rowHeaderColumn?: boolean;
  /** An extra class for the row-header cells only. Empty by default: most screens' first column is not bold,
   *  and the sweep must not make it bold. */
  rowHeaderClassName?: string;
  /** Preserve row states (e.g. expired certificates, selected orders) without reimplementing a table. */
  rowClassName?: string | ((row: T) => string);
  tableClassName?: string;
  /** Keep row-level interaction/identity on the record, not on its current position. */
  rowProps?: (row: T) => HTMLAttributes<HTMLTableRowElement>;
  headerRowClassName?: string;
  /** A class for the `<thead>` — `sticky top-0 bg-…` on a long list, which is a class of the head, not of a row. */
  headRowClassName?: string;
  bodyClassName?: string;
  /** A totals row (or rows) under the body, rendered as the caller wrote it. */
  footer?: ReactNode;
  /** Opening balance before the movement rows, including when the period had no movements. */
  bodyStart?: ReactNode;
  /** A trailing section total or paging action that belongs inside the body. */
  bodyEnd?: ReactNode;
  /** Optional editor below its own record; never part of a displayed export. */
  renderDetail?: (row: T) => ReactNode;
  /** A class for the `<tfoot>` the footer renders in — `sticky bottom-0` on a long list. */
  footerClassName?: string;
  /** A row to show *inside* the body when there are no rows: the sentence a report prints in place of its list.
   *  Unlike `empty`, the table stays, so the sentence still sits under the columns it is about. */
  emptyRow?: ReactNode;
  /** Shown instead of the table when there are no rows. */
  empty?: ReactNode;
  /** D-61: on a long list (over 200 rows, e.g. after "Show all") draw only the rows near the screen.
   *  Printing and a DOM without layout still draw every row. */
  windowed?: boolean;
}

/**
 * A cell's class: the column's own alignment, when it declares one, then its class. A column that declares no
 * alignment gets no alignment class, so a cell that inherited alignment from its table still does — a bare header
 * cell in a table someone centred, a data cell that follows the start edge in a right-to-left layout.
 */
function alignClass(align: 'left' | 'right' | undefined, className: string | undefined): string {
  return [align === 'right' ? 'text-right' : align === 'left' ? 'text-left' : '', className ?? ''].filter(Boolean).join(' ');
}

export function RowTable<T, C = never>({
  caption,
  captionClassName = 'sr-only',
  rows,
  columns,
  rowKey,
  rowHeaderColumn = true,
  rowClassName,
  rowHeaderClassName = '',
  tableClassName = 'w-full text-xs',
  headRowClassName = 'text-[var(--muted)]',
  bodyClassName = 'divide-y divide-[var(--line)]',
  footer,
  footerClassName,
  bodyStart, bodyEnd, rowProps, headerRowClassName,
  renderDetail,
  emptyRow,
  empty,
  windowed = false,
}: RowTableProps<T, C>) {
  const order = useContext(ReportColumnOrder);
  const hidden = useContext(ReportHiddenColumns);
  const { bodyRef, topRef, windowing, range: drawn, rowHeight } = useWindowedRows(rows.length, windowed);
  const spacers = windowSpacers(drawn, rows.length, rowHeight);
  if (rows.length === 0 && empty !== undefined) return <>{empty}</>;
  const keyOf = rowKey ?? ((_row: T, position: number) => position);
  const planned = planColumns(columns);
  const header = rowHeaderColumn ? planned.find(column => column.rowHeader) ?? planned[0] : undefined;
  // Emit the final order and source index when creating a declarative cell. Cloning every
  // cell a second time is costly for a full year of receipts. Only caller-supplied rows
  // (e.g. a spanning total) need the native-markup adapter.
  const natural = planned.map((column, index) => ({ column, source: order === null ? undefined : index }));
  const layout = order?.length === natural.length ? order.map(i => natural[i]) : natural;
  const nativeRows = (rows: ReactNode) => order === null ? rows : orderReportCells(rows, order, hidden);
  return (
    <table className={tableClassName} {...(windowing && !bodyStart ? { 'aria-rowcount': rows.length + 1 } : {})}>
      <caption className={captionClassName}>{caption}</caption>
      <thead className={headRowClassName}>
        <tr className={headerRowClassName}>
          {layout.map(({ column, source }) => (
            <th key={column.key} data-source-column={source} scope="col" className={alignClass(column.align, column.headClassName ?? 'py-2 font-semibold')}>
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody ref={bodyRef} className={bodyClassName}>
        {nativeRows(bodyStart)}
        {windowing && <tr ref={topRef} aria-hidden="true" data-window-spacer="above"><td colSpan={layout.length} style={{ height: spacers.above, padding: 0, border: 0 }} /></tr>}{/* NOSONAR: S6825 — a table row cannot take focus; this empty spacer is hidden from screen readers */}
        {rows.length === 0 && emptyRow !== undefined ? nativeRows(emptyRow) : (windowing ? rows.slice(drawn.start, drawn.end) : rows).map((row, drawnAt) => {
          const position = drawnAt + drawn.start;
          const key = keyOf(row, position);
          const windowProps = windowing ? { 'data-window-row': '', ...(bodyStart ? {} : { 'aria-rowindex': position + 2 }) } : {};
          const dataRow = (
            <tr key={key} {...rowProps?.(row)} {...windowProps} className={typeof rowClassName === 'function' ? rowClassName(row) : rowClassName}>
              {layout.map(({ column, source }) => {
                const className = alignClass(column.align, column.className);
                const cellProps = typeof column.cellProps === 'function' ? column.cellProps(row) : column.cellProps;
                if (column === header) {
                  return <th key={column.key} data-source-column={source} scope="row" className={`${className} ${rowHeaderClassName}`.trim()} {...cellProps}>{column.cell(row)}</th>;
                }
                return <td key={column.key} data-source-column={source} className={className} {...cellProps}>{column.cell(row)}</td>;
              })}
            </tr>
          );
          if (!renderDetail) return dataRow;
          const detail = renderDetail(row);
          return <Fragment key={key}>{dataRow}{detail && <tr><td colSpan={layout.length}>{detail}</td></tr>}</Fragment>;
        })}
        {windowing && <tr aria-hidden="true" data-window-spacer="below"><td colSpan={layout.length} style={{ height: spacers.below, padding: 0, border: 0 }} /></tr>}{/* NOSONAR: S6825 — a table row cannot take focus; this empty spacer is hidden from screen readers */}
        {nativeRows(bodyEnd)}
      </tbody>
      {footer ? <tfoot className={footerClassName}>{nativeRows(footer)}</tfoot> : null}
    </table>
  );
}

/** Recurring sections retain their own key space (e.g. a source and a use with the same ID).
 * Positional keys are only for fixed slots, such as the opening or closing line. */
function renderBands<T extends { key?: React.Key }>(parts: Bands<T>[], render: (part: T, key: React.Key) => ReactNode): ReactNode {
  return parts.map((part, index): ReactNode => Array.isArray(part)
    ? renderBands(part, render)
    : part ? render(part, part.key ?? index) : null);
}

/** The sectioned member of the RowTable family. A multi-level financial statement supplies
 * data for native row/column groups and spans; the shared renderer owns the table semantics.
 * It has no filter, pagination or record actions of its own that could split a statement. */
export function GroupedRowTable({ caption, captionClassName = 'sr-only', tableClassName, label, head, headClassName, groups, foot, footClassName }: {
  caption: ReactNode; captionClassName?: string; tableClassName?: string; label?: string;
  head?: Bands<BandRow>[]; headClassName?: string; groups: Bands<RowGroup>[]; foot?: Bands<BandRow>[]; footClassName?: string;
}) {
  const order = useContext(ReportColumnOrder);
  const hidden = useContext(ReportHiddenColumns);
  const rows = (parts: Bands<BandRow>[]) => {
    const nodes = renderBands(parts, ({ key: _key, cells, ...props }, key) => (
      <tr key={key} {...props}>{renderBands(cells, ({ key: _cellKey, content, scope, ...attributes }, cellKey) => scope
        ? <th key={cellKey} scope={scope as 'col' | 'row' | 'colgroup' | 'rowgroup'} {...attributes}>{content}</th>
        : <td key={cellKey} {...attributes}>{content}</td>)}</tr>
    ));
    return order === null ? nodes : orderReportCells(nodes, order, hidden);
  };
  return <table className={tableClassName} aria-label={label}>
    <caption className={captionClassName}>{caption}</caption>
    {head && <thead className={headClassName}>{rows(head)}</thead>}
    {renderBands(groups, (group, key) => <tbody key={key} className={group.className}>{rows(group.rows)}</tbody>)}
    {foot && <tfoot className={footClassName}>{rows(foot)}</tfoot>}
  </table>;
}
