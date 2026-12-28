"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@sumdoor/ui/components/dialog";
import { Label } from "@sumdoor/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@sumdoor/ui/components/radio-group";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { useQueryStates } from "nuqs";
import { useId, useState } from "react";

import {
  isFiltered,
  NO_FILTERS,
  searchTextOf,
  TRANSACTION_SHEET_PARAMS,
  TRANSACTIONS_PARAMS,
  transactionsQuery,
} from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { refusalOf } from "../accounts/refusal";
import type { BulkActionPlaceProps, FilterPlaceProps } from "../transactions/registry";

type Source =
  | ({ kind: "list" | "restart" } & FilterPlaceProps)
  | { kind: "selection"; ids: readonly string[]; disabled: boolean };

export function ExportAction(props: FilterPlaceProps) {
  return <StartDialog kind="list" {...props} />;
}

export function RestartAction() {
  const [params] = useQueryStates(TRANSACTIONS_PARAMS);
  const filters = usePathname().endsWith("/transactions") ? params : { ...params, ...NO_FILTERS };
  return (
    <StartDialog
      kind="restart"
      query={transactionsQuery(filters)}
      searchText={searchTextOf(filters)}
    />
  );
}

export function ExportSelectionAction({ ids, disabled, overCeiling }: BulkActionPlaceProps) {
  return <StartDialog kind="selection" ids={ids} disabled={disabled || overCeiling} />;
}

function StartDialog(source: Source) {
  const t = useTranslations("export");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className={
          source.kind === "restart"
            ? buttonVariants()
            : buttonVariants({ variant: "outline", size: "sm" })
        }
        disabled={source.kind === "selection" && source.disabled}
      >
        {source.kind === "selection"
          ? t("selection")
          : source.kind === "restart"
            ? t("restart")
            : t("action")}
      </DialogTrigger>
      <DialogContent>
        <StartForm source={source} close={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function StartForm({ source, close }: { readonly source: Source; readonly close: () => void }) {
  const t = useTranslations("export");
  const id = useId();
  const [delimiter, setDelimiter] = useState<"comma" | "semicolon">("comma");
  const [, setSheet] = useQueryStates(TRANSACTION_SHEET_PARAMS);
  const trpc = useTRPC();
  const start = useMutation(trpc.export.transactions.mutationOptions());
  const disabled = source.kind === "selection" && source.disabled;
  const reason = refusalOf(start.error)?.reason;
  const submit = () => {
    if (disabled || start.isPending) return;
    const target =
      source.kind === "selection"
        ? { ids: [...source.ids] }
        : { filter: { ...source.query, query: source.searchText || undefined } };
    start.mutate(
      { ...target, delimiter },
      {
        onSuccess: ({ jobId }) => {
          close();
          void setSheet({ sheet: "export", id: jobId }, { history: "push" });
        },
      },
    );
  };

  return (
    <>
      <DialogHeader className="pr-6">
        <DialogTitle>{t("dialogTitle")}</DialogTitle>
        <DialogDescription>
          {source.kind === "selection"
            ? t("selectionDetail", { count: source.ids.length })
            : isFiltered(source.query, source.searchText)
              ? t("filterDetail")
              : t("allDetail")}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <p id={id} className="text-sm font-medium">
          {t("delimiter")}
        </p>
        <RadioGroup
          aria-labelledby={id}
          value={delimiter}
          className="flex flex-wrap gap-5"
          disabled={start.isPending}
          onValueChange={(value) => {
            if (value === "comma" || value === "semicolon") setDelimiter(value);
          }}
        >
          {(["comma", "semicolon"] as const).map((value) => (
            <Label key={value} htmlFor={id + value} className="cursor-pointer font-normal">
              <RadioGroupItem id={id + value} value={value} />
              {value === "comma" ? t("comma") : t("semicolon")}
            </Label>
          ))}
        </RadioGroup>
      </div>
      {start.isError && (
        <p role="alert" className="text-sm text-destructive">
          {reason === "nothing_to_export"
            ? t("nothing")
            : reason === "selection_too_large"
              ? t("tooMany")
              : t("startError")}
        </p>
      )}
      <DialogFooter>
        <DialogClose className={buttonVariants({ variant: "outline" })}>{t("cancel")}</DialogClose>
        <Button type="button" disabled={disabled || start.isPending} onClick={submit}>
          {start.isPending ? t("starting") : t("start")}
        </Button>
      </DialogFooter>
    </>
  );
}
