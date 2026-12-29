"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useTRPC } from "../../trpc/client";
import { Field } from "../accounts/field";

export function Senders({
  blocks,
}: {
  readonly blocks: readonly { senderPattern: string; reason: string | null }[];
}) {
  const t = useTranslations("inbox");
  const trpc = useTRPC();
  const [sender, setSender] = useState("");
  const change = useMutation(trpc.inbox.setSenderBlock.mutationOptions());
  return (
    <section className="space-y-4 rounded-md border border-border bg-card p-4">
      <h2 className="font-medium">{t("senders")}</h2>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          change.mutate(
            { senderPattern: sender, blocked: true },
            { onSuccess: () => setSender("") },
          );
        }}
      >
        <Field label={t("sender")} id="sender" hint={t("senderHint")}>
          <Input
            id="sender"
            required
            aria-invalid={change.isError || undefined}
            aria-describedby={change.isError ? "sender-hint sender-error" : "sender-hint"}
            value={sender}
            onChange={(e) => setSender(e.currentTarget.value)}
          />
        </Field>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!sender.trim() || change.isPending}
        >
          {t("block")}
        </Button>
      </form>
      {blocks.map(({ senderPattern, reason }) => (
        <div
          key={senderPattern}
          className="flex items-center justify-between gap-2 border-t border-border pt-3"
        >
          <div className="text-xs wrap-anywhere">
            {senderPattern}
            {reason && <p className="mt-1 text-muted-foreground">{reason}</p>}
          </div>
          <Button
            variant="ghost"
            size="sm"
            disabled={change.isPending}
            onClick={() => change.mutate({ senderPattern, blocked: false })}
          >
            {t("allow")}
          </Button>
        </div>
      ))}
      {change.isError && (
        <p id="sender-error" role="alert" className="text-danger-ink">
          {t("senderError")}
        </p>
      )}
    </section>
  );
}
