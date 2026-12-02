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
import { Label } from "@sumdoor/ui/components/label";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

type MfaStepState =
  | { readonly kind: "loading" }
  | { readonly kind: "enroll"; readonly factorId: string; readonly secret: string }
  | { readonly kind: "verify"; readonly factorId: string }
  | { readonly kind: "error"; readonly message: string };

function Aal2VerifyDialogOpen({
  onOpenChange,
  onVerified,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly onVerified: () => void;
}) {
  const t = useTranslations("settings.developer.mfa");
  const [step, setStep] = useState<MfaStepState>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const prepare = async () => {
      try {
        const supabase = createBrowserSupabase();
        const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
        if (cancelled) return;
        if (listError !== null) {
          setStep({ kind: "error", message: t("enrollFailed") });
          return;
        }
        const verified = factors.totp.find((factor) => factor.status === "verified");
        if (verified !== undefined) {
          setStep({ kind: "verify", factorId: verified.id });
          return;
        }
        const unverified = factors.all.filter(
          (factor) => factor.factor_type === "totp" && factor.status === "unverified",
        );
        for (const stale of unverified) {
          await supabase.auth.mfa.unenroll({ factorId: stale.id });
        }
        if (cancelled) return;
        const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({
          factorType: "totp",
          friendlyName: "Sumdoor authenticator",
        });
        if (cancelled) return;
        if (enrollError !== null || enrolled.type !== "totp") {
          setStep({ kind: "error", message: t("enrollFailed") });
          return;
        }
        setStep({ kind: "enroll", factorId: enrolled.id, secret: enrolled.totp.secret });
      } catch {
        if (!cancelled) {
          setStep({ kind: "error", message: t("enrollFailed") });
        }
      }
    };

    void prepare();
    return () => {
      cancelled = true;
    };
  }, [t]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step.kind !== "enroll" && step.kind !== "verify") return;
    const trimmed = code.trim();
    if (trimmed === "") return;
    setSubmitting(true);
    setVerifyError(null);
    try {
      const supabase = createBrowserSupabase();
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: step.factorId,
        code: trimmed,
      });
      if (error !== null) {
        setVerifyError(t("verifyFailed"));
        return;
      }
      onOpenChange(false);
      onVerified();
    } catch {
      setVerifyError(t("verifyFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={true}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && submitting) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{step.kind === "verify" ? t("verifyTitle") : t("enrollTitle")}</DialogTitle>
          <DialogDescription>
            {step.kind === "verify" ? t("verifyDescription") : t("enrollDescription")}
          </DialogDescription>
        </DialogHeader>

        {step.kind === "loading" ? (
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        ) : step.kind === "error" ? (
          <p role="alert" className="text-sm text-destructive">
            {step.message}
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4" data-slot="mfa-verify-form">
            {step.kind === "enroll" ? (
              <div className="space-y-1.5">
                <Label htmlFor="mfa-totp-secret">{t("secretLabel")}</Label>
                <Input
                  id="mfa-totp-secret"
                  data-testid="mfa-totp-secret"
                  readOnly
                  value={step.secret}
                  className="font-mono text-xs"
                />
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="developer-mfa-code">{t("codeLabel")}</Label>
              <Input
                id="developer-mfa-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder={t("codePlaceholder")}
                required
              />
            </div>

            {verifyError !== null ? (
              <p role="alert" className="text-sm text-destructive">
                {verifyError}
              </p>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={() => onOpenChange(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={submitting || code.trim() === ""}
                data-testid="mfa-verify-submit"
              >
                {submitting ? t("verifyVerifying") : t("verifyConfirm")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Aal2VerifyDialog({
  open,
  onOpenChange,
  onVerified,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onVerified: () => void;
}) {
  if (!open) {
    return <Dialog open={false} onOpenChange={onOpenChange} />;
  }
  return <Aal2VerifyDialogOpen onOpenChange={onOpenChange} onVerified={onVerified} />;
}
