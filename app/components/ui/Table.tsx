import { Fragment } from "react";
import { cx } from "./cx";
/** Hairline table with tabular figures. Wide tables scroll inside their own wrapper, never the page. */
export function Table({ caption, children, className, minWidth }: { caption: string; children: React.ReactNode; className?: string; minWidth?: number }) {
  // A region that can scroll sideways must be reachable and operable from the keyboard (WCAG 2.1.1).
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
      <table className={cx("tbl", className)} style={minWidth ? { minWidth } : undefined}>
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

export interface Column<R> {
  id: string;
  header: React.ReactNode;
  /** Right aligned with tabular figures, in the header and in every cell. */
  numeric?: boolean;
  /** The first cell of each row names the row for screen readers. */
  rowHeader?: boolean;
  sort?: "ascending" | "descending" | "none";
  cell: (row: R) => React.ReactNode;
}

/** The one data table: /system and /evals both render through it, so alignment, rules and headers cannot drift apart. A row can open a detail row beneath it. */
export function DataTable<R>({ caption, columns, rows, rowKey, minWidth, rowClass, detail }: {
  caption: string;
  columns: Column<R>[];
  rows: R[];
  rowKey: (row: R) => string;
  minWidth?: number;
  rowClass?: (row: R) => string | undefined;
  detail?: (row: R) => { id: string; content: React.ReactNode } | null;
}) {
  return (
    <Table caption={caption} minWidth={minWidth}>
      <thead><tr>{columns.map((c) => <th key={c.id} scope="col" aria-sort={c.sort} className={c.numeric ? "r" : undefined}>{c.header}</th>)}</tr></thead>
      <tbody>
        {rows.map((r) => {
          const d = detail?.(r) ?? null;
          return (
            <Fragment key={rowKey(r)}>
              <tr className={rowClass?.(r)}>
                {columns.map((c) => c.rowHeader
                  ? <th key={c.id} scope="row" className={c.numeric ? "r" : undefined}>{c.cell(r)}</th>
                  : <td key={c.id} className={c.numeric ? "r" : undefined}>{c.cell(r)}</td>)}
              </tr>
              {d && <tr id={d.id}><td colSpan={columns.length} className="bg-bg-subtle">{d.content}</td></tr>}
            </Fragment>
          );
        })}
      </tbody>
    </Table>
  );
}
