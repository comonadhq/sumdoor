"use client";

import { createBrowserSupabase } from "@sumdoor/supabase/clients/browser";
import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import { useTRPC } from "../../trpc/client";

export function Upload({
  spaceId,
  open,
}: {
  readonly spaceId: string;
  readonly open: (id: string) => void;
}) {
  const trpc = useTRPC();
  const t = useTranslations("inbox");
  const input = useRef<HTMLInputElement>(null);
  const upload = useMutation(trpc.inbox.upload.mutationOptions());
  const [state, set] = useState<"idle" | "busy" | "failed">("idle");
  async function send(file?: File) {
    if (!file || state === "busy") return;
    set("busy");
    try {
      const uploadPath = spaceId + "/uploads/" + crypto.randomUUID();
      const vault = createBrowserSupabase().storage.from("vault");
      const signed = await vault.createSignedUploadUrl(uploadPath);
      if (signed.error) throw signed.error;
      const saved = await vault.uploadToSignedUrl(uploadPath, signed.data.token, file);
      if (saved.error) throw saved.error;
      const { inboxItemId } = await upload.mutateAsync({ uploadPath });
      set("idle");
      open(inboxItemId);
    } catch {
      set("failed");
    }
  }
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed border-input bg-card p-4"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        void send(event.dataTransfer.files[0]);
      }}
    >
      <div className="space-y-1">
        <p className="font-medium">{t("drop")}</p>
        <p id="upload-help" className="text-xs text-muted-foreground">
          {t("formats")}
        </p>
      </div>
      <Input
        type="file"
        hidden
        ref={input}
        accept="application/pdf,image/jpeg,image/png,image/webp"
        aria-label={t("upload")}
        onChange={(event) => {
          void send(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }}
      />
      <Button
        disabled={state === "busy"}
        aria-describedby="upload-help"
        onClick={() => input.current?.click()}
      >
        {state === "busy" ? t("busy") : t("upload")}
      </Button>
      {state === "failed" && (
        <p role="alert" className="text-danger-ink">
          {t("uploadFailed")}
        </p>
      )}
    </div>
  );
}
