"use client";
import type { AppRouter } from "@sumdoor/api/trpc";
import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { Switch } from "@sumdoor/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useState } from "react";

import { useSheet } from "../../hooks/use-sheet";
import { ruleSheetParams } from "../../lib/search-params/rules";
import { useTRPC } from "../../trpc/client";
import { Field, SelectField } from "../accounts/field";
import { FLOW_TYPE_MESSAGE_KEYS, FLOW_TYPES } from "../categories/messages";
import type { SheetProps } from "../sheets/registry";
import { SheetLoading } from "../sheets/sheet-loading";
import { Conditions, useChoices, Values } from "./rule-fields";

type Outputs = inferRouterOutputs<AppRouter>["rules"];
type Saved = Outputs["list"]["rules"][number];
type Input = inferRouterInputs<AppRouter>["rules"]["applyRule"];
type Review = { preview: Outputs["preview"]; request: Input };
type Skips = Outputs["preview"]["skipped"];

function Skipped({ rows }: { rows: Skips }) {
  const t = useTranslations("rules");
  return (
    <section className="space-y-2">
      <h3 className="font-mono text-sm tabular-nums">{t("skips", { count: rows.length })}</h3>
      <ul className="space-y-2 text-xs text-muted-foreground">
        {rows.map((row) => (
          <li key={row.id} className="space-y-1">
            {
              {
                earlier_rule: t("earlierRule"),
                held: t("held"),
                locked: t("locked"),
                no_match: t("noMatch"),
                unchanged: t("unchanged"),
              }[row.reason]
            }{" "}
            <span className="block break-all font-mono">{row.id}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
function Run({ id, back }: { id: string; back: () => void }) {
  const t = useTranslations("rules");
  const trpc = useTRPC();
  const { close } = useSheet();
  const [, setParams] = useQueryStates(ruleSheetParams);
  const answer = useQuery(
    trpc.rules.list.queryOptions(
      { runId: id },
      {
        refetchInterval: (query) => {
          const status = query.state.data?.run?.status;
          return status === "completed" || status === "failed" ? false : 1000;
        },
      },
    ),
  );
  const row = answer.data?.run;
  if (answer.isError) return <Button onClick={() => void answer.refetch()}>{t("retry")}</Button>;
  if (!row) return <p role="status">{t("loading")}</p>;
  return (
    <div className="space-y-4" aria-live="polite">
      <StatusChip
        word={
          {
            pending: t("pending"),
            running: t("running"),
            failed: t("failed"),
            completed: t("completed"),
          }[row.status]
        }
        variant={
          row.status === "failed" ? "danger" : row.status === "completed" ? "positive" : "info"
        }
      />
      {row.status === "completed" && (
        <>
          <p className="font-mono tabular-nums">{t("changed", { count: row.affectedCount })}</p>
          <Skipped rows={row.skipped} />
          <Button onClick={() => void close()}>{t("done")}</Button>
          <ul className="break-all font-mono text-xs text-muted-foreground">
            {row.appliedIds.map((id) => (
              <li key={id}>{id}</li>
            ))}
          </ul>
        </>
      )}
      {row.status === "failed" && (
        <>
          <p role="alert">{t("failure")}</p>
          <Button
            onClick={() => {
              void setParams({ id: row.ruleId }, { history: "replace" });
              back();
            }}
          >
            {t("retry")}
          </Button>
        </>
      )}
    </div>
  );
}

function Editor({ rule, priority }: { rule: Saved | undefined; priority: number }) {
  const t = useTranslations("rules");
  const copy = useTranslations();
  const trpc = useTRPC();
  const client = useQueryClient();
  const { close } = useSheet();
  const create = useMutation(trpc.rules.create.mutationOptions());
  const update = useMutation(trpc.rules.update.mutationOptions());
  const apply = useMutation(trpc.rules.applyRule.mutationOptions());
  const [name, setName] = useState(rule?.name ?? "");
  const [order, setOrder] = useState(String(rule?.priority ?? priority));
  const [active, setActive] = useState(rule?.active ?? true);
  const [date, setDate] = useState(rule?.effectiveFrom ?? "");
  const [all, setAll] = useState<Saved["conditions"]["all"]>(
    rule?.conditions.all ?? [{ field: "description", op: "contains", value: "" }],
  );
  const [actions, setActions] = useState<Saved["actions"]>(rule?.actions ?? {});
  const [more, setMore] = useState(
    Boolean(actions.addTagIds || actions.removeTagIds || actions.flowType || actions.merchantId),
  );
  const [search, setSearch] = useState("");
  const choices = useChoices(search);
  const [review, setReview] = useState<Review | null>(null);
  const [run, setRun] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const definition = {
    name,
    priority: Number(order),
    effectiveFrom: date,
    conditions: { all },
    actions,
  };
  const dirty =
    rule &&
    (rule.name !== name ||
      rule.active !== active ||
      rule.priority !== Number(order) ||
      rule.effectiveFrom !== date ||
      JSON.stringify(rule.conditions.all) !== JSON.stringify(all) ||
      JSON.stringify(rule.actions) !== JSON.stringify(actions));
  const valid = name.trim() && date && order && Object.values(actions).some(Boolean);
  const preview = async () => {
    const draft = { ...definition, draftId: crypto.randomUUID() };
    const mode = rule ? { ruleId: rule.id } : { draft };
    const fetchPreview = (input: Parameters<typeof trpc.rules.preview.queryOptions>[0]) =>
      client.fetchQuery(
        trpc.rules.preview.queryOptions(input, { retry: false, staleTime: 0, gcTime: 0 }),
      );
    const first = await fetchPreview(mode);
    const transactionIds = [...first.changes, ...first.skipped].map((row) => row.id);
    const exact = !rule && transactionIds.length ? { draft, transactionIds } : mode;
    const result = exact === mode ? first : await fetchPreview(exact);
    setReview({
      preview: result,
      request: {
        ...exact,
        previewRevision: result.previewRevision,
        mutationId: crypto.randomUUID(),
      },
    });
  };
  const save = async () => {
    if (rule) await update.mutateAsync({ ...definition, id: rule.id, active });
    else await create.mutateAsync({ ...definition, active });
    await client.invalidateQueries(trpc.rules.list.queryFilter());
    await close();
  };
  const perform = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await work();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  function reset() {
    setReview(null);
    setRun(null);
    setFailed(false);
  }
  const title = run ? t("run") : review ? t("preview") : rule ? t("edit") : t("create");
  const unchanged = { value: "", label: t("none") };
  const names = new Map(choices.categoryId.map((item) => [item.value, item.label]));
  return (
    <>
      <SheetHeader>
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>{review && !run ? t("confirm") : t("sheetIntro")}</SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-6 pb-6 text-sm">
        {failed && (
          <p role="alert" className="text-danger-ink">
            {t("failure")}
          </p>
        )}
        {run ? (
          <Run id={run} back={reset} />
        ) : review ? (
          <div className="space-y-4">
            <p className="font-medium">{name}</p>
            <p role="status" className="font-mono tabular-nums">
              {review.preview.affectedCount
                ? t("previewCount", { count: review.preview.affectedCount })
                : t("nothing")}
            </p>
            <Skipped rows={review.preview.skipped} />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy} onClick={reset}>
                {t("back")}
              </Button>
              <Button
                disabled={busy || !review.preview.affectedCount}
                onClick={() =>
                  void perform(async () => {
                    const result = await apply.mutateAsync(review.request);
                    setRun(result.runId);
                    await client.invalidateQueries(trpc.rules.list.queryFilter());
                  })
                }
              >
                {busy ? t("working") : rule ? t("apply") : t("saveApply")}
              </Button>
            </div>
            <ul className="divide-y divide-border">
              {review.preview.changes.map(({ id, actions, splitFlows }) => (
                <li className="space-y-1 py-2" key={id}>
                  <div className="break-all font-mono text-xs text-muted-foreground">{id}</div>
                  {actions.categoryId && (
                    <p>
                      {t("categoryId")} · {names.get(actions.categoryId) ?? actions.categoryId}
                    </p>
                  )}
                  {actions.displayName && (
                    <p>
                      {t("displayName")} · {actions.displayName}
                    </p>
                  )}
                  {actions.flowType && (
                    <p>
                      {t("flowType")} · {copy(FLOW_TYPE_MESSAGE_KEYS[actions.flowType])}
                    </p>
                  )}
                  {splitFlows?.map((part) => (
                    <p key={part.id}>
                      {t("splitFlows")} · {copy(FLOW_TYPE_MESSAGE_KEYS[part.flowType])}
                    </p>
                  ))}
                  {actions.merchantId && (
                    <p>
                      {t("merchantId")} ·{" "}
                      {choices.merchantId.find((m) => m.value === actions.merchantId)?.label ??
                        actions.merchantId}
                    </p>
                  )}
                  {(["addTagIds", "removeTagIds"] as const).map((field) =>
                    actions[field]?.map((tag) => (
                      <p key={tag}>
                        {field === "addTagIds" ? t("addTagIds") : t("removeTagIds")} ·{" "}
                        {choices.tagId.find((c) => c.value === tag)?.label ?? tag}
                      </p>
                    )),
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            <Field id="rule-name" label={t("name")}>
              <Input id="rule-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <div className="grid grid-cols-[1fr_2fr] gap-3">
              <Field id="rule-priority" label={t("priority")}>
                <Input
                  className="font-mono tabular-nums"
                  id="rule-priority"
                  type="number"
                  value={order}
                  onChange={(e) => setOrder(e.target.value)}
                />
              </Field>
              <Field id="rule-date" label={t("effectiveFrom")}>
                <Input
                  id="rule-date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </Field>
            </div>
            <Field id="rule-active" label={t("active")}>
              <Switch id="rule-active" checked={active} onCheckedChange={setActive} />
            </Field>
            <Conditions
              rows={all}
              change={setAll}
              choices={choices}
              search={search}
              setSearch={setSearch}
            />
            <fieldset className="space-y-3 border-t border-border pt-3">
              <legend className="pr-3 font-medium">{t("change")}</legend>
              <SelectField
                id="rule-category"
                label={t("categoryId")}
                items={[unchanged, ...choices.categoryId]}
                value={actions.categoryId ?? ""}
                onChange={(id) => setActions({ ...actions, categoryId: id || undefined })}
              />
              <Field id="rule-display" label={t("displayName")}>
                <Input
                  id="rule-display"
                  value={actions.displayName ?? ""}
                  onChange={(e) =>
                    setActions({ ...actions, displayName: e.target.value || undefined })
                  }
                />
              </Field>
              <Button variant="link" aria-expanded={more} onClick={() => setMore(!more)}>
                {t("optional")}
              </Button>
              {more && (
                <>
                  <SelectField
                    id="rule-flow"
                    label={t("flowType")}
                    items={[unchanged, ...choices.flowType.filter((f) => f.value !== "transfer")]}
                    value={actions.flowType ?? ""}
                    onChange={(value) =>
                      setActions({ ...actions, flowType: FLOW_TYPES.find((f) => f === value) })
                    }
                  />
                  <Field id="rule-merchant-query" label={t("search")}>
                    <Input
                      id="rule-merchant-query"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </Field>
                  <SelectField
                    id="rule-merchant"
                    label={t("merchantId")}
                    items={[unchanged, ...choices.merchantId]}
                    value={actions.merchantId ?? ""}
                    onChange={(value) => setActions({ ...actions, merchantId: value || undefined })}
                  />
                  {(["addTagIds", "removeTagIds"] as const).map((field) => (
                    <Values
                      key={field}
                      id={field}
                      label={field === "addTagIds" ? t("addTagIds") : t("removeTagIds")}
                      values={actions[field] ?? []}
                      items={choices.tagId.filter(
                        (item) =>
                          !actions[field === "addTagIds" ? "removeTagIds" : "addTagIds"]?.includes(
                            item.value,
                          ),
                      )}
                      onChange={(values) =>
                        setActions({ ...actions, [field]: values.length ? values : undefined })
                      }
                    />
                  ))}
                </>
              )}
            </fieldset>
            {dirty && <p className="text-muted-foreground">{t("saveFirst")}</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                variant={dirty || !active ? "default" : "outline"}
                disabled={busy || !valid || (!!rule && !dirty)}
                onClick={() => void perform(save)}
              >
                {t("save")}
              </Button>
              <Button
                disabled={!valid || busy || !!dirty || !active}
                onClick={() => void perform(preview)}
              >
                {busy ? t("working") : t("preview")}
              </Button>
            </div>
          </>
        )}
      </div>
    </>
  );
}

export default function RuleSheet({ id }: SheetProps) {
  const t = useTranslations("rules");
  const trpc = useTRPC();
  const list = useQuery(trpc.rules.list.queryOptions({}));
  if (list.isPending) return <SheetLoading />;
  const rule = list.data?.rules.find((row) => row.id === id);
  if (!list.data || (id && !rule))
    return (
      <SheetHeader>
        <SheetTitle>{t("failure")}</SheetTitle>
        <Button onClick={() => void list.refetch()}>{t("retry")}</Button>
      </SheetHeader>
    );
  return <Editor key={id} rule={rule} priority={list.data.rules.length + 1} />;
}
