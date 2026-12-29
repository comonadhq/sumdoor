"use client";

import { createBrowserSupabase } from "@sumdoor/supabase/clients/browser";
import { Button } from "@sumdoor/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sumdoor/ui/components/dialog";
import { Input } from "@sumdoor/ui/components/input";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRef, useState } from "react";

import { INBOX_PREVIEW } from "../../lib/search-params/inbox";
import { useTRPC } from "../../trpc/client";
import { readDoorErrorData } from "./bulk-bar";
import type { TransactionDetail } from "./door-types";

const vault = () => createBrowserSupabase().storage.from("vault");
const SIGNED_SECONDS = 3600;

type Attachment = TransactionDetail["attachments"][number];

function AttachmentLink({
  file,
  index,
  removing,
}: {
  readonly file: Attachment;
  readonly index: number;
  readonly removing: boolean;
}) {
  const t = useTranslations("ledger.transactions.files");
  const link = useQuery({
    queryKey: ["transaction-attachment", file.path],
    enabled: !removing,
    queryFn: async () => {
      const { data, error } = await vault().createSignedUrl(file.path, SIGNED_SECONDS);
      if (error) throw error;
      return data.signedUrl;
    },
    staleTime: SIGNED_SECONDS * 500,
    refetchInterval: SIGNED_SECONDS * 500,
    retry: false,
  });
  const values = { kind: file.kind, index };
  const name = t("name", values);
  if (link.isError) return <span>{t("unavailable")}</span>;
  if (!link.data) return <span>{name}</span>;
  return (
    <a
      className={cn("underline underline-offset-4", focusRing)}
      href={link.data}
      target="_blank"
      rel="noreferrer"
      aria-label={t("open", values)}
    >
      {name}
    </a>
  );
}

type Confirmation = { attachmentId: string; confirmToken: string; effect: string };

export function TransactionFiles({ transaction }: { readonly transaction: TransactionDetail }) {
  const t = useTranslations("ledger.transactions.files");
  const inbox = useTranslations();
  const trpc = useTRPC();
  const { data: profile } = useQuery(trpc.profile.get.queryOptions());
  const input = useRef<HTMLInputElement>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [failed, setFailed] = useState(false);
  const [uploading, setUploading] = useState(false);
  const { id } = transaction;
  const scope = { id: `transaction:${id}` };
  const attach = useMutation(trpc.transactions.attach.mutationOptions({ scope }));
  const detach = useMutation(trpc.transactions.detach.mutationOptions({ scope }));
  const upload = async (file: File | undefined) => {
    if (!profile || !file || uploading) return;
    const uploadPath = `${profile.space.id}/uploads/${crypto.randomUUID()}`;
    setUploading(true);
    setFailed(false);
    try {
      const storage = vault();
      const signed = await storage.createSignedUploadUrl(uploadPath);
      if (signed.error) throw signed.error;
      const written = await storage.uploadToSignedUrl(uploadPath, signed.data.token, file);
      if (written.error) throw written.error;
      await attach.mutateAsync({ id, uploadPath });
    } catch {
      setFailed(true);
    } finally {
      setUploading(false);
    }
  };
  const remove = (attachmentId: string, confirmToken?: string) => {
    const payload = { id, attachmentId, confirmToken };
    detach.mutate(payload, {
      onSuccess: () => setConfirmation(null),
      onError: (error) => {
        const result = readDoorErrorData(error);
        if (result?.code === "CONFIRM_REQUIRED" && result.reason && result.confirmToken) {
          setConfirmation({
            attachmentId,
            confirmToken: result.confirmToken,
            effect: result.reason,
          });
        } else setConfirmation(null);
      },
    });
  };
  const cancel = () => {
    setConfirmation(null);
    detach.reset();
  };
  return (
    <section data-slot="transaction-files" className="space-y-3 border-t border-border pt-4">
      <h3 className="font-medium">{t("title")}</h3>
      <div
        className="rounded-md border border-dashed border-input p-4 text-center"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void upload(event.dataTransfer.files[0]);
        }}
      >
        <Input
          ref={input}
          type="file"
          hidden
          accept="application/pdf,image/jpeg,image/png,image/webp"
          aria-label={t("choose")}
          onChange={(event) => {
            void upload(event.currentTarget.files?.[0]);
            event.currentTarget.value = "";
          }}
        />
        <Button
          type="button"
          variant="link"
          className="h-auto max-w-full whitespace-normal"
          disabled={!profile || uploading}
          onClick={() => input.current?.click()}
        >
          {uploading ? t("busy") : t("drop")}
        </Button>
        <p className="text-xs text-muted-foreground">{t("help")}</p>
      </div>
      {failed ? (
        <p role="alert" className="text-danger-ink">
          {t("failed")}
        </p>
      ) : null}
      {transaction.attachments.map((file, index) => (
        <div key={file.id} className="flex items-center justify-between gap-2">
          {file.inboxItemId ? (
            <Button
              variant="link"
              render={<Link href={`/inbox?sheet=${INBOX_PREVIEW}&id=${file.inboxItemId}`} />}
            >
              {inbox("inbox.openOriginal")}
            </Button>
          ) : (
            <>
              <AttachmentLink
                file={file}
                index={index + 1}
                removing={detach.isPending && confirmation?.attachmentId === file.id}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={detach.isPending}
                onClick={() => remove(file.id)}
              >
                {t("remove")}
              </Button>
            </>
          )}
        </div>
      ))}
      {detach.isError && !confirmation ? (
        <p role="alert" className="text-danger-ink">
          {t("removeError")}
        </p>
      ) : null}
      <Dialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("confirm")}</DialogTitle>
            <DialogDescription>{confirmation?.effect}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={cancel}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={detach.isPending}
              onClick={() => {
                if (confirmation) remove(confirmation.attachmentId, confirmation.confirmToken);
              }}
            >
              {t("remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
