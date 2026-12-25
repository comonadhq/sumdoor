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
  defaultOpen = false,
  heading = "Data table",
  columns = DEFAULT_DATA_TABLE_TWIN_COLUMNS,
}: DataTableTwinProps) {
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
          <caption className="sr-only">{summary}</caption>
          <TableHeader>
            <TableRow>
              <TableHead>{columns.date}</TableHead>
              <TableHead>{columns.series}</TableHead>
              <TableHead className="text-right">{columns.value}</TableHead>
              <TableHead>{columns.currency}</TableHead>
              <TableHead>{columns.basis}</TableHead>
              <TableHead>{columns.source}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {series.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="font-mono text-xs tabular-nums">{row.date}</TableCell>
                <TableCell>{row.name}</TableCell>
                <TableCell className="text-right">
                  <Amount
                    amountMinor={row.amountMinor}
                    currency={row.currency}
                    locale={locale}
                    sign={sign}
                    signedLabel={signedLabel}
                  />
                </TableCell>
                <TableCell className="font-mono text-xs">{row.currency.code}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{row.basis}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{row.source}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </details>
  );
}
