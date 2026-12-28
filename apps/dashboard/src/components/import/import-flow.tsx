"use client";

import { Button } from "@sumdoor/ui/components/button";
import { CheckIcon, FileTextIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import { cn } from "@sumdoor/ui/lib/utils";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useRef, useState } from "react";

import { importParams, importSteps as steps } from "../../lib/search-params/import";
import { useTRPC } from "../../trpc/client";
import { BatchList } from "./batch-list";
import { type Draft, encodeFile, type Mapping } from "./contract";
import { MappingStep } from "./mapping";
import { PreviewStep } from "./preview";
import { ImportError } from "./refusal";
import { TargetStep } from "./targets";

const stepKeys = {
  file: "imports.steps.file",
  mapping: "imports.steps.mapping",
  targets: "imports.steps.targets",
  preview: "imports.steps.preview",
} as const;
const maxBytes = 5 * 1024 * 1024;
const draftKey = (space: string, id: string | null) => ["import", space, id] as const;

export function ImportFlow({ spaceId }: { readonly spaceId: string }) {
  const t = useTranslations();
  const trpc = useTRPC();
  const client = useQueryClient();
  const [{ step, batch, mapping, next }, navigate] = useQueryStates(importParams, {
    history: "push",
  });
  const { data: draft } = useQuery<Draft>({
    queryKey: draftKey(spaceId, mapping),
    queryFn: skipToken,
  });
  const [error, setError] = useState<{ scope: string; cause: unknown } | null>(null);
  const [busy, setBusy] = useState(false);
  const picking = useRef(false);
  const canTarget = Boolean(draft?.proposal.mapping && draft.proposal.currencies?.length);
  const active = batch
    ? "preview"
    : draft && step === "targets" && canTarget
      ? "targets"
      : draft && (step === "mapping" || step === "targets")
        ? "mapping"
        : "file";
  const index = steps.indexOf(active);
  const scope = `${active}:${mapping ?? ""}`;
  if (error !== null && error.scope !== scope) setError(null);

  async function propose(file: File, columns?: Mapping) {
    if (picking.current) return;
    setError(null);
    if (file.size > maxBytes) {
      setError({ scope, cause: "file" });
      return;
    }
    picking.current = true;
    setBusy(true);
    try {
      const result = await client.fetchQuery(
        trpc.imports.proposeMapping.queryOptions(
          { file: await encodeFile(file), ...(columns && { mapping: columns }) },
          { retry: false, gcTime: 0, staleTime: 0 },
        ),
      );
      if (result.state === "empty") {
        setError({ scope, cause: "empty_file" });
        return;
      }
      const id = crypto.randomUUID();
      client.setQueryData<Draft>(draftKey(spaceId, id), { file, proposal: result.data });
      await navigate(
        { step: "mapping", mapping: id, batch: null, createdAccount: null, view: null },
        { history: columns ? "replace" : "push" },
      );
    } catch (cause) {
      setError({ scope, cause });
    } finally {
      picking.current = false;
      setBusy(false);
    }
  }
  function goTo(step: "mapping" | "targets") {
    setError(null);
    void navigate({ step });
  }
  function startOver() {
    setError(null);
    void navigate({ step: "file", mapping: null, batch: null, createdAccount: null, view: null });
  }
  return (
    <div className="space-y-8 text-sm">
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-semibold tracking-tight">{t("imports.title")}</h1>
          {active !== "file" && (
            <Button variant="ghost" disabled={busy} onClick={startOver}>
              {t("imports.restart")}
            </Button>
          )}
        </div>
        <ol className="grid grid-cols-4 gap-2">
          {steps.map((name, i) => (
            <li
              key={name}
              aria-current={index === i ? "step" : undefined}
              className={cn(
                "flex items-center gap-1.5 border-b-2 pb-2 text-xs sm:text-sm",
                i <= index ? "border-foreground" : "border-border text-muted-foreground",
                i === index && "font-medium",
              )}
            >
              {i < index ? (
                <CheckIcon aria-hidden />
              ) : (
                <span className="font-mono tabular-nums">{i + 1}</span>
              )}
              {t(stepKeys[name])}
            </li>
          ))}
        </ol>
      </div>
      {batch ? (
        <PreviewStep key={batch.join(",")} ids={batch} spaceId={spaceId} next={next} />
      ) : active === "targets" && draft?.proposal.mapping && draft.proposal.currencies ? (
        <TargetStep
          file={draft.file}
          mapping={draft.proposal.mapping}
          currencies={draft.proposal.currencies}
          back={() => goTo("mapping")}
          created={async (ids) => {
            await navigate({
              step: "preview",
              batch: ids,
              mapping: null,
              createdAccount: null,
              view: null,
            });
            client.removeQueries({ queryKey: ["import", spaceId], type: "inactive" });
          }}
        />
      ) : (
        <div className="mx-auto max-w-2xl space-y-4">
          {active === "mapping" && draft ? (
            <MappingStep
              key={mapping}
              draft={draft}
              busy={busy}
              validate={(columns) => void propose(draft.file, columns)}
              cancelEdit={() => setError(null)}
              proceed={() => goTo("targets")}
            />
          ) : (
            <FileStep busy={busy} pick={(file) => void propose(file)} expired={step !== "file"} />
          )}
          {error?.scope === scope && <ImportError error={error.cause} />}
          {active === "file" && <BatchList spaceId={spaceId} />}
        </div>
      )}
    </div>
  );
}

function FileStep({
  busy,
  pick,
  expired,
}: {
  readonly busy: boolean;
  readonly pick: (file: File) => void;
  readonly expired: boolean;
}) {
  const t = useTranslations("imports");
  const input = useRef<HTMLInputElement>(null);
  return (
    <section className="space-y-4">
      <div
        className="flex flex-col items-center gap-4 rounded-md border border-dashed border-input bg-card px-4 py-12 text-center"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const file = event.dataTransfer.files[0];
          if (file && !busy) pick(file);
        }}
      >
        <FileTextIcon size="nav" aria-hidden />
        <div className="space-y-1">
          <h2 className="text-base font-medium">{t("file.heading")}</h2>
          <p className="text-muted-foreground">
            {t("file.hint", { size: maxBytes / 1024 / 1024 })}
          </p>
        </div>
        <Input
          hidden
          ref={input}
          type="file"
          accept=".csv,text/csv"
          aria-label={t("file.pick")}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) pick(file);
          }}
        />
        <Button disabled={busy} onClick={() => input.current?.click()}>
          {busy ? t("file.busy") : t("file.pick")}
        </Button>
      </div>
      {expired && <p role="status">{t("file.expired")}</p>}
      <p className="text-sm text-muted-foreground">{t("file.privacy")}</p>
    </section>
  );
}
