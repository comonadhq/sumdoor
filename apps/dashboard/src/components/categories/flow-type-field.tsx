"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sumdoor/ui/components/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useTRPC } from "../../trpc/client";
import type { Category, FlowTypeDefault } from "./door-types";
import { failureKey } from "./failure";
import { FailureNote } from "./failure-note";
import { FlowTypeWord } from "./flow-type-chip";
import { FLOW_TYPE_MESSAGE_KEYS } from "./messages";

const NO_DEFAULT = "no-default";

const FLOW_TYPE_DEFAULTS = {
  essential_regular: true,
  discretionary_irregular: true,
  fees_interest: true,
  loan_principal: true,
} as const satisfies Record<FlowTypeDefault, true>;

const isFlowTypeDefault = (value: string): value is FlowTypeDefault =>
  Object.hasOwn(FLOW_TYPE_DEFAULTS, value);

const CHOICES = Object.keys(FLOW_TYPE_DEFAULTS).filter(isFlowTypeDefault);

export function FlowTypeField({ category }: { readonly category: Category }) {
  const t = useTranslations();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const update = useMutation(
    trpc.categories.update.mutationOptions({
      scope: { id: `category:${category.id}` },
      onSuccess: (saved) =>
        queryClient.setQueryData(trpc.categories.list.queryKey(), (read) =>
          read?.state === "ready"
            ? { ...read, data: read.data.map((row) => (row.id === saved.id ? saved : row)) }
            : read,
        ),
    }),
  );
  const shown =
    update.isPending && update.variables.flowTypeDefault !== undefined
      ? update.variables.flowTypeDefault
      : category.flowTypeDefault;
  const items = [
    ...CHOICES.map((value) => ({ value, label: t(FLOW_TYPE_MESSAGE_KEYS[value]) })),
    { value: NO_DEFAULT, label: t("categories.editor.noDefault") },
  ];
  const save = (value: string | null) => {
    if (value === null) return;
    update.mutate({ id: category.id, flowTypeDefault: isFlowTypeDefault(value) ? value : null });
  };

  return (
    <div className="ml-auto flex min-w-0 flex-col items-end gap-2">
      <Select items={items} value={shown ?? NO_DEFAULT} onValueChange={save}>
        <SelectTrigger
          size="sm"
          aria-label={t("categories.editor.defaultOf", { name: category.name })}
          aria-busy={update.isPending}
          className="w-52 text-xs"
        >
          <SelectValue>
            {shown === null ? t("categories.editor.noDefault") : <FlowTypeWord flowType={shown} />}
          </SelectValue>
        </SelectTrigger>
        <SelectContent align="end">
          {items.map(({ value }) => (
            <SelectItem key={value} value={value}>
              {isFlowTypeDefault(value) ? (
                <FlowTypeWord flowType={value} />
              ) : (
                t("categories.editor.noDefault")
              )}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span role="status" className="sr-only">
        {update.isSuccess ? t("categories.editor.saved", { name: category.name }) : ""}
      </span>
      {update.error === null ? null : (
        <FailureNote failure={update.error} message={t(failureKey(update.error))} />
      )}
    </div>
  );
}
