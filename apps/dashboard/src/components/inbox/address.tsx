"use client";

import { Button } from "@sumdoor/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sumdoor/ui/components/dialog";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useTRPC, useTRPCClient } from "../../trpc/client";
import { RealtimeBridge } from "../realtime-bridge";
import { readDoorErrorData } from "../transactions/bulk-bar";

export function CopyAddress({ address }: { readonly address: string }) {
  const t = useTranslations("inbox");
  const [state, set] = useState<"idle" | "copied" | "error">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      set("copied");
    } catch {
      set("error");
    }
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={copy}>
        {state === "copied" ? t("copied") : t("copy")}
      </Button>
      {state === "error" && (
        <p role="alert" className="text-danger-ink">
          {t("copyFailed")}
        </p>
      )}
    </>
  );
}

export function Address({ address }: { readonly address: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted p-3">
      <code className="select-all font-mono text-xs wrap-anywhere">{address}</code>
      <CopyAddress key={address} address={address} />
    </div>
  );
}

export function OnboardingAddress() {
  const trpc = useTRPC();
  const t = useTranslations("inbox");
  const profile = useQuery(trpc.profile.get.queryOptions());
  const address = useQuery(trpc.inbox.address.queryOptions());
  if (address.isError || profile.isError) return <p role="alert">{t("loadError")}</p>;
  if (!address.data || !profile.data) return <Skeleton className="h-16" />;
  return (
    <>
      <RealtimeBridge spaceId={profile.data.space.id} />
      <Address address={address.data.address} />
    </>
  );
}

export function RotateAddress() {
  const t = useTranslations("inbox");
  const trpc = useTRPC();
  const client = useTRPCClient();
  const rotate = useMutation({
    mutationKey: trpc.inbox.rotateAddress.mutationKey(),
    mutationFn: (context: { confirmToken?: string }) =>
      client.inbox.rotateAddress.mutate({}, { context }),
  });
  const challenge = readDoorErrorData(rotate.error);
  const token = challenge?.code === "CONFIRM_REQUIRED" ? challenge.confirmToken : undefined;
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={rotate.isPending}
        onClick={() => rotate.mutate({})}
      >
        {t("rotate")}
      </Button>
      {rotate.isError && !token && (
        <p role="alert" className="text-xs text-danger-ink">
          {challenge?.code === "CAPABILITY_REQUIRED" ? t("aal") : t("failed")}
        </p>
      )}
      <Dialog
        open={!!token}
        onOpenChange={(open) => {
          if (!open) rotate.reset();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("rotate")}</DialogTitle>
            <DialogDescription>{challenge?.reason}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => rotate.reset()}>
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={!token || rotate.isPending}
              onClick={() => {
                if (token) rotate.mutate({ confirmToken: token });
              }}
            >
              {t("rotate")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
