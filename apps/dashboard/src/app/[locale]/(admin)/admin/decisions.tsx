"use client";

import type { AppRouter } from "@sumdoor/api/trpc";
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
import { useMutation } from "@tanstack/react-query";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";

import { Field, SelectField } from "../../../../components/accounts/field";
import { encodeFile } from "../../../../components/import/contract";
import { readDoorErrorData } from "../../../../components/transactions/bulk-bar";
import { useTRPC } from "../../../../trpc/client";

export type Queue = inferRouterOutputs<AppRouter>["merchants"]["reviewQueue"];
type Proposal = Queue["groups"][number]["proposals"][number];
type Merchant = Queue["directory"][number];
type InputOf = inferRouterInputs<AppRouter>["merchants"];
type Confirmable = (token?: string) => Promise<unknown>;
type Pending = { effect: string; send: Confirmable; token: string };

function useDecision() {
  const t = useTranslations("ui.governance");
  const [pending, setPending] = useState<Pending | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "failed" | "done">("idle");
  const busyRef = useRef(false);
  function clearStatus() {
    if (!busyRef.current) setState("idle");
  }
  async function run(send: Confirmable, token?: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setState("busy");
    try {
      await send(token);
      setPending(null);
      setState("done");
    } catch (error) {
      const failure = readDoorErrorData(error);
      if (
        !token &&
        failure?.code === "CONFIRM_REQUIRED" &&
        failure.reason &&
        failure.confirmToken
      ) {
        setPending({ effect: failure.reason, token: failure.confirmToken, send });
        setState("idle");
      } else {
        setPending(null);
        setState("failed");
      }
    } finally {
      busyRef.current = false;
    }
  }
  const busy = state === "busy";
  function cancel() {
    if (!busyRef.current) setPending(null);
  }
  const dialog = (
    <>
      {state === "failed" ? (
        <p role="alert" className="text-danger-ink">
          {t("failed")}
        </p>
      ) : null}
      {state === "done" ? (
        <p role="status" className="text-positive-ink">
          {t("done")}
        </p>
      ) : null}
      <Dialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">{t("confirm")}</DialogTitle>
            <DialogDescription className="wrap-anywhere">{pending?.effect}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={cancel}>
              {t("cancel")}
            </Button>
            <Button disabled={busy} onClick={() => pending && run(pending.send, pending.token)}>
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
  return { run, busy, dialog, clearStatus };
}

export function ProposalForm({ proposal }: { proposal: Proposal }) {
  const t = useTranslations("ui.governance");
  const id = useId();
  const { submissionId } = proposal;
  const [canonicalName, setName] = useState("");
  const existingDomain =
    proposal.dedupHits.find((hit) => hit.id === proposal.merchantId && hit.status === "approved")
      ?.domain ?? "";
  const [domain, setDomain] = useState(existingDomain);
  const [pattern, setPattern] = useState(proposal.submitted.descriptor);
  const [aliasKind, setKind] = useState<InputOf["approve"]["aliasKind"]>("normalized");
  const { run, busy, dialog, clearStatus } = useDecision();
  const trpc = useTRPC();
  const approve = useMutation(trpc.merchants.approve.mutationOptions());
  const reject = useMutation(trpc.merchants.reject.mutationOptions());
  return (
    <form
      className="grid min-w-0 gap-4"
      onChange={clearStatus}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !canonicalName.trim() || !pattern.trim()) return;
        void run((confirmToken) => {
          const input = {
            submissionId,
            canonicalName,
            aliasKind,
            pattern,
            ...(domain.trim() !== existingDomain ? { domain: domain.trim() || null } : {}),
            confirmToken,
          };
          return approve.mutateAsync(input);
        });
      }}
    >
      <Field id={id} label={t("canonical")}>
        <Input
          id={id}
          value={canonicalName}
          onChange={(e) => setName(e.currentTarget.value)}
          required
          maxLength={80}
        />
      </Field>
      <Field
        id={id + "-domain"}
        label={t("domain")}
        hint={existingDomain ? t("domainHint") : undefined}
      >
        <Input
          id={id + "-domain"}
          value={domain}
          onChange={(e) => setDomain(e.currentTarget.value)}
        />
      </Field>
      <SelectField
        id={id + "-kind"}
        label={t("kind")}
        value={aliasKind}
        onChange={(value) => {
          clearStatus();
          setKind(value);
        }}
        items={[
          { value: "normalized", label: t("kinds.normalized") },
          { value: "exact", label: t("kinds.exact") },
          { value: "prefix", label: t("kinds.prefix") },
          { value: "regex", label: t("kinds.regex") },
          { value: "provider_entity", label: t("kinds.providerEntity") },
        ]}
      />
      <Field id={id + "-pattern"} label={t("alias")}>
        <Input
          id={id + "-pattern"}
          value={pattern}
          onChange={(e) => setPattern(e.currentTarget.value)}
          required
          maxLength={256}
        />
      </Field>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() =>
            run((confirmToken) => {
              const input = { submissionId, confirmToken };
              return reject.mutateAsync(input);
            })
          }
        >
          {t("actions.reject")}
        </Button>
        <Button type="submit" disabled={busy || !canonicalName.trim() || !pattern.trim()}>
          {t("actions.approve")}
        </Button>
      </div>
      {dialog}
    </form>
  );
}

export function MerchantForm({ merchant }: { merchant: Merchant }) {
  const t = useTranslations("ui.governance");
  const formats = useTranslations("ui.merchants");
  const id = useId();
  const { id: merchantId, takedown: lifted } = merchant;
  const [nameDraft, setName] = useState<string>();
  const [domainDraft, setDomain] = useState<string>();
  const canonicalName = nameDraft ?? merchant.canonicalName;
  const domain = domainDraft ?? merchant.domain ?? "";
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [permission, setPermission] = useState<NonNullable<InputOf["update"]["permission"]> | null>(
    null,
  );
  const [sourceUrl, setSource] = useState("");
  const [termsUrl, setTerms] = useState("");
  const [reason, setReason] = useState<InputOf["retire"]["reason"] | null>(null);
  const { run, busy, dialog, clearStatus } = useDecision();
  const trpc = useTRPC();
  const update = useMutation(trpc.merchants.update.mutationOptions());
  const retire = useMutation(trpc.merchants.retire.mutationOptions());
  const remove = useMutation(trpc.merchants.takedown.mutationOptions());
  const renamed = canonicalName.trim() !== merchant.canonicalName;
  const domainChanged = domain.trim() !== (merchant.domain ?? "");
  const changed =
    canonicalName.trim().length > 0 && (renamed || domainChanged || (!!file && !lifted));
  const canUpdate = changed && (!file || (!!permission && !lifted)) && !busy;
  function resetLogo() {
    if (fileInput.current) fileInput.current.value = "";
    setFile(undefined);
    setPermission(null);
    setSource("");
    setTerms("");
  }
  return (
    <div className="grid gap-5 border-t border-border bg-background p-4 md:grid-cols-2 md:gap-10 md:p-6">
      <form
        className="grid min-w-0 gap-4"
        onChange={clearStatus}
        onSubmit={(e) => {
          e.preventDefault();
          if (!canUpdate) return;
          let bytes: Promise<string> | undefined;
          void run(async (confirmToken) => {
            if (file) bytes ??= encodeFile(file);
            const input = {
              merchantId,
              ...(renamed ? { canonicalName } : {}),
              ...(domainChanged ? { domain: domain.trim() || null } : {}),
              ...(bytes && permission
                ? { file: await bytes, permission, sourceUrl, termsUrl }
                : {}),
              confirmToken,
            };
            await update.mutateAsync(input);
            setName(undefined);
            setDomain(undefined);
            resetLogo();
          });
        }}
      >
        <Field id={id} label={t("canonical")}>
          <Input
            id={id}
            value={canonicalName}
            onChange={(e) => setName(e.currentTarget.value)}
            required
            maxLength={80}
          />
        </Field>
        <Field id={id + "-domain"} label={t("domain")}>
          <Input
            id={id + "-domain"}
            value={domain}
            onChange={(e) => setDomain(e.currentTarget.value)}
          />
        </Field>
        {!lifted ? (
          <Field id={id + "-logo"} label={t("logo")} hint={formats("formats")}>
            <Input
              ref={fileInput}
              type="file"
              id={id + "-logo"}
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => setFile(e.currentTarget.files?.[0])}
            />
          </Field>
        ) : null}
        {file && !lifted ? (
          <>
            <SelectField
              id={id + "-rights"}
              label={t("rights")}
              value={permission}
              onChange={(value) => {
                clearStatus();
                setPermission(value);
              }}
              items={[
                { value: "brand_kit", label: t("brandKit") },
                { value: "written_permission", label: t("written") },
              ]}
            />
            <Field id={id + "-source"} label={t("source")}>
              <Input
                id={id + "-source"}
                type="url"
                required
                value={sourceUrl}
                onChange={(e) => setSource(e.currentTarget.value)}
              />
            </Field>
            <Field id={id + "-terms"} label={t("terms")}>
              <Input
                id={id + "-terms"}
                type="url"
                required
                value={termsUrl}
                onChange={(e) => setTerms(e.currentTarget.value)}
              />
            </Field>
          </>
        ) : null}
        <Button type="submit" className="justify-self-start" disabled={!canUpdate}>
          {t("actions.update")}
        </Button>
      </form>
      <div className="space-y-4">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            run(async (confirmToken) => {
              const input = { merchantId, lifted, confirmToken };
              await remove.mutateAsync(input);
              resetLogo();
            })
          }
        >
          {lifted ? t("actions.lift") : t("actions.takedown")}
        </Button>
        <SelectField
          id={id + "-reason"}
          label={t("reason")}
          value={reason}
          onChange={(value) => {
            clearStatus();
            setReason(value);
          }}
          items={[
            { value: "invalid", label: t("invalid") },
            { value: "erasure", label: t("erasure") },
          ]}
        />
        <Button
          variant="destructive"
          disabled={busy || !reason}
          onClick={() =>
            reason &&
            run((confirmToken) => {
              const input = { merchantId, reason, confirmToken };
              return retire.mutateAsync(input);
            })
          }
        >
          {t("actions.retire")}
        </Button>
      </div>
      {dialog}
    </div>
  );
}
