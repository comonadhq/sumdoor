import { Button } from "@sumdoor/ui/components/button";
import { PlusIcon } from "@sumdoor/ui/components/icons";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { useState } from "react";

import { useSheet } from "../../hooks/use-sheet";
import { createdAccountParser } from "../../lib/search-params/accounts";
import { useTRPC } from "../../trpc/client";
import { SelectField } from "../accounts/field";
import { hasCurrency } from "../accounts/has-currency";
import { LoadFailed } from "../accounts/load-failed";
import { encodeFile, type Mapping } from "./contract";
import { ImportError } from "./refusal";

interface TargetProps {
  readonly file: File;
  readonly mapping: Mapping;
  readonly currencies: readonly string[];
  readonly back: () => void;
  readonly created: (ids: string[]) => Promise<void>;
}

export function TargetStep({ file, mapping, currencies, back, created }: TargetProps) {
  const t = useTranslations();
  const trpc = useTRPC();
  const accounts = useQuery(trpc.accounts.list.queryOptions());
  const { openCreateAccount } = useSheet();
  const [createdAccount] = useQueryState("createdAccount", createdAccountParser);
  const [selected, select] = useState<Record<string, string>>({});
  const create = useMutation(
    trpc.imports.create.mutationOptions({ gcTime: 0, meta: { deferRouterRefresh: true } }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (accounts.isError)
    return (
      <LoadFailed
        message={t("imports.targets.error")}
        queries={[accounts]}
        onRetry={() => void accounts.refetch()}
      />
    );
  if (!accounts.data) return <Skeleton className="h-48 w-full" />;
  const available = accounts.data.data.filter(hasCurrency);
  const groups = currencies.map((currency) => {
    const choices = available.filter((account) => account.currency === currency);
    const added = choices.find((account) => account.id === createdAccount);
    const id =
      selected[currency] ?? added?.id ?? (choices.length === 1 ? choices[0]?.id : undefined);
    return { currency, choices, id };
  });
  async function preview() {
    setBusy(true);
    setError(null);
    try {
      const targets = groups.map(({ currency, id }) => ({ currency, accountId: id || null }));
      const { batches } = await create.mutateAsync({
        file: await encodeFile(file),
        mapping,
        targets,
      });
      await created(batches.map(({ id }) => id));
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto max-w-2xl space-y-5">
      <div className="space-y-1">
        <h2 className="text-base font-medium">{t("imports.targets.heading")}</h2>
        <p className="text-muted-foreground">{t("imports.targets.hint")}</p>
      </div>
      {groups.map(({ currency, choices, id }) => (
        <SelectField
          key={currency}
          id={"import-" + currency}
          label={t("imports.targets.account", { currency })}
          value={id ?? null}
          placeholder={t("imports.targets.pick")}
          disabled={busy}
          hint={choices.length ? undefined : t("imports.targets.none", { currency })}
          items={[
            ...choices.map((account) => ({ value: account.id, label: account.name })),
            { value: "", label: t("imports.targets.skip") },
          ]}
          onChange={(value) => select({ ...selected, [currency]: value })}
        />
      ))}
      <Button variant="outline" disabled={busy} onClick={() => void openCreateAccount()}>
        <PlusIcon aria-hidden />
        {t("imports.targets.new")}
      </Button>
      {error !== null && <ImportError error={error} />}
      <div className="flex justify-between gap-3 border-t border-border pt-4">
        <Button variant="outline" disabled={busy} onClick={back}>
          {t("imports.back")}
        </Button>
        <Button
          disabled={
            busy || !groups.some(({ id }) => id) || groups.some(({ id }) => id === undefined)
          }
          onClick={() => void preview()}
        >
          {busy ? t("imports.targets.busy") : t("imports.targets.preview")}
        </Button>
      </div>
    </section>
  );
}
