"use client";

import { createBrowserSupabase } from "@sumdoor/supabase/clients/browser";
import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@sumdoor/ui/components/dialog";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { LogoImg } from "@sumdoor/ui/components/logo-img";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useTRPC } from "../../trpc/client";
import { readDoorErrorData } from "../transactions/bulk-bar";
import type { Transaction, TransactionDetail } from "../transactions/door-types";

export function MerchantLogo({ transaction }: { transaction: Transaction }) {
  const { logo, displayName } = transaction;
  return logo ? <LogoImg {...logo} name={displayName ?? logo.name} size={24} /> : null;
}

type Details = { transaction: TransactionDetail };
type Editor = Details & { close: () => void };

function PrivateDetails({ merchantId, close }: { merchantId: string; close: () => void }) {
  const t = useTranslations("ui.merchants");
  const trpc = useTRPC();
  const { data: profile } = useQuery(trpc.profile.get.queryOptions());
  const current = useQuery(trpc.merchants.get.queryOptions({ id: merchantId }));
  const override = useMutation(trpc.merchants.override.mutationOptions());
  const [name, setName] = useState<string>();
  const [file, setFile] = useState<File>();
  const [upload, setUpload] = useState<"idle" | "busy" | "failed">("idle");
  const nameId = useId();
  const logoId = useId();
  const busy = upload === "busy" || override.isPending;
  async function save() {
    if (!profile || busy) return;
    setUpload("busy");
    try {
      let uploadPath: string | undefined;
      if (file) {
        const vault = createBrowserSupabase().storage.from("vault");
        uploadPath = `${profile.space.id}/uploads/${crypto.randomUUID()}`;
        const signed = await vault.createSignedUploadUrl(uploadPath);
        if (signed.error) throw signed.error;
        const written = await vault.uploadToSignedUrl(uploadPath, signed.data.token, file);
        if (written.error) throw written.error;
      }
      await override.mutateAsync({
        merchantId,
        displayName: name?.trim() || undefined,
        uploadPath,
      });
      close();
    } catch {
      setUpload("failed");
    }
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("privateTitle")}</DialogTitle>
        <DialogDescription>{t("privateInfo")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor={nameId}>{t("niceName")}</Label>
        <Input
          id={nameId}
          maxLength={80}
          value={name ?? current.data?.privateName ?? ""}
          placeholder={current.data?.canonicalName}
          onChange={(e) => setName(e.currentTarget.value)}
        />
      </div>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={logoId}>{t("upload")}</Label>
        <Input
          id={logoId}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => setFile(e.currentTarget.files?.[0])}
        />
        <p className="text-xs text-muted-foreground">{t("formats")}</p>
      </div>
      {upload === "failed" ? (
        <p role="alert" className="text-danger-ink">
          {t("failed")}
        </p>
      ) : null}
      <Button
        type="button"
        disabled={busy || !profile || (!name?.trim() && !file)}
        onClick={() => void save()}
      >
        {t("save")}
      </Button>
    </>
  );
}

function Proposal({
  transaction,
  back,
  submitted,
}: {
  transaction: TransactionDetail;
  back: () => void;
  submitted: (matches: string[]) => void;
}) {
  const t = useTranslations("ui.merchants");
  const trpc = useTRPC();
  const submit = useMutation(trpc.merchants.submit.mutationOptions());
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [consent, setConsent] = useState(false);
  const nameId = useId(),
    siteId = useId(),
    consentId = useId();
  const error = readDoorErrorData(submit.error);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("propose")}</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {transaction.rawDescription ?? t("missing")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor={nameId}>{t("proposed")}</Label>
        <Input
          id={nameId}
          maxLength={80}
          value={name}
          onChange={(e) => {
            setName(e.currentTarget.value);
            setConsent(false);
          }}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={siteId}>{t("website")}</Label>
        <Input
          id={siteId}
          value={domain}
          maxLength={253}
          onChange={(e) => {
            setDomain(e.currentTarget.value);
            setConsent(false);
          }}
        />
      </div>
      <div className="space-y-2 rounded-md bg-muted p-3 text-sm">
        <p>{t("disclosure")}</p>
        <p>{t("retention")}</p>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={consentId}
          checked={consent}
          onCheckedChange={(value) => setConsent(value === true)}
        />
        <Label htmlFor={consentId}>{t("consent")}</Label>
      </div>
      {submit.error ? (
        <p role="alert" className="text-danger-ink">
          {error?.code === "RATE_LIMITED"
            ? submit.error.message
            : error?.code === "BAD_REQUEST"
              ? t("invalid")
              : t("failed")}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-between gap-2">
        <Button type="button" variant="ghost" disabled={submit.isPending} onClick={back}>
          {t("back")}
        </Button>
        <Button
          type="button"
          disabled={!consent || !name.trim() || submit.isPending}
          onClick={() =>
            submit.mutate(
              {
                transactionId: transaction.id,
                proposedName: name.trim().normalize("NFC"),
                domain: domain.trim() || undefined,
                consent: true,
              },
              { onSuccess: (data) => submitted(data.dedupHits.map((hit) => hit.canonicalName)) },
            )
          }
        >
          {t("submit")}
        </Button>
      </div>
    </>
  );
}

function Picker({
  transaction,
  close,
  submitted,
}: Editor & { submitted: (matches: string[]) => void }) {
  const t = useTranslations("ui.merchants");
  const trpc = useTRPC();
  const [query, setQuery] = useState("");
  const [similar, setSimilar] = useState(false);
  const [propose, setPropose] = useState(false);
  const search = useQuery({ ...trpc.merchants.search.queryOptions({ query }), enabled: !propose });
  const assign = useMutation(trpc.merchants.assign.mutationOptions());
  const queryId = useId(),
    similarId = useId();
  if (propose)
    return (
      <Proposal transaction={transaction} back={() => setPropose(false)} submitted={submitted} />
    );
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("choose")}</DialogTitle>
        <DialogDescription>{t("pickerInfo")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor={queryId}>{t("search")}</Label>
        <Input
          id={queryId}
          maxLength={128}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id={similarId}
          checked={similar}
          onCheckedChange={(value) => setSimilar(value === true)}
        />
        <Label htmlFor={similarId}>{t("similar")}</Label>
      </div>
      <div className="grid max-h-56 gap-1 overflow-y-auto py-1">
        {search.isError ? (
          <p role="alert">{t("loadError")}</p>
        ) : search.isPending ? (
          <p role="status">{t("loading")}</p>
        ) : !search.data.length ? (
          <p role="status" className="text-muted-foreground">
            {t("empty")}
          </p>
        ) : (
          search.data.map((match) => (
            <Button
              key={match.id}
              type="button"
              variant="ghost"
              className="h-auto min-w-0 justify-start gap-3 px-2 py-2 text-left"
              disabled={assign.isPending}
              onClick={() =>
                assign.mutate(
                  { merchantId: match.id, transactionId: transaction.id, applyToSimilar: similar },
                  { onSuccess: close },
                )
              }
            >
              <LogoImg {...match.logo} size={32} />
              <span className="min-w-0">
                <span className="block truncate">{match.displayName}</span>
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  {match.domain ?? (match.privateName ? match.canonicalName : null)}
                </span>
              </span>
            </Button>
          ))
        )}
      </div>
      {assign.isError ? (
        <p role="alert" className="text-danger-ink">
          {t("failed")}
        </p>
      ) : null}
      <div className="border-t border-border pt-3">
        <Button
          type="button"
          className="w-full"
          variant="outline"
          disabled={assign.isPending || !transaction.rawDescription}
          onClick={() => setPropose(true)}
        >
          {t("propose")}
        </Button>
      </div>
    </>
  );
}

export function MerchantSection({ transaction }: Details) {
  const t = useTranslations("ui.merchants");
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState(false);
  const [matches, setMatches] = useState<string[]>();
  return (
    <section className="grid gap-2">
      <h3 className="font-medium">{t("title")}</h3>
      <div className="flex flex-wrap gap-2">
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger className={buttonVariants({ variant: "outline" })}>
            {transaction.merchantId ? t("change") : t("choose")}
          </DialogTrigger>
          <DialogContent>
            {open ? (
              <Picker
                transaction={transaction}
                close={() => {
                  setOpen(false);
                  setMatches(undefined);
                }}
                submitted={(names) => {
                  setMatches(names);
                  setOpen(false);
                }}
              />
            ) : null}
          </DialogContent>
        </Dialog>
        {transaction.merchantId ? (
          <Dialog open={edit} onOpenChange={setEdit}>
            <DialogTrigger className={buttonVariants({ variant: "ghost" })}>
              {t("edit")}
            </DialogTrigger>
            <DialogContent>
              {edit ? (
                <PrivateDetails merchantId={transaction.merchantId} close={() => setEdit(false)} />
              ) : null}
            </DialogContent>
          </Dialog>
        ) : null}
      </div>
      {matches ? (
        <div role="status">
          <p>{t("submitted")}</p>
          {matches.length ? (
            <>
              <p>{t("matches")}</p>
              <ul>
                {matches.map((name, i) => (
                  <li key={`${name}-${i}`}>{name}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
