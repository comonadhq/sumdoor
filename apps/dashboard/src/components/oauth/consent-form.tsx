"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
import { Label } from "@sumdoor/ui/components/label";
import { Separator } from "@sumdoor/ui/components/separator";
import { useTranslations } from "next-intl";
import { useActionState, useEffect, useState } from "react";

import {
  type ConsentActionState,
  submitConsentDecision,
} from "../../app/[locale]/(app)/oauth/authorize/actions";
import {
  type AuthorizationPreview,
  buildScopeOptions,
  hostOf,
  initialSelectedScopes,
} from "./consent-model";

const INITIAL_STATE: ConsentActionState = { kind: "idle" };

export function ConsentForm({
  preview,
  scopeQuery,
}: {
  readonly preview: AuthorizationPreview;
  readonly scopeQuery: string;
}) {
  const t = useTranslations("auth");
  const options = buildScopeOptions(preview.requestedScopes);
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(initialSelectedScopes(options)),
  );
  const [state, formAction, isPending] = useActionState(submitConsentDecision, INITIAL_STATE);

  useEffect(() => {
    if (state.kind === "redirect") {
      window.location.assign(state.redirectUrl);
    }
  }, [state]);

  const isLocked = isPending || state.kind === "redirect";
  const redirectHost = hostOf(preview.client.redirectUri) ?? preview.client.redirectUri;

  function toggleScope(scopeId: string, checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(scopeId);
        if (scopeId === "all") next.add("read");
      } else {
        next.delete(scopeId);
        if (scopeId === "read") next.delete("all");
      }
      return next;
    });
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sheet items-center p-4 md:p-6">
      <section className="grid w-full gap-4 rounded-md border border-border bg-card p-6 text-card-foreground">
        <header className="grid gap-1">
          <p className="text-xs font-medium text-muted-foreground">{t("oauth.connectEyebrow")}</p>
          <h1 className="break-words text-lg font-semibold tracking-tight">
            {t("oauth.authorizeHeading", { clientName: preview.client.name })}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t.rich("oauth.redirectNotice", {
              host: redirectHost,
              hostTag: (chunks) => (
                <span className="break-all font-mono text-foreground">{chunks}</span>
              ),
            })}
          </p>
        </header>

        <Separator />

        <fieldset className="grid gap-3">
          <legend className="mb-1 text-sm font-medium text-foreground">
            {t("oauth.choosePermissions")}
          </legend>
          {options.map((option) => {
            const inputId = `oauth-scope-${option.id}`;
            const descId = `${inputId}-desc`;
            const isChecked = selected.has(option.id);
            let label: string;
            let description: string;
            switch (option.kind) {
              case "read":
                label = t("oauth.scopes.readLabel");
                description = t("oauth.scopes.readDescription");
                break;
              case "all":
                label = t("oauth.scopes.allLabel");
                description = t("oauth.scopes.allDescription");
                break;
              case "granular_read":
                label = t("oauth.scopes.granularReadLabel", {
                  resourceTitle: option.resourceTitle,
                });
                description = t("oauth.scopes.granularReadDescription", {
                  resource: option.resource,
                });
                break;
              case "granular_write":
                label = t("oauth.scopes.granularWriteLabel", {
                  resourceTitle: option.resourceTitle,
                });
                description = t("oauth.scopes.granularWriteDescription", {
                  resource: option.resource,
                });
                break;
              default: {
                const exhaustive: never = option;
                throw new Error(`Unhandled scope option: ${String(exhaustive)}`);
              }
            }
            return (
              <div
                key={option.id}
                className="flex items-start gap-3 rounded-md border border-border bg-background p-3"
              >
                <Checkbox
                  id={inputId}
                  checked={isChecked}
                  aria-describedby={descId}
                  onCheckedChange={(value) => toggleScope(option.id, value === true)}
                  disabled={isLocked}
                />
                <div className="grid gap-0.5">
                  <Label htmlFor={inputId} className="cursor-pointer font-medium">
                    {label}
                  </Label>
                  <p id={descId} className="text-xs text-muted-foreground">
                    {description}
                  </p>
                </div>
              </div>
            );
          })}
        </fieldset>

        <form
          action={formAction}
          className="grid gap-4"
          onSubmit={(event) => {
            if (isLocked) event.preventDefault();
          }}
        >
          <input type="hidden" name="client_id" value={preview.client.clientId} />
          <input type="hidden" name="redirect_uri" value={preview.client.redirectUri} />
          <input type="hidden" name="scope" value={scopeQuery} />
          <input type="hidden" name="state" value={preview.state} />
          <input type="hidden" name="code_challenge" value={preview.codeChallenge} />
          <input type="hidden" name="code_challenge_method" value={preview.codeChallengeMethod} />
          {preview.resource !== null ? (
            <input type="hidden" name="resource" value={preview.resource} />
          ) : null}
          {[...selected].map((scopeId) => (
            <input key={scopeId} type="hidden" name="granted_scope" value={scopeId} />
          ))}

          {state.kind === "error" ? (
            <p
              role="alert"
              className="rounded-md border border-border bg-danger-soft p-3 text-sm text-danger-ink"
            >
              {state.message}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="submit"
              name="decision"
              value="deny"
              variant="outline"
              aria-disabled={isLocked}
              className="aria-disabled:opacity-50"
            >
              {t("oauth.deny")}
            </Button>
            <Button
              type="submit"
              name="decision"
              value="allow"
              variant="default"
              aria-disabled={isLocked}
              className="aria-disabled:opacity-50"
            >
              {t("oauth.allow")}
            </Button>
          </div>
        </form>
      </section>
    </main>
  );
}
