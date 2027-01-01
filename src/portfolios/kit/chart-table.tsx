"use client";

/**
 * The table twin of a chart: the same rows as a real, sortable `<table>` that screen readers,
 * keyboard users, find-in-page and copy-paste can read. Unstyled: style it through
 * `className`, the `classNames` slots or the data attributes listed on `ChartTable`.
 *
 *   <ChartTable
 *     caption="Roles by bullets and links"
 *     rows={profile.work}
 *     rowKey={(job) => job.id}
 *     columns={[
 *       { key: "org", header: "Role", value: (job) => job.company, isRowHeader: true },
 *       { key: "bullets", header: "Bullets", unit: "count", value: (job) => job.bullets.length, align: "end" },
 *       { key: "months", header: "Length", unit: "months", value: (job) => job.period.months, align: "end", firstDirection: "descending" },
 *     ]}
 *     selectedKey={selected}
 *     onSelect={(key) => setSelected(key)}
 *     initialSort={{ key: "months", direction: "descending" }}
 *   />
 *
 * Markup follows the WAI-ARIA APG sortable table and Adrian Roselli's sortable columns:
 * `<caption>`, `<th scope="col">` per column, `<th scope="row">` per row, sort buttons inside
 * the headers, `aria-sort` only on the sorted header, sort arrows `aria-hidden`, a hint in the
 * caption, and a polite announcement of each sort (`LiveRegion`), since some screen readers
 * say nothing when a table re-sorts. Selection is a toggle button (`aria-pressed`) in the row
 * header, not ARIA grid semantics, so the table stays a plain table.
 *
 * Sorting is pure (`sortRows`): stable, numbers numerically, text in natural order
 * ("Item 2" before "Item 10", accents and case ignored, no locale data so the server and the
 * browser agree), empty values (null, undefined, NaN, "") last in both directions.
 */
import { useState, type ReactNode } from "react";

import { LiveRegion } from "./live-region";
import { formatNumber } from "./scale";

/** "ascending" or "descending", the `aria-sort` values. */
export type SortDirection = "ascending" | "descending";

/** Which column the rows are sorted by. */
export interface ChartTableSort {
  /** A column `key`. */
  key: string;
  direction: SortDirection;
}

/** What a column's `value` returns: the sort key and, unless `format` is given, the printed text. */
export type CellValue = string | number | null | undefined;

/** One column of a `ChartTable`. */
export interface ChartTableColumn<Row> {
  /** Unique among the columns; used in `ChartTableSort`, React keys and `data-column`. */
  key: string;
  /** Header text, plain so it can be announced ("Sorted by Bullets, descending"). */
  header: string;
  /** The cell's value: what the column sorts by, and what it prints without `format`. */
  value: (row: Row) => CellValue;
  /**
   * What the cell shows, when it differs from `value` (a label for a date ordinal; a link in
   * an ordinary cell). Numbers print noise-free by default (`formatNumber`); empty values print
   * `emptyCell`. With `onSelect`, the row-header column's content sits inside the select
   * `<button>`, so it must not be interactive there: no links or buttons (put a link in `aside`).
   */
  format?: (value: CellValue, row: Row) => ReactNode;
  /**
   * Interactive content rendered after the cell's content and, in the row header, after (never
   * inside) the select button: the link to a project's site beside its selectable title.
   *
   *   aside: (_, project) => <ExternalLink href={project.href}>site</ExternalLink>
   */
  aside?: (value: CellValue, row: Row) => ReactNode;
  /** Printed in the header after the text, "Length (months)", and announced with it. */
  unit?: string;
  /** Default true. A non-sortable column has no button in its header. */
  sortable?: boolean;
  /** Written to `data-align` on the header and cells. Default "start"; use "end" for numbers. */
  align?: "start" | "center" | "end";
  /**
   * Cells of this column are the row headers (`<th scope="row">`) and hold the selection
   * button. The first such column wins; default: the first column.
   */
  isRowHeader?: boolean;
  /** Direction of the first click on this header. Default "ascending"; "descending" suits counts. */
  firstDirection?: SortDirection;
}

/** Class name slots of `ChartTable` (the table itself takes `className`). */
export interface ChartTableClassNames {
  caption?: string;
  /** The caption's sort/select hint. Default "sr-only". */
  captionHint?: string;
  headerRow?: string;
  headerCell?: string;
  sortButton?: string;
  /** The `aria-hidden` arrow inside a sort button. */
  sortIndicator?: string;
  /** The "(months)" span in a header. */
  unit?: string;
  row?: string;
  rowHeader?: string;
  cell?: string;
  /** The `aria-pressed` toggle in the row header. */
  selectButton?: string;
  /** The cell shown when there are no rows. */
  empty?: string;
  /** The sort announcement region. Default "sr-only". */
  announcer?: string;
}

/** Props of `ChartTable`. */
export interface ChartTableProps<Row> {
  /** Required: names the table. Say what one row is and what the chart shows. */
  caption: ReactNode;
  columns: readonly ChartTableColumn<Row>[];
  rows: readonly Row[];
  /** A unique, stable string per row (the same key the chart uses for selection). */
  rowKey: (row: Row) => string;
  /** The selected row's key, shared with the chart. Needs `onSelect` to render select buttons. */
  selectedKey?: string | null;
  /**
   * Makes the row headers toggle buttons (`aria-pressed`). Called with the row's key and row,
   * or `(null, null)` when the selected row's button is pressed again.
   */
  onSelect?: (key: string | null, row: Row | null) => void;
  /** A row the chart is hovering or focusing; written to `data-highlighted`. */
  highlightedKey?: string | null;
  /** Called with a row's key when the pointer enters it or focus moves into it, `null` when it leaves. */
  onHighlight?: (key: string | null) => void;
  /** Sort on first render (uncontrolled). Default: none, rows in the given order. */
  initialSort?: ChartTableSort | null;
  /** Controlled sort: pass it with `onSortChange` to order the chart with the table. */
  sort?: ChartTableSort | null;
  /** Called when a header button asks for a new sort. */
  onSortChange?: (sort: ChartTableSort) => void;
  /** The polite announcement after a sort. Default "Sorted by Length (months), descending." */
  sortAnnouncement?: (column: ChartTableColumn<Row>, direction: SortDirection) => string;
  /**
   * Text appended to the caption (visually hidden by default). Default: how to sort and,
   * with `onSelect`, how to select. `null` drops it.
   */
  captionHint?: ReactNode | null;
  /** The one cell shown when `rows` is empty. Default "No rows to show." */
  emptyMessage?: ReactNode;
  /** Printed for an empty value (null, undefined, NaN, ""). Default "—". */
  emptyCell?: ReactNode;
  /** The arrow inside sort buttons, rendered `aria-hidden`. `null` direction = sortable, not sorted. */
  sortIndicator?: (direction: SortDirection | null) => ReactNode;
  /** On the `<table>`. */
  className?: string;
  classNames?: ChartTableClassNames;
  /** Extra class for a row, e.g. from its kind or state. */
  rowClassName?: (row: Row, state: { selected: boolean; highlighted: boolean }) => string | undefined;
  id?: string;
}

/** True for null, undefined, NaN and "": the values that sort last and print `emptyCell`. */
export function isEmptyCell(value: CellValue): value is null | undefined | "" {
  return value === null || value === undefined || value === "" || (typeof value === "number" && Number.isNaN(value));
}

function foldText(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

const CHUNKS = /(\d+)/;

/** Natural, locale-free text order: digit runs compare as numbers, case and accents ignored. */
function compareText(a: string, b: string): number {
  const x = foldText(a).split(CHUNKS);
  const y = foldText(b).split(CHUNKS);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i += 1) {
    if (x[i] === y[i]) continue;
    // split with a capture group alternates text (even) and digit runs (odd).
    if (i % 2 === 1) {
      const p = x[i].replace(/^0+(?=\d)/, "");
      const q = y[i].replace(/^0+(?=\d)/, "");
      if (p.length !== q.length) return p.length - q.length;
      if (p !== q) return p < q ? -1 : 1;
      continue;
    }
    return x[i] < y[i] ? -1 : 1;
  }
  if (x.length !== y.length) return x.length - y.length;
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Compares two non-empty cell values: numbers numerically, numbers before text, text in
 * natural order (see the module notes). Deterministic, so it gives the same order on the
 * server and in the browser. `sortRows` keeps empty values out of it.
 */
export function compareCells(a: Exclude<CellValue, null | undefined>, b: Exclude<CellValue, null | undefined>): number {
  if (typeof a === "number" && typeof b === "number") return a === b ? 0 : a < b ? -1 : 1;
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return compareText(a, b);
}

/**
 * The rows sorted the way `ChartTable` shows them: stable (ties keep the given order in both
 * directions), empty values last in both directions. Returns a new array; `sort` null or an
 * unknown key returns the rows in the given order. Use it to order a chart like its table.
 *
 *   const ordered = sortRows(profile.work, columns, sort);
 */
export function sortRows<Row>(
  rows: readonly Row[],
  columns: readonly Pick<ChartTableColumn<Row>, "key" | "value">[],
  sort: ChartTableSort | null | undefined,
): Row[] {
  const column = sort ? columns.find((c) => c.key === sort.key) : undefined;
  if (!sort || !column) return [...rows];
  const sign = sort.direction === "descending" ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index, value: column.value(row) }))
    .sort((a, b) => {
      const emptyA = isEmptyCell(a.value);
      const emptyB = isEmptyCell(b.value);
      if (emptyA || emptyB) return emptyA === emptyB ? a.index - b.index : emptyA ? 1 : -1;
      return sign * compareCells(a.value as string | number, b.value as string | number) || a.index - b.index;
    })
    .map((entry) => entry.row);
}

function headerLabel(column: { header: string; unit?: string }): string {
  return column.unit ? `${column.header} (${column.unit})` : column.header;
}

function defaultAnnouncement<Row>(column: ChartTableColumn<Row>, direction: SortDirection): string {
  return `Sorted by ${headerLabel(column)}, ${direction}.`;
}

function defaultIndicator(direction: SortDirection | null): ReactNode {
  // Shapes differ by more than colour or size (APG): open diamond, filled up/down triangles.
  return direction === "ascending" ? "▲" : direction === "descending" ? "▼" : "◇";
}

/**
 * A sortable, selectable table twin for a chart. Renders a semantic `<table>`, then a
 * visually hidden polite `LiveRegion` (a sibling, so wrap both if you need one box) that
 * announces sorts. No effects and no browser APIs: the server HTML and the first client
 * render are identical (sorting is locale-free). Works with 0 rows (one `emptyMessage` cell)
 * and with hundreds (no virtualisation; one `<tr>` per row).
 *
 * Data attributes for styling: `table[data-chart-table]` with `data-sorted-by` and
 * `data-sort-direction`; `th[data-column][data-align][data-sortable]`; `td[data-column][data-align]`;
 * `tr[data-row-key]` with `data-selected` / `data-highlighted` when true; `tr[data-empty]`;
 * the indicator `span[data-direction="ascending|descending|none"]`.
 *
 * A wide table on a phone: wrap it in an element with `overflow-x: auto`, `tabIndex={0}`,
 * `role="region"` and an `aria-label`, so the scroll area is keyboard reachable.
 * Selection: `onSelect` only reports; keep `selectedKey` in the state you share with the
 * chart. To scroll the selected row into view, query `[data-row-key="…"]` after the commit.
 */
export function ChartTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  selectedKey = null,
  onSelect,
  highlightedKey = null,
  onHighlight,
  initialSort = null,
  sort: controlledSort,
  onSortChange,
  sortAnnouncement = defaultAnnouncement,
  captionHint,
  emptyMessage = "No rows to show.",
  emptyCell = "—",
  sortIndicator = defaultIndicator,
  className,
  classNames = {},
  rowClassName,
  id,
}: ChartTableProps<Row>) {
  const [ownSort, setOwnSort] = useState<ChartTableSort | null>(initialSort);
  const [announcement, setAnnouncement] = useState({ text: "", nonce: 0 });
  const sort = controlledSort === undefined ? ownSort : controlledSort;
  const activeSort = sort && columns.some((c) => c.key === sort.key) ? sort : null;
  const sorted = sortRows(rows, columns, activeSort);
  const headerIndex = Math.max(0, columns.findIndex((c) => c.isRowHeader));
  const selectable = typeof onSelect === "function";
  const anySortable = columns.some((c) => c.sortable !== false);

  const hint =
    captionHint !== undefined
      ? captionHint
      : [
          anySortable ? "Column headers with buttons sort the table." : "",
          selectable ? "Row header buttons select a row in the chart." : "",
        ]
          .filter(Boolean)
          .join(" ") || null;

  const requestSort = (column: ChartTableColumn<Row>) => {
    const next: ChartTableSort =
      activeSort?.key === column.key
        ? { key: column.key, direction: activeSort.direction === "ascending" ? "descending" : "ascending" }
        : { key: column.key, direction: column.firstDirection ?? "ascending" };
    if (controlledSort === undefined) setOwnSort(next);
    onSortChange?.(next);
    setAnnouncement((previous) => ({ text: sortAnnouncement(column, next.direction), nonce: previous.nonce + 1 }));
  };

  const renderValue = (column: ChartTableColumn<Row>, row: Row): ReactNode => {
    const value = column.value(row);
    if (column.format) return column.format(value, row);
    if (isEmptyCell(value)) return emptyCell;
    return typeof value === "number" ? formatNumber(value) : value;
  };

  return (
    <>
      <table
        id={id}
        className={className}
        data-chart-table=""
        data-sorted-by={activeSort?.key}
        data-sort-direction={activeSort?.direction}
      >
        <caption className={classNames.caption}>
          {caption}
          {hint ? <span className={classNames.captionHint ?? "sr-only"}> {hint}</span> : null}
        </caption>
        <thead>
          <tr className={classNames.headerRow}>
            {columns.map((column) => {
              const sortable = column.sortable !== false;
              const direction = activeSort?.key === column.key ? activeSort.direction : null;
              const unit = column.unit ? <span className={classNames.unit} data-unit="">{` (${column.unit})`}</span> : null;
              return (
                <th
                  key={column.key}
                  scope="col"
                  className={classNames.headerCell}
                  aria-sort={direction ?? undefined}
                  data-column={column.key}
                  data-align={column.align ?? "start"}
                  data-sortable={sortable ? "" : undefined}
                >
                  {sortable ? (
                    <button type="button" className={classNames.sortButton} onClick={() => requestSort(column)}>
                      {column.header}
                      {unit}
                      <span aria-hidden="true" className={classNames.sortIndicator} data-direction={direction ?? "none"}>
                        {sortIndicator(direction)}
                      </span>
                    </button>
                  ) : (
                    <>
                      {column.header}
                      {unit}
                    </>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr data-empty="">
              <td colSpan={Math.max(1, columns.length)} className={classNames.empty}>
                {emptyMessage}
              </td>
            </tr>
          ) : (
            sorted.map((row) => {
              const key = rowKey(row);
              const selected = selectable && selectedKey === key;
              const highlighted = highlightedKey === key;
              const extra = rowClassName?.(row, { selected, highlighted });
              const rowClass = [classNames.row, extra].filter(Boolean).join(" ") || undefined;
              return (
                <tr
                  key={key}
                  className={rowClass}
                  data-row-key={key}
                  data-selected={selected ? "" : undefined}
                  data-highlighted={highlighted ? "" : undefined}
                  onPointerEnter={onHighlight ? () => onHighlight(key) : undefined}
                  onPointerLeave={onHighlight ? () => onHighlight(null) : undefined}
                  onFocus={onHighlight ? () => onHighlight(key) : undefined}
                  onBlur={onHighlight ? () => onHighlight(null) : undefined}
                >
                  {columns.map((column, index) => {
                    const content = renderValue(column, row);
                    const aside = column.aside?.(column.value(row), row);
                    const align = column.align ?? "start";
                    if (index !== headerIndex) {
                      return (
                        <td key={column.key} className={classNames.cell} data-column={column.key} data-align={align}>
                          {content}
                          {aside}
                        </td>
                      );
                    }
                    return (
                      <th key={column.key} scope="row" className={classNames.rowHeader} data-column={column.key} data-align={align}>
                        {onSelect ? (
                          <button
                            type="button"
                            className={classNames.selectButton}
                            aria-pressed={selected}
                            onClick={() => onSelect(selected ? null : key, selected ? null : row)}
                          >
                            {content}
                          </button>
                        ) : (
                          content
                        )}
                        {aside}
                      </th>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
      <LiveRegion message={announcement.text} nonce={announcement.nonce} className={classNames.announcer} />
    </>
  );
}
