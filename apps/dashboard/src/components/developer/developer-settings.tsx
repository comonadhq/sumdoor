"use client";

import type { Scope } from "@sumdoor/permissions/scopes";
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
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@sumdoor/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@sumdoor/ui/components/select";
import { Separator } from "@sumdoor/ui/components/separator";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";

import { useTRPC } from "../../trpc/client";
import { Aal2VerifyDialog } from "./aal2-verify-dialog";
import {
  classifyApiKey,
  expiryIsoFromPreset,
  type ExpiryPreset,
  GRANTABLE_GRANULAR_SCOPES,
  type ScopePreset,
  scopesForSelection,
} from "./scope-presets";

const MAX_KEY_NAME_LENGTH = 100;

function formatShortDate(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

function isCapabilityRequiredError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("data" in error && typeof error.data === "object" && error.data !== null) {
    if ("code" in error.data && error.data.code === "CAPABILITY_REQUIRED") return true;
  }
  return false;
}

export function DeveloperSettings({ sessionAal }: { readonly sessionAal: "aal1" | "aal2" }) {
  const t = useTranslations("settings.developer");
  const locale = useLocale();
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [upgradedFromAal, setUpgradedFromAal] = useState<"aal1" | "aal2" | null>(null);
  const currentAal = upgradedFromAal === sessionAal ? "aal2" : sessionAal;
  const [mfaOpen, setMfaOpen] = useState(false);

  const keysQuery = useQuery(trpc.developer.apiKeys.list.queryOptions());
  const clientsQuery = useQuery(trpc.developer.oauthClients.list.queryOptions());
  const toolsQuery = useQuery(trpc.developer.tools.list.queryOptions());

  const createKeyMutation = useMutation(trpc.developer.apiKeys.create.mutationOptions());
  const revokeKeyMutation = useMutation(trpc.developer.apiKeys.revoke.mutationOptions());
  const revokeClientMutation = useMutation(trpc.developer.oauthClients.revoke.mutationOptions());

  const [createOpen, setCreateOpen] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [scopePreset, setScopePreset] = useState<ScopePreset>("read");
  const [customScopes, setCustomScopes] = useState<ReadonlySet<Scope>>(
    () => new Set<Scope>(["profile.read"]),
  );
  const [disabledTools, setDisabledTools] = useState<ReadonlySet<string>>(() => new Set());
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>("never");
  const [createError, setCreateError] = useState<string | null>(null);

  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const secretInputRef = useRef<HTMLInputElement>(null);

  const [pendingKeyRevoke, setPendingKeyRevoke] = useState<{
    readonly id: string;
    readonly name: string;
  } | null>(null);
  const [pendingClientRevoke, setPendingClientRevoke] = useState<{
    readonly clientId: string;
    readonly name: string;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const apiKeys = keysQuery.data ?? [];
  const oauthClients = clientsQuery.data ?? [];
  const availableTools = toolsQuery.data ?? [];
  const isAal2 = currentAal === "aal2";

  const selectedScopes = useMemo(
    () => scopesForSelection(scopePreset, customScopes),
    [customScopes, scopePreset],
  );
  const expiryItems = useMemo(
    () => [
      { value: "never", label: t("apiKeys.expiryNever") },
      { value: "30d", label: t("apiKeys.expiry30d") },
      { value: "90d", label: t("apiKeys.expiry90d") },
      { value: "365d", label: t("apiKeys.expiry365d") },
    ],
    [t],
  );

  function resetCreateForm() {
    setKeyName("");
    setScopePreset("read");
    setCustomScopes(new Set<Scope>(["profile.read"]));
    setDisabledTools(new Set());
    setExpiryPreset("never");
    setCreateError(null);
  }

  function toggleCustomScope(scope: Scope, checked: boolean) {
    setCustomScopes((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(scope);
      } else {
        next.delete(scope);
      }
      return next;
    });
  }

  function toggleDisabledTool(toolName: string, checked: boolean) {
    setDisabledTools((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(toolName);
      } else {
        next.delete(toolName);
      }
      return next;
    });
  }

  async function handleCreateKey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = keyName.trim();
    if (trimmedName === "" || selectedScopes.length === 0) return;
    setCreateError(null);
    try {
      const result = await createKeyMutation.mutateAsync({
        name: trimmedName,
        scopes: selectedScopes,
        disabledTools: [...disabledTools],
        expiresAt: expiryIsoFromPreset(expiryPreset),
      });
      await queryClient.invalidateQueries({ queryKey: trpc.developer.apiKeys.list.queryKey() });
      setCreateOpen(false);
      resetCreateForm();
      setCopyState("idle");
      setCreatedSecret(result.secret);
    } catch (error) {
      setCreateError(
        isCapabilityRequiredError(error) ? t("errors.aal2Required") : t("errors.createFailed"),
      );
    }
  }

  async function handleCopySecret() {
    if (createdSecret === null) return;
    try {
      if (typeof navigator === "undefined" || navigator.clipboard === undefined) {
        throw new Error("clipboard_unavailable");
      }
      await navigator.clipboard.writeText(createdSecret);
      setCopyState("copied");
    } catch {
      secretInputRef.current?.focus();
      secretInputRef.current?.select();
      setCopyState("failed");
    }
  }

  async function handleConfirmRevokeKey() {
    if (pendingKeyRevoke === null) return;
    setActionError(null);
    try {
      await revokeKeyMutation.mutateAsync({ id: pendingKeyRevoke.id });
      await queryClient.invalidateQueries({ queryKey: trpc.developer.apiKeys.list.queryKey() });
      setPendingKeyRevoke(null);
    } catch (error) {
      setActionError(
        isCapabilityRequiredError(error) ? t("errors.aal2Required") : t("errors.revokeFailed"),
      );
      setPendingKeyRevoke(null);
    }
  }

  async function handleConfirmRevokeClient() {
    if (pendingClientRevoke === null) return;
    setActionError(null);
    try {
      await revokeClientMutation.mutateAsync({ clientId: pendingClientRevoke.clientId });
      await queryClient.invalidateQueries({
        queryKey: trpc.developer.oauthClients.list.queryKey(),
      });
      setPendingClientRevoke(null);
    } catch (error) {
      setActionError(
        isCapabilityRequiredError(error) ? t("errors.aal2Required") : t("errors.revokeFailed"),
      );
      setPendingClientRevoke(null);
    }
  }

  return (
    <div className="space-y-8" data-slot="settings-developer">
      <div className="space-y-1">
        <h2 className="text-base font-semibold tracking-tight">{t("heading")}</h2>
        <p className="text-sm text-muted-foreground">{t("body")}</p>
      </div>

      {!isAal2 ? (
        <div
          role="status"
          data-slot="developer-aal2-notice"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-warning-soft p-4 text-sm text-warning-ink"
        >
          <div>
            <p className="font-medium">{t("aal2NoticeTitle")}</p>
            <p className="mt-1 text-xs">{t("aal2NoticeBody")}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="developer-aal2-setup-trigger"
            onClick={() => setMfaOpen(true)}
          >
            {t("mfa.setupAction")}
          </Button>
        </div>
      ) : null}

      <Aal2VerifyDialog
        open={mfaOpen}
        onOpenChange={setMfaOpen}
        onVerified={() => {
          setUpgradedFromAal(sessionAal);
          setActionError(null);
          router.refresh();
        }}
      />

      {actionError !== null ? (
        <p
          role="alert"
          className="rounded-md border border-border bg-danger-soft p-3 text-sm text-danger-ink"
        >
          {actionError}
        </p>
      ) : null}

      <section
        className="space-y-4 rounded-md border border-border bg-card p-6"
        data-slot="developer-api-keys-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold tracking-tight">{t("apiKeys.heading")}</h3>
          <Button
            type="button"
            size="sm"
            disabled={!isAal2}
            data-testid="create-api-key-trigger"
            onClick={() => {
              resetCreateForm();
              setCreateOpen(true);
            }}
          >
            {t("apiKeys.createAction")}
          </Button>
        </div>

        {keysQuery.isError ? (
          <p
            role="alert"
            className="rounded-md border border-border bg-danger-soft p-3 text-sm text-danger-ink"
          >
            {t("errors.loadFailed")}
          </p>
        ) : apiKeys.length === 0 ? (
          <EmptyState
            variant="none_yet"
            headingLevel="h3"
            title={t("apiKeys.emptyTitle")}
            body={t("apiKeys.emptyBody")}
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!isAal2}
                onClick={() => {
                  resetCreateForm();
                  setCreateOpen(true);
                }}
              >
                {t("apiKeys.createAction")}
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-slot="api-keys-table">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">{t("apiKeys.colName")}</th>
                  <th className="py-2 pr-4 font-medium">{t("apiKeys.colKey")}</th>
                  <th className="py-2 pr-4 font-medium">{t("apiKeys.colScopes")}</th>
                  <th className="py-2 pr-4 font-medium">{t("apiKeys.colLastUsed")}</th>
                  <th className="py-2 pr-4 font-medium">{t("apiKeys.colExpires")}</th>
                  <th className="py-2 pr-4 font-medium">{t("apiKeys.colStatus")}</th>
                  <th className="py-2 text-right font-medium">{t("apiKeys.colActions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {apiKeys.map((key) => {
                  const lifecycle = classifyApiKey(key);
                  const statusLabel =
                    lifecycle === "active"
                      ? t("apiKeys.statusActive")
                      : lifecycle === "revoked"
                        ? t("apiKeys.statusRevoked")
                        : t("apiKeys.statusExpired");
                  const statusVariant =
                    lifecycle === "active"
                      ? "positive"
                      : lifecycle === "revoked"
                        ? "neutral"
                        : "warning";

                  return (
                    <tr key={key.id} data-slot="api-key-row" data-key-id={key.id}>
                      <td className="py-3 pr-4 font-medium text-foreground">{key.name}</td>
                      <td className="py-3 pr-4 font-mono text-xs text-muted-foreground">
                        {`${key.prefix}…${key.hint}`}
                      </td>
                      <td className="py-3 pr-4 text-xs text-muted-foreground">
                        {t("apiKeys.scopeCount", { count: key.scopes.length })}
                      </td>
                      <td className="py-3 pr-4 text-xs text-muted-foreground">
                        {key.lastUsedAt === null
                          ? t("apiKeys.neverUsed")
                          : formatShortDate(key.lastUsedAt, locale)}
                      </td>
                      <td className="py-3 pr-4 text-xs text-muted-foreground">
                        {key.expiresAt === null
                          ? t("apiKeys.noExpiry")
                          : formatShortDate(key.expiresAt, locale)}
                      </td>
                      <td className="py-3 pr-4">
                        <StatusChip word={statusLabel} variant={statusVariant} />
                      </td>
                      <td className="py-3 text-right">
                        {lifecycle === "active" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={!isAal2}
                            data-testid="revoke-api-key-trigger"
                            onClick={() => setPendingKeyRevoke({ id: key.id, name: key.name })}
                          >
                            {t("apiKeys.revokeAction")}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        className="space-y-4 rounded-md border border-border bg-card p-6"
        data-slot="developer-oauth-clients-section"
      >
        <h3 className="text-sm font-semibold tracking-tight">{t("oauthClients.heading")}</h3>

        {clientsQuery.isError ? (
          <p
            role="alert"
            className="rounded-md border border-border bg-danger-soft p-3 text-sm text-danger-ink"
          >
            {t("errors.loadFailed")}
          </p>
        ) : oauthClients.length === 0 ? (
          <div className="rounded-md border border-dashed border-border p-6 text-center">
            <p className="text-sm font-medium text-foreground">{t("oauthClients.emptyTitle")}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("oauthClients.emptyBody")}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-slot="oauth-clients-table">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">{t("oauthClients.colClient")}</th>
                  <th className="py-2 pr-4 font-medium">{t("oauthClients.colScopes")}</th>
                  <th className="py-2 pr-4 font-medium">{t("oauthClients.colLastUsed")}</th>
                  <th className="py-2 text-right font-medium">{t("oauthClients.colActions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {oauthClients.map((client) => (
                  <tr
                    key={client.clientId}
                    data-slot="oauth-client-row"
                    data-client-id={client.clientId}
                  >
                    <td className="py-3 pr-4 font-medium text-foreground">{client.name}</td>
                    <td className="py-3 pr-4 text-xs text-muted-foreground">
                      {t("apiKeys.scopeCount", { count: client.scopes.length })}
                    </td>
                    <td className="py-3 pr-4 text-xs text-muted-foreground">
                      {client.lastUsedAt === null
                        ? t("oauthClients.neverUsed")
                        : formatShortDate(client.lastUsedAt, locale)}
                    </td>
                    <td className="py-3 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!isAal2}
                        data-testid="revoke-oauth-client-trigger"
                        onClick={() =>
                          setPendingClientRevoke({
                            clientId: client.clientId,
                            name: client.name,
                          })
                        }
                      >
                        {t("oauthClients.revokeAction")}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!open && createKeyMutation.isPending) return;
          setCreateOpen(open);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("apiKeys.createTitle")}</DialogTitle>
            <DialogDescription>{t("apiKeys.createDescription")}</DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateKey} className="space-y-5" data-slot="create-api-key-form">
            <div className="space-y-1.5">
              <Label htmlFor="api-key-name">{t("apiKeys.nameLabel")}</Label>
              <Input
                id="api-key-name"
                value={keyName}
                onChange={(event) => setKeyName(event.target.value)}
                placeholder={t("apiKeys.namePlaceholder")}
                maxLength={MAX_KEY_NAME_LENGTH}
                required
              />
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium leading-none text-foreground">
                {t("apiKeys.presetLabel")}
              </legend>
              <RadioGroup
                value={scopePreset}
                onValueChange={(value) => {
                  if (value === "read" || value === "all" || value === "custom") {
                    setScopePreset(value);
                  }
                }}
                className="grid grid-cols-3 gap-2"
              >
                {(
                  [
                    ["read", t("apiKeys.presetRead")],
                    ["all", t("apiKeys.presetAll")],
                    ["custom", t("apiKeys.presetCustom")],
                  ] as const
                ).map(([value, label]) => {
                  const itemId = `scope-preset-${value}`;
                  return (
                    <div
                      key={value}
                      className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
                    >
                      <RadioGroupItem id={itemId} value={value} />
                      <Label htmlFor={itemId} className="cursor-pointer text-xs font-medium">
                        {label}
                      </Label>
                    </div>
                  );
                })}
              </RadioGroup>
            </fieldset>

            {scopePreset === "custom" ? (
              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-muted-foreground">
                  {t("apiKeys.customScopesLabel")}
                </legend>
                <div className="grid max-h-40 grid-cols-2 gap-2 overflow-y-auto rounded-md border border-border p-3">
                  {GRANTABLE_GRANULAR_SCOPES.map((scope) => {
                    const scopeId = `custom-scope-${scope}`;
                    return (
                      <div key={scope} className="flex items-center gap-2">
                        <Checkbox
                          id={scopeId}
                          checked={customScopes.has(scope)}
                          onCheckedChange={(checked) => toggleCustomScope(scope, checked === true)}
                        />
                        <Label htmlFor={scopeId} className="cursor-pointer font-mono text-xs">
                          {scope}
                        </Label>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            ) : null}

            {toolsQuery.isError ? (
              <p role="alert" className="text-xs text-destructive">
                {t("errors.loadFailed")}
              </p>
            ) : availableTools.length > 0 ? (
              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-foreground">
                  {t("apiKeys.disabledToolsLabel")}
                </legend>
                <p className="text-xs text-muted-foreground">
                  {t("apiKeys.disabledToolsDescription")}
                </p>
                <div className="grid max-h-36 gap-2 overflow-y-auto rounded-md border border-border p-3">
                  {availableTools.map((tool) => {
                    const toolId = `disable-tool-${tool.name}`;
                    return (
                      <div key={tool.name} className="flex items-center gap-2">
                        <Checkbox
                          id={toolId}
                          checked={disabledTools.has(tool.name)}
                          onCheckedChange={(checked) =>
                            toggleDisabledTool(tool.name, checked === true)
                          }
                        />
                        <Label htmlFor={toolId} className="cursor-pointer font-mono text-xs">
                          {tool.name}
                        </Label>
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            ) : null}

            <div className="space-y-1.5">
              <Select
                items={expiryItems}
                value={expiryPreset}
                onValueChange={(val) => {
                  if (val === "never" || val === "30d" || val === "90d" || val === "365d") {
                    setExpiryPreset(val);
                  }
                }}
              >
                <SelectLabel>{t("apiKeys.expiryLabel")}</SelectLabel>
                <SelectTrigger id="api-key-expiry" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {expiryItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {createError !== null ? (
              <p role="alert" className="text-sm text-destructive">
                {createError}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                {t("apiKeys.createCancel")}
              </Button>
              <Button
                type="submit"
                disabled={
                  keyName.trim() === "" ||
                  selectedScopes.length === 0 ||
                  createKeyMutation.isPending
                }
                data-testid="create-api-key-submit"
              >
                {createKeyMutation.isPending
                  ? t("apiKeys.createCreating")
                  : t("apiKeys.createConfirm")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={createdSecret !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCreatedSecret(null);
            setCopyState("idle");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("apiKeys.secretTitle")}</DialogTitle>
            <DialogDescription>{t("apiKeys.secretWarning")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3" data-slot="created-api-key-secret-panel">
            <Label htmlFor="created-api-key-secret">{t("apiKeys.secretFieldLabel")}</Label>
            <div className="flex items-center gap-2">
              <Input
                ref={secretInputRef}
                id="created-api-key-secret"
                data-testid="created-api-key-secret"
                readOnly
                value={createdSecret ?? ""}
                className="font-mono text-xs"
              />
              <Button type="button" variant="outline" onClick={handleCopySecret}>
                {copyState === "copied" ? t("apiKeys.secretCopied") : t("apiKeys.secretCopy")}
              </Button>
            </div>
            {copyState === "failed" ? (
              <p role="status" className="text-xs text-muted-foreground">
                {t("apiKeys.secretCopyFailed")}
              </p>
            ) : null}
          </div>

          <Separator />

          <DialogFooter>
            <Button
              type="button"
              data-testid="created-api-key-done"
              onClick={() => {
                setCreatedSecret(null);
                setCopyState("idle");
              }}
            >
              {t("apiKeys.secretDone")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingKeyRevoke !== null}
        onOpenChange={(open) => {
          if (!open && revokeKeyMutation.isPending) return;
          if (!open) setPendingKeyRevoke(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("apiKeys.revokeTitle")}</DialogTitle>
            <DialogDescription>
              {t("apiKeys.revokeDescription", { name: pendingKeyRevoke?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={revokeKeyMutation.isPending}
              onClick={() => setPendingKeyRevoke(null)}
            >
              {t("apiKeys.revokeCancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revokeKeyMutation.isPending}
              data-testid="confirm-revoke-api-key"
              onClick={handleConfirmRevokeKey}
            >
              {revokeKeyMutation.isPending
                ? t("apiKeys.revokeRevoking")
                : t("apiKeys.revokeConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingClientRevoke !== null}
        onOpenChange={(open) => {
          if (!open && revokeClientMutation.isPending) return;
          if (!open) setPendingClientRevoke(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("oauthClients.revokeTitle")}</DialogTitle>
            <DialogDescription>
              {t("oauthClients.revokeDescription", { name: pendingClientRevoke?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={revokeClientMutation.isPending}
              onClick={() => setPendingClientRevoke(null)}
            >
              {t("oauthClients.revokeCancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revokeClientMutation.isPending}
              data-testid="confirm-revoke-oauth-client"
              onClick={handleConfirmRevokeClient}
            >
              {revokeClientMutation.isPending
                ? t("oauthClients.revokeRevoking")
                : t("oauthClients.revokeConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
