import { ArrowLeftRight } from "lucide-react";
import { Amount, type Currency } from "./amount";
import { LogoImg } from "./logo-img";
import { StatusChip, type StatusVariant } from "./status-chip";

type Row = {
  id: string;
  date: string;
  niceName: string;
  logo?: string;
  category: string;
  account: string;
  amountMinor: number;
  currency: Currency;
  status: { variant: StatusVariant; word: string };
  pending?: boolean;
  transfer?: boolean;
};

const ROWS: readonly Row[] = [
  {
    id: "t1",
    date: "23 Oct",
    niceName: "Corner Grocer",
    logo: "/p4/logos/corner-grocer.svg",
    category: "Groceries",
    account: "Everyday GBP",
    amountMinor: -2340,
    currency: "GBP",
    status: { variant: "positive", word: "Posted" },
  },
  {
    id: "t2",
    date: "23 Oct",
    niceName: "Northline Rail",
    logo: "/p4/logos/northline-rail.svg",
    category: "Travel",
    account: "Everyday GBP",
    amountMinor: -6410,
    currency: "GBP",
    status: { variant: "warning", word: "Pending" },
    pending: true,
  },
  {
    id: "t3",
    date: "22 Oct",
    niceName: "Fernhill Studio salary",
    category: "Income",
    account: "Everyday GBP",
    amountMinor: 325000,
    currency: "GBP",
    status: { variant: "positive", word: "Posted" },
  },
  {
    id: "t4",
    date: "22 Oct",
    niceName: "To Savings GBP",
    category: "Transfer",
    account: "Everyday GBP",
    amountMinor: -50000,
    currency: "GBP",
    status: { variant: "positive", word: "Matched" },
    transfer: true,
  },
  {
    id: "t5",
    date: "21 Oct",
    niceName: "Bramble Café",
    logo: "/p4/logos/missing.svg",
    category: "Eating out",
    account: "Travel EUR",
    amountMinor: -860,
    currency: "EUR",
    status: { variant: "positive", word: "Posted" },
  },
  {
    id: "t6",
    date: "20 Oct",
    niceName: "Lumen Books",
    logo: "/p4/logos/lumen-books.svg",
    category: "Shopping",
    account: "Card USD",
    amountMinor: -1899,
    currency: "USD",
    status: { variant: "warning", word: "Needs review" },
  },
  {
    id: "t7",
    date: "19 Oct",
    niceName: "Kettle and Co refund",
    category: "Refunds",
    account: "Everyday GBP",
    amountMinor: 1200,
    currency: "GBP",
    status: { variant: "positive", word: "Matched" },
  },
  {
    id: "t8",
    date: "18 Oct",
    niceName: "Hoshi Ramen",
    logo: "/p4/logos/hoshi-ramen.svg",
    category: "Eating out",
    account: "Travel JPY",
    amountMinor: -1850,
    currency: "JPY",
    status: { variant: "positive", word: "Posted" },
  },
];

function tone(row: Row) {
  if (row.transfer) return "transfer" as const;
  if (row.pending) return "pending" as const;
  return "flow" as const;
}

function quiet(variant: StatusVariant) {
  return variant === "positive" || variant === "neutral";
}

function NameCell({ row }: { row: Row }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {row.transfer ? (
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-transfer">
          <ArrowLeftRight aria-label="Transfer" size={14} strokeWidth={1.5} />
        </span>
      ) : (
        <LogoImg src={row.logo} name={row.niceName} size={24} />
      )}
      <span className="truncate">{row.niceName}</span>
    </span>
  );
}

export function TransactionsTable() {
  return (
    <>
      <table className="hidden w-full table-fixed border-collapse rounded-table border border-border md:table">
        <thead className="bg-muted text-muted-foreground text-xs">
          <tr className="h-9 text-left">
            <th className="w-20 px-3 font-medium">Date</th>
            <th className="px-3 font-medium">Nice name</th>
            <th className="w-32 px-3 font-medium">Category</th>
            <th className="w-36 px-3 font-medium">Account</th>
            <th className="w-36 px-3 text-right font-medium">Amount</th>
            <th className="w-32 px-3 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => (
            <tr
              key={row.id}
              className={`h-[45px] border-border border-t hover:bg-accent ${
                row.pending ? "border-dashed text-pending" : ""
              }`}
            >
              <td className="tabular px-3 font-mono text-[13px] text-muted-foreground">
                {row.date}
              </td>
              <td className={`px-3 ${row.pending ? "opacity-70" : ""}`}>
                <NameCell row={row} />
              </td>
              <td className="truncate px-3 text-muted-foreground">{row.category}</td>
              <td className="truncate px-3 text-muted-foreground">{row.account}</td>
              <td className="px-3 text-right text-[13px]">
                <Amount amountMinor={row.amountMinor} currency={row.currency} tone={tone(row)} />
              </td>
              <td className="px-3">
                <StatusChip
                  variant={row.status.variant}
                  word={row.status.word}
                  quiet={quiet(row.status.variant)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <ul className="flex flex-col border border-border md:hidden">
        {ROWS.map((row) => (
          <li
            key={row.id}
            className={`flex flex-col gap-1.5 border-border border-t px-3 py-3 first:border-t-0 ${
              row.pending ? "border-dashed text-pending" : ""
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <NameCell row={row} />
              <Amount
                amountMinor={row.amountMinor}
                currency={row.currency}
                tone={tone(row)}
                className="text-[13px]"
              />
            </div>
            <div className="flex items-center justify-between gap-3 pl-[34px] text-muted-foreground text-xs">
              <span className="truncate">
                <span className="tabular font-mono">{row.date}</span> · {row.category} ·{" "}
                {row.account}
              </span>
              <StatusChip
                variant={row.status.variant}
                word={row.status.word}
                quiet={quiet(row.status.variant)}
              />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
