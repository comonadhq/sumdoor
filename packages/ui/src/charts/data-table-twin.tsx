import { Amount, type AmountProps } from "../components/amount";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { cn, focusRing } from "../lib/utils";

export interface ChartDatum {
  readonly id: string;
  readonly date: string;
  readonly name: string;
  readonly amountMinor: number;
  readonly currency: { readonly code: string; readonly exponent: number };
  readonly basis: string;
  readonly source: string;
}

export interface DataTableTwinColumns {
  readonly date: string;
  readonly series: string;
  readonly value: string;
  readonly currency: string;
  readonly basis: string;
  readonly source: string;
}

const DEFAULT_DATA_TABLE_TWIN_COLUMNS: DataTableTwinColumns = {
  date: "Date",
  series: "Series",
  value: "Value",
  currency: "Currency",
  basis: "Basis",
  source: "Source",
};

export interface DataTableTwinProps {
  readonly series: readonly ChartDatum[];
  readonly locale: string;
  readonly summary: string;
  readonly signedLabel: AmountProps["signedLabel"];
  readonly sign?: AmountProps["sign"];
  readonly mask?: boolean;
  readonly maskedLabel?: string;
  readonly compact?: boolean;
  readonly defaultOpen?: boolean;
  readonly heading?: string;
  readonly columns?: DataTableTwinColumns;
}

export function DataTableTwin({
  series,
  locale,
  summary,
  signedLabel,
  sign,
  mask,
  maskedLabel,
  compact,
  defaultOpen = false,
  heading = "Data table",
  columns = DEFAULT_DATA_TABLE_TWIN_COLUMNS,
}: DataTableTwinProps) {
  if (mask && !maskedLabel) throw new Error("A masked chart requires an accessible name");
  const first = series[0];
  const shared =
    compact &&
    first &&
    series.every(
      (row) =>
        row.date === first.date &&
        row.currency.code === first.currency.code &&
        row.basis === first.basis &&
        row.source === first.source,
    );
  return (
    <details
      data-slot="data-table-twin"
      open={defaultOpen}
      className="rounded-md border border-border bg-card"
    >
      <summary
        className={cn(
          "cursor-pointer select-none px-4 py-2 text-xs font-medium text-muted-foreground hover:text-foreground",
          focusRing,
        )}
      >
        {heading} ({series.length})
      </summary>
      <div className="border-t border-border">
        <Table containerLabel={`${heading}: ${summary}`}>
          <caption
            className={
              shared ? "caption-top px-3 py-2 text-left text-xs text-muted-foreground" : "sr-only"
            }
          >
            <span className="sr-only">{summary}</span>
            {shared && (
              <>
                {" "}
                {columns.date} <span className="font-mono tabular-nums">{first.date}</span> ·{" "}
                {first.currency.code} · {first.basis} · {first.source}
              </>
            )}
          </caption>
          <TableHeader>
            <TableRow>
              {!shared && <TableHead>{columns.date}</TableHead>}
              <TableHead>{columns.series}</TableHead>
              <TableHead className="text-right">{columns.value}</TableHead>
              {!shared && (
                <>
                  <TableHead>{columns.currency}</TableHead>
                  <TableHead>{columns.basis}</TableHead>
                  <TableHead>{columns.source}</TableHead>
                </>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {series.map((row) => (
              <TableRow key={row.id}>
                {!shared && (
                  <TableCell className="font-mono text-xs tabular-nums">{row.date}</TableCell>
                )}
                <TableCell className={shared ? "whitespace-normal break-words" : undefined}>
                  {row.name}
                </TableCell>
                <TableCell className="text-right">
                  <Amount
                    amountMinor={row.amountMinor}
                    currency={row.currency}
                    locale={locale}
                    {...(mask && maskedLabel ? { mask: true, maskedLabel } : { mask: false })}
                    sign={sign}
                    signedLabel={signedLabel}
                  />
                </TableCell>
                {!shared && (
                  <>
                    <TableCell className="font-mono text-xs">{row.currency.code}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{row.basis}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{row.source}</TableCell>
                  </>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </details>
  );
}
