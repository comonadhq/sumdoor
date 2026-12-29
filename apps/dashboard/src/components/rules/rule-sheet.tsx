"use client";
import type { AppRouter } from "@sumdoor/api/trpc";
import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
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
import { LoadFailed } from "../accounts/load-failed";
import { FLOW_TYPES } from "../categories/messages";
import type { SheetProps } from "../sheets/registry";
import { SheetLoading } from "../sheets/sheet-loading";
import { Conditions, useChoices, Values } from "./rule-fields";
import { digits, PreviewSummary, RunSummary } from "./rule-summary";

type Outputs = inferRouterOutputs<AppRouter>["rules"];
type Saved = Outputs["list"]["rules"][number];
type Input = inferRouterInputs<AppRouter>["rules"]["applyRule"];
type Review = { preview: Outputs["preview"]; request: Input };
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
  if (answer.isError)
    return (
      <LoadFailed queries={[answer]} message={t("failure")} onRetry={() => void answer.refetch()} />
    );
  if (!row) return <Skeleton className="h-24" role="status" aria-label={t("loading")} />;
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
          <p>{t.rich("changed", { count: row.affectedCount, digits })}</p>
          <RunSummary ids={row.appliedIds} skipped={row.skipped} />
          <Button onClick={() => void close()}>{t("done")}</Button>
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

function hasEdits(rule: Saved, definition: Omit<Saved, "id" | "active">, active: boolean) {
  return (
    rule.name !== definition.name ||
    rule.active !== active ||
    rule.priority !== definition.priority ||
    rule.effectiveFrom !== definition.effectiveFrom ||
    JSON.stringify(rule.conditions) !== JSON.stringify(definition.conditions) ||
    JSON.stringify(rule.actions) !== JSON.stringify(definition.actions)
  );
}

function useRuleForm(rule: Saved | undefined, priority: number) {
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
  const choices = useChoices(search, [
    ...all.flatMap((condition) => (condition.field === "merchantId" ? condition.values : [])),
    ...(actions.merchantId ? [actions.merchantId] : []),
  ]);
  const definition = {
    name,
    priority: Number(order),
    effectiveFrom: date,
    conditions: { all },
    actions,
  };
  const dirty = rule && hasEdits(rule, definition, active);
  const valid = name.trim() && date && order && Object.values(actions).some(Boolean);

  return {
    definition,
    active,
    order,
    all,
    more,
    search,
    choices,
    dirty,
    valid,
    setName,
    setDate,
    setOrder,
    setActive,
    setAll,
    setActions,
    setMore,
    setSearch,
  };
}

type Form = ReturnType<typeof useRuleForm>;
function Actions({ form }: { form: Form }) {
  const t = useTranslations("rules");
  const {
    definition: { actions },
    more,
    setMore,
    choices,
    search,
    setSearch,
    setActions,
  } = form;
  const unchanged = { value: "", label: t("none") };
  const opposite = {
    addTagIds: new Set(actions.removeTagIds),
    removeTagIds: new Set(actions.addTagIds),
  };
  return (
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
          onChange={(e) => setActions({ ...actions, displayName: e.target.value || undefined })}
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
              items={choices.tagId.filter((item) => !opposite[field].has(item.value))}
              onChange={(values) =>
                setActions({ ...actions, [field]: values.length ? values : undefined })
              }
            />
          ))}
        </>
      )}
    </fieldset>
  );
}

function RuleForm({
  form,
  busy,
  editing,
  save,
  preview,
}: {
  form: Form;
  busy: boolean;
  editing: boolean;
  save: () => void;
  preview: () => void;
}) {
  const t = useTranslations("rules");
  const {
    definition: { name, effectiveFrom: date },
    active,
    order,
    all,
    search,
    choices,
    dirty,
    valid,
    setName,
    setDate,
    setOrder,
    setActive,
    setAll,
    setSearch,
  } = form;
  return (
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
      <Actions form={form} />
      {dirty && <p className="text-muted-foreground">{t("saveFirst")}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={dirty || !active ? "default" : "outline"}
          disabled={busy || !valid || (editing && !dirty)}
          onClick={save}
        >
          {t("save")}
        </Button>
        <Button
          variant={dirty || !active ? "outline" : "default"}
          disabled={!valid || busy || !!dirty || !active}
          onClick={preview}
        >
          {busy ? t("working") : t("preview")}
        </Button>
      </div>
    </>
  );
}

function Preview({
  name,
  review,
  choices,
  busy,
  editing,
  confirm,
  reset,
}: {
  name: string;
  review: Review;
  choices: Form["choices"];
  busy: boolean;
  editing: boolean;
  confirm: () => void;
  reset: () => void;
}) {
  const t = useTranslations("rules");
  return (
    <div className="space-y-4">
      <p className="font-medium">{name}</p>
      <PreviewSummary preview={review.preview} choices={choices} />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={reset}>
          {t("back")}
        </Button>
        <Button disabled={busy || !review.preview.affectedCount} onClick={confirm}>
          {busy ? t("working") : editing ? t("apply") : t("saveApply")}
        </Button>
      </div>
    </div>
  );
}

function Editor({ rule, priority }: { rule: Saved | undefined; priority: number }) {
  const t = useTranslations("rules");
  const trpc = useTRPC();
  const client = useQueryClient();
  const { close } = useSheet();
  const create = useMutation(trpc.rules.create.mutationOptions());
  const update = useMutation(trpc.rules.update.mutationOptions());
  const apply = useMutation(trpc.rules.applyRule.mutationOptions());
  const form = useRuleForm(rule, priority);
  const { definition, active } = form;
  const [review, setReview] = useState<Review | null>(null);
  const [run, setRun] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ error: unknown; retry: () => Promise<void> } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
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
    setFailure(null);
    try {
      await work();
    } catch (error) {
      setFailure({ error, retry: work });
    } finally {
      setBusy(false);
    }
  };
  function reset() {
    setReview(null);
    setRun(null);
    setFailure(null);
  }
  const title = run ? t("run") : review ? t("preview") : rule ? t("edit") : t("create");

  return (
    <>
      <SheetHeader>
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>
          {run ? t("runIntro") : review ? t("confirm") : t("sheetIntro")}
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-6 pb-6 text-sm">
        {failure && (
          <LoadFailed
            message={t("failure")}
            queries={[failure]}
            onRetry={() => void perform(failure.retry)}
          />
        )}
        {run ? (
          <Run id={run} back={reset} />
        ) : review ? (
          <Preview
            review={review}
            choices={form.choices}
            name={definition.name}
            busy={busy}
            reset={reset}
            editing={!!rule}
            confirm={() =>
              void perform(async () => {
                const result = await apply.mutateAsync(review.request);
                setRun(result.runId);
                await client.invalidateQueries(trpc.rules.list.queryFilter());
              })
            }
          />
        ) : (
          <RuleForm
            form={form}
            busy={busy}
            editing={!!rule}
            save={() => void perform(save)}
            preview={() => void perform(preview)}
          />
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
        <SheetTitle>{t("heading")}</SheetTitle>
        <LoadFailed queries={[list]} message={t("failure")} onRetry={() => void list.refetch()} />
      </SheetHeader>
    );
  return <Editor key={id} rule={rule} priority={list.data.rules.length + 1} />;
}
