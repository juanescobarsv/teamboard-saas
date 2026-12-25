import type { ReactNode } from "react";
import { cn } from "./cn";

export type TableColumn<R> = {
  key: keyof R & string;
  header: string;
  /** Right-aligned Geist Mono numerals. */
  numeric?: boolean;
  render?: (row: R) => ReactNode;
};

export type TableProps<R> = {
  caption: string;
  columns: TableColumn<R>[];
  rows: R[];
  /** Stable key per row; falls back to the index. */ rowKey?: (row: R) => string;
  className?: string;
};

/** Dense table, 34px rows. */
export function Table<R extends Record<string, unknown>>({
  caption,
  columns,
  rows,
  rowKey,
  className,
}: TableProps<R>) {
  return (
    <div className={cn("w-full overflow-x-auto", className)}>
      <table className="w-full border-collapse text-left text-[13px]">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="h-[34px] border-b border-border text-[11px] uppercase tracking-wide text-text-3">
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={cn("px-3 font-medium", c.numeric && "text-right")}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={rowKey ? rowKey(row) : i}
              className="h-[34px] border-b border-border last:border-b-0 hover:bg-raised"
            >
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={cn("px-3 text-text", c.numeric && "text-right font-mono tabular-nums")}
                >
                  {c.render ? c.render(row) : (row[c.key] as ReactNode)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
