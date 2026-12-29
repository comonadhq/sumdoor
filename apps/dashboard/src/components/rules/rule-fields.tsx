"use client";
import type { AppRouter } from "@sumdoor/api/trpc";
import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";

import { TRANSACTION_KIND_VALUES } from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { Field, SelectField } from "../accounts/field";
import { FLOW_TYPE_MESSAGE_KEYS, FLOW_TYPES } from "../categories/messages";
import { KIND_MESSAGE_KEYS } from "../transactions/search-filter";

type Condition =
  inferRouterOutputs<AppRouter>["rules"]["list"]["rules"][number]["conditions"]["all"][number];
const textMatch = { field: "description", op: "contains", value: "" } as const;
const items = (rows: readonly { id: string; name: string }[]) =>
  rows.map((row) => ({ value: row.id, label: row.name }));
export function useChoices(query: string, selected: readonly string[]) {
  const trpc = useTRPC();
  const copy = useTranslations();
  const categories = useQuery(trpc.categories.list.queryOptions());
  const accounts = useQuery(trpc.accounts.list.queryOptions());
  const tags = useQuery(trpc.tags.list.queryOptions());
  const merchants = useQuery(trpc.merchants.search.queryOptions({ query }));
  const matches = new Map(merchants.data?.map((m) => [m.id, m.displayName]));
  const missing = [...new Set(selected)].filter((id) => !matches.has(id));
  const saved = useQueries({
    queries: missing.map((id) => trpc.merchants.get.queryOptions({ id })),
  });
  for (const [index, id] of missing.entries()) {
    const result = saved[index];
    matches.set(
      id,
      result?.data?.displayName ?? copy(result?.isPending ? "rules.loading" : "rules.unavailable"),
    );
  }
  const profile = useQuery(trpc.profile.options.queryOptions());
  return {
    categoryId: items(categories.data?.state === "ready" ? categories.data.data : []),
    accountId: items(accounts.data?.data ?? []),
    tagId: items(tags.data?.state === "ready" ? tags.data.data : []),
    merchantId: [...matches].map(([value, label]) => ({ value, label })),
    currency: profile.data?.currencies.map(({ code }) => ({ value: code, label: code })) ?? [],
    kind: TRANSACTION_KIND_VALUES.map((value) => ({
      value,
      label: copy(KIND_MESSAGE_KEYS[value]),
    })),
    flowType: FLOW_TYPES.map((value) => ({ value, label: copy(FLOW_TYPE_MESSAGE_KEYS[value]) })),
  };
}

function empty(field: Condition["field"]): Condition {
  switch (field) {
    case "description":
      return textMatch;
    case "amountMinor":
      return { field, currency: "" };
    case "kind":
      return { field, values: [] };
    case "flowType":
      return { field, values: [] };
    case "currency":
      return { field, values: [] };
    case "merchantId":
    case "accountId":
    case "categoryId":
    case "tagId":
      return { field, values: [] };
    default: {
      const unexpected: never = field;
      return unexpected;
    }
  }
}

export function Values({
  id,
  label,
  values,
  items,
  onChange,
}: {
  id: string;
  label: string;
  values: readonly string[];
  items: readonly { value: string; label: string }[];
  onChange: (values: string[]) => void;
}) {
  const t = useTranslations("rules");
  const selected = new Set(values);
  const remaining = items.filter((item) => !selected.has(item.value));
  return (
    <div className="space-y-2">
      {[...values, ""].map((value, i) => {
        const current = items.find((item) => item.value === value) ?? {
          value,
          label: t("unavailable"),
        };
        return (
          <SelectField
            key={value}
            id={id + "-" + i}
            label={i === 0 ? label : t("additional", { field: label })}
            items={
              value ? [{ value: "", label: t("removeValue") }, current, ...remaining] : remaining
            }
            value={value || null}
            placeholder={t("choose")}
            disabled={!value && !remaining.length}
            onChange={(next) =>
              onChange([...values.slice(0, i), ...(next ? [next] : []), ...values.slice(i + 1)])
            }
          />
        );
      })}
    </div>
  );
}

export function Conditions({
  rows,
  change,
  choices,
  search,
  setSearch,
}: {
  rows: Condition[];
  change: (next: Condition[]) => void;
  choices: ReturnType<typeof useChoices>;
  search: string;
  setSearch: (value: string) => void;
}) {
  const t = useTranslations("rules");
  const fields = [
    { value: "description", label: t("description") },
    { value: "amountMinor", label: t("amountMinor") },
    { value: "currency", label: t("currency") },
    { value: "accountId", label: t("accountId") },
    { value: "merchantId", label: t("merchantId") },
    { value: "categoryId", label: t("categoryId") },
    { value: "tagId", label: t("tagId") },
    { value: "kind", label: t("kind") },
    { value: "flowType", label: t("flowType") },
  ] as const;
  return (
    <fieldset className="space-y-3 border-t border-border pt-3">
      <legend className="pr-3 font-medium">{t("condition")}</legend>
      {rows.map((row, index) => {
        const key = "condition-" + index;
        const set = (next: Condition) => change(rows.map((old, i) => (index === i ? next : old)));
        return (
          <div key={key} className="space-y-3 rounded-md border border-border p-3">
            <div className="grid grid-cols-2 gap-3">
              <SelectField
                id={key}
                label={t("field")}
                value={row.field}
                items={fields}
                onChange={(field) => set(empty(field))}
              />
              {row.field === "description" && (
                <SelectField
                  id={key + "-op"}
                  label={t("operator")}
                  value={row.op}
                  items={
                    [
                      { value: "contains", label: t("contains") },
                      { value: "equals", label: t("equals") },
                      { value: "prefix", label: t("prefix") },
                    ] as const
                  }
                  onChange={(op) => set({ ...row, op })}
                />
              )}
            </div>
            {row.field === "description" ? (
              <Field id={key + "-value"} label={t("value")}>
                <Input
                  id={key + "-value"}
                  value={row.value}
                  onChange={(e) => set({ ...row, value: e.target.value })}
                />
              </Field>
            ) : row.field === "amountMinor" ? (
              <>
                <SelectField
                  id={key + "-currency"}
                  label={t("currency")}
                  value={row.currency || null}
                  items={choices.currency}
                  onChange={(currency) => set({ ...row, currency })}
                />
                <div className="grid grid-cols-2 gap-2">
                  {(["min", "max"] as const).map((edge) => (
                    <Field key={edge} id={key + edge} label={edge === "min" ? t("min") : t("max")}>
                      <Input
                        className="font-mono tabular-nums"
                        type="number"
                        id={key + edge}
                        value={String(row[edge] ?? "")}
                        onChange={(e) =>
                          set({
                            ...row,
                            [edge]: e.target.value ? Number(e.target.value) : undefined,
                          })
                        }
                      />
                    </Field>
                  ))}
                </div>
              </>
            ) : (
              <>
                {row.field === "merchantId" && (
                  <Field id={key + "-query"} label={t("search")}>
                    <Input
                      id={key + "-query"}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </Field>
                )}
                <Values
                  id={key + "-value"}
                  label={t("value")}
                  values={row.values}
                  items={choices[row.field]}
                  onChange={(values) => {
                    const selected = new Set(values);
                    if (row.field === "kind")
                      set({
                        ...row,
                        values: TRANSACTION_KIND_VALUES.filter((v) => selected.has(v)),
                      });
                    else if (row.field === "flowType")
                      set({ ...row, values: FLOW_TYPES.filter((v) => selected.has(v)) });
                    else set({ ...row, values });
                  }}
                />
              </>
            )}
            {rows.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => change(rows.filter((_, i) => i !== index))}
              >
                {t("remove")}
              </Button>
            )}
          </div>
        );
      })}
      <Button variant="outline" size="sm" onClick={() => change([...rows, textMatch])}>
        {t("add")}
      </Button>
    </fieldset>
  );
}
