"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sumdoor/ui/components/dialog";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useTRPC } from "../../trpc/client";

type Selection = ReadonlySet<string>;
type Tools = readonly { readonly name: string; readonly scope: string }[];

export function DisabledTools({
  names,
  selected,
  onChange,
  pending = false,
  editing = false,
}: {
  readonly names: readonly string[];
  readonly selected: Selection;
  readonly onChange: (next: Selection) => void;
  readonly pending?: boolean;
  readonly editing?: boolean;
}) {
  const t = useTranslations("settings.developer.apiKeys");
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const matches = names.filter((name) => name.includes(query));
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">{t("disabledToolsLabel")}</legend>
      <p className="text-xs text-muted-foreground">{t("disabledToolsDescription")}</p>
      {editing ? (
        <Input
          type="search"
          aria-label={t("searchTools")}
          placeholder={t("searchTools")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      ) : null}
      <div
        className={
          editing
            ? "max-h-64 overflow-y-auto rounded-md border border-border"
            : "max-h-36 overflow-y-auto rounded-md border border-border"
        }
      >
        {matches.map((name) => {
          const id = `disable-tool-${name}`;
          return (
            <div key={name} className="flex items-center gap-3 px-3 hover:bg-accent">
              <Checkbox
                id={id}
                disabled={pending}
                checked={selected.has(name)}
                onCheckedChange={(checked) => {
                  const next = new Set(selected);
                  if (checked === true) next.add(name);
                  else next.delete(name);
                  onChange(next);
                }}
              />
              <Label
                htmlFor={id}
                className="min-h-9 min-w-0 flex-1 py-2 font-mono text-xs wrap-anywhere"
              >
                {name}
              </Label>
            </div>
          );
        })}
        {matches.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">{t("noToolsFound")}</p>
        ) : null}
      </div>
      {editing ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("disabledCount", { count: selected.size })}
        </p>
      ) : null}
    </fieldset>
  );
}

export type EditableKey = {
  readonly id: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly disabledTools: readonly string[];
};

export function EditToolsDialog({
  apiKey,
  tools,
  close,
  unavailable,
}: {
  readonly apiKey: EditableKey;
  readonly tools: Tools;
  readonly close: () => void;
  readonly unavailable: () => void;
}) {
  const t = useTranslations("settings.developer");
  const trpc = useTRPC();
  const client = useQueryClient();
  const [selected, setSelected] = useState<Selection>(() => new Set(apiKey.disabledTools));
  const save = useMutation(
    trpc.developer.apiKeys.updateDisabledTools.mutationOptions({
      onSuccess: close,
      onError: async (error) => {
        if (error.data?.code === "FORBIDDEN") {
          unavailable();
          await client.invalidateQueries({ queryKey: trpc.developer.apiKeys.list.queryKey() });
        }
        if (error.data?.code === "BAD_REQUEST") {
          await client.invalidateQueries({ queryKey: trpc.developer.tools.list.queryKey() });
        }
      },
    }),
  );
  const scopes = new Set(apiKey.scopes);
  const granted = tools.filter((tool) => scopes.has(tool.scope)).map((tool) => tool.name);
  const names = [...new Set([...apiKey.disabledTools, ...granted, ...selected])];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close();
      }}
    >
      <DialogContent>
        <DialogHeader className="pr-6">
          <DialogTitle>{t("apiKeys.editAction")}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {t("apiKeys.editDescription", { name: apiKey.name })}
          </DialogDescription>
        </DialogHeader>
        <DisabledTools
          names={names}
          selected={selected}
          onChange={setSelected}
          pending={save.isPending}
          editing
        />
        {save.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {save.error.data?.code === "BAD_REQUEST"
              ? t("errors.invalidTools")
              : save.error.data?.code === "CAPABILITY_REQUIRED"
                ? t("errors.aal2Required")
                : t("errors.saveFailed")}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>
            {t("apiKeys.createCancel")}
          </Button>
          <Button
            type="button"
            disabled={save.isPending}
            onClick={() => save.mutate({ id: apiKey.id, disabledTools: [...selected] })}
          >
            {save.isPending ? t("apiKeys.saving") : t("apiKeys.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
