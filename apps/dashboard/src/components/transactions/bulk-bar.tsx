"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sumdoor/ui/components/dialog";
import { ChevronDownIcon, Trash2Icon, XIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { Popover, PopoverContent, PopoverTrigger } from "@sumdoor/ui/components/popover";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn } from "@sumdoor/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { TRANSACTION_STATUS_VALUES } from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { CategoryPicker } from "../categories/category-picker";
import type { DataTableBulkAction } from "../tables/core";
import type { Transaction } from "./door-types";
import { type BulkActionPlaceProps, rowsAt, type TransactionPlaceRow } from "./registry";

export const TRANSACTIONS_BULK_MAX = 200;

const VISIBLE_CHARACTER = /[^\s\p{Cc}\p{Cf}\p{Cs}]/u;
const LONE_SURROGATE = /\p{Cs}/u;

export const isStorableTagName = (text: string): boolean =>
  VISIBLE_CHARACTER.test(text) && !text.includes("\u0000") && !LONE_SURROGATE.test(text);

const LEFT_OUT_STATUS = TRANSACTION_STATUS_VALUES[2];
if (LEFT_OUT_STATUS === undefined) throw new Error("TRANSACTION_STATUS_VALUES has no third value");

const NOT_LEFT_OUT_REASON = `not_${LEFT_OUT_STATUS}`;

type BulkDoorErrorData = {
  readonly code?: string;
  readonly reason?: string;
  readonly confirmToken?: string;
  readonly httpStatus?: number;
};

export type BulkSelectionBinding = {
  readonly userSelectionGeneration: number;
  readonly scopeKey: string;
  readonly sortedIds: readonly string[];
};

export type PendingDelete = {
  readonly ids: readonly string[];
  readonly effect: string;
  readonly confirmToken: string;
  readonly binding: BulkSelectionBinding;
};

export type BulkErrorState = {
  readonly scopeKey: string;
  readonly userSelectionGeneration: number;
  readonly idsKey: string;
  readonly message: string;
};

export type DetachedBulkAlert = {
  readonly scopeKey: string;
  readonly userSelectionGeneration: number;
  readonly message: string;
};

export type BulkRequestOrigin = Pick<BulkSelectionBinding, "scopeKey" | "userSelectionGeneration">;

export type BulkRequests = {
  readonly beginBulkRequest: () => number;
  readonly isLatestBulkRequest: (requestId: number) => boolean;
  readonly settleBulkSuccess: (requestId: number, origin: BulkRequestOrigin) => void;
  readonly settleBulkWarning: (requestId: number, alert: DetachedBulkAlert) => void;
};

export function reconcileDetachedBulkAlert(
  alert: DetachedBulkAlert | null,
  scopeKey: string,
  userSelectionGeneration: number,
): DetachedBulkAlert | null {
  if (alert === null) return null;
  return alert.scopeKey === scopeKey && alert.userSelectionGeneration === userSelectionGeneration
    ? alert
    : null;
}

export function BulkErrorBanner({
  message,
  onDismiss,
}: {
  readonly message: string;
  readonly onDismiss: () => void;
}) {
  const t = useTranslations("ledger.transactions.bulk");
  const tStatus = useTranslations("status");
  return (
    <div
      role="alert"
      data-slot="bulk-error"
      className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs text-foreground"
    >
      <StatusChip word={tStatus("error")} variant="danger" />
      <span className="min-w-0 flex-1">{message}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("dismissError")}
        onClick={onDismiss}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

export type BulkErrorMessageKey =
  | "errorForbidden"
  | "errorGeneric"
  | "errorJobsUnavailable"
  | "errorNotLeftOut"
  | "errorNotPosted"
  | "errorNotRemovable"
  | "errorUncertain"
  | "errorUnavailable"
  | "tagsInvalidName";

export type ClassifiedBulkError = {
  readonly messageKey: BulkErrorMessageKey;
  readonly refreshReads: boolean;
  readonly persistAfterRefresh: boolean;
};

function readResponseStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("meta" in error)) return undefined;
  const meta: unknown = error.meta;
  if (typeof meta !== "object" || meta === null || !("response" in meta)) return undefined;
  const response: unknown = meta.response;
  if (typeof response !== "object" || response === null || !("status" in response)) {
    return undefined;
  }
  return typeof response.status === "number" ? response.status : undefined;
}

export function classifyBulkError(error: unknown): ClassifiedBulkError {
  const data = readDoorErrorData(error);
  const responseStatus = readResponseStatus(error);
  if (data === null) {
    if (responseStatus !== undefined && responseStatus >= 400 && responseStatus < 500) {
      return {
        messageKey: "errorGeneric",
        refreshReads: false,
        persistAfterRefresh: false,
      };
    }
    return {
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    };
  }
  if (
    data.code === "BAD_REQUEST" &&
    data.reason !== undefined &&
    (data.reason.startsWith("addTags") || data.reason.startsWith("removeTags"))
  ) {
    return {
      messageKey: "tagsInvalidName",
      refreshReads: false,
      persistAfterRefresh: false,
    };
  }
  if (data.code === "CONFLICT") {
    if (data.reason === "not_removable") {
      return {
        messageKey: "errorNotRemovable",
        refreshReads: false,
        persistAfterRefresh: false,
      };
    }
    if (data.reason === "not_posted") {
      return {
        messageKey: "errorNotPosted",
        refreshReads: false,
        persistAfterRefresh: false,
      };
    }
    if (data.reason === NOT_LEFT_OUT_REASON) {
      return {
        messageKey: "errorNotLeftOut",
        refreshReads: false,
        persistAfterRefresh: false,
      };
    }
  }
  if (data.code === "FORBIDDEN") {
    return {
      messageKey: "errorForbidden",
      refreshReads: false,
      persistAfterRefresh: false,
    };
  }
  if (data.code === "SERVICE_UNAVAILABLE") {
    if (data.reason === "jobs_unavailable") {
      return {
        messageKey: "errorJobsUnavailable",
        refreshReads: true,
        persistAfterRefresh: true,
      };
    }
    if (data.reason === "confirm_unavailable") {
      return {
        messageKey: "errorUnavailable",
        refreshReads: false,
        persistAfterRefresh: false,
      };
    }
    return {
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    };
  }
  const httpStatus = data.httpStatus ?? responseStatus;
  if (
    data.code === "BAD_GATEWAY" ||
    data.code === "GATEWAY_TIMEOUT" ||
    (httpStatus !== undefined && httpStatus >= 500) ||
    (data.code === undefined && httpStatus === undefined)
  ) {
    return {
      messageKey: "errorUncertain",
      refreshReads: true,
      persistAfterRefresh: true,
    };
  }
  return {
    messageKey: "errorGeneric",
    refreshReads: false,
    persistAfterRefresh: false,
  };
}

export function sortedSelectionIds(ids: readonly string[]): readonly string[] {
  return [...ids].sort();
}

export function sameSelectionBinding(
  left: BulkSelectionBinding,
  right: BulkSelectionBinding,
): boolean {
  if (
    left.userSelectionGeneration !== right.userSelectionGeneration ||
    left.scopeKey !== right.scopeKey ||
    left.sortedIds.length !== right.sortedIds.length
  ) {
    return false;
  }
  for (let index = 0; index < left.sortedIds.length; index += 1) {
    if (left.sortedIds[index] !== right.sortedIds[index]) return false;
  }
  return true;
}

export function reconcilePendingDelete(
  pending: PendingDelete | null,
  current: BulkSelectionBinding,
): PendingDelete | null {
  if (pending === null) return null;
  return sameSelectionBinding(pending.binding, current) ? pending : null;
}

export function reconcileBulkErrorState(
  error: BulkErrorState | null,
  current: BulkSelectionBinding,
): BulkErrorState | null {
  if (error === null) return null;
  if (
    error.scopeKey !== current.scopeKey ||
    error.userSelectionGeneration !== current.userSelectionGeneration
  ) {
    return null;
  }
  return error.idsKey === current.sortedIds.join(",") ? error : null;
}

type BulkActionSlot = Extract<TransactionPlaceRow, { readonly place: "bulk_action" }>["after"];

export function readDoorErrorData(error: unknown): BulkDoorErrorData | null {
  if (typeof error !== "object" || error === null || !("data" in error)) return null;
  const data: unknown = error.data;
  if (typeof data !== "object" || data === null) return null;
  const code = "code" in data && typeof data.code === "string" ? data.code : undefined;
  const reason = "reason" in data && typeof data.reason === "string" ? data.reason : undefined;
  const confirmToken =
    "confirmToken" in data && typeof data.confirmToken === "string" ? data.confirmToken : undefined;
  const httpStatus =
    "httpStatus" in data && typeof data.httpStatus === "number" ? data.httpStatus : undefined;
  return { code, reason, confirmToken, httpStatus };
}

function isFocusableVisibleElement(element: HTMLElement | null): element is HTMLElement {
  if (element === null || !element.isConnected || element.getClientRects().length === 0) {
    return false;
  }
  if (element instanceof HTMLButtonElement && element.disabled) return false;
  return element.getAttribute("aria-disabled") !== "true";
}

function BulkPlaceSlot({
  after,
  places,
  props,
}: {
  readonly after: BulkActionSlot;
  readonly places: readonly TransactionPlaceRow[];
  readonly props: BulkActionPlaceProps;
}) {
  return rowsAt("bulk_action", places)
    .filter((row) => row.after === after)
    .map(({ id, component: Row }) => <Row key={id} {...props} />);
}

function TagChoiceList({
  inputId,
  mode,
  tags,
  selectedNames,
  onToggle,
}: {
  readonly inputId: string;
  readonly mode: "add" | "remove";
  readonly tags: readonly { readonly id: string; readonly name: string }[];
  readonly selectedNames: ReadonlySet<string>;
  readonly onToggle: (name: string) => void;
}) {
  const t = useTranslations("ledger.transactions.bulk");
  if (tags.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {mode === "add" ? t("tagsEmpty") : t("tagsRemoveEmpty")}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{t("tagsExistingHeading")}</p>
      <div className="max-h-40 space-y-1.5 overflow-y-auto">
        {tags.map((tag) => {
          const checkboxId = `${inputId}-tag-${tag.id}`;
          return (
            <Label
              key={tag.id}
              htmlFor={checkboxId}
              className="flex cursor-pointer items-center gap-2 font-normal text-sm text-foreground"
            >
              <Checkbox
                id={checkboxId}
                checked={selectedNames.has(tag.name)}
                onCheckedChange={() => onToggle(tag.name)}
              />
              <span className="truncate">{tag.name}</span>
            </Label>
          );
        })}
      </div>
    </div>
  );
}

function BulkTagsPopover({
  disabled,
  saving,
  onApply,
}: {
  readonly disabled: boolean;
  readonly saving: boolean;
  readonly onApply: (input: {
    readonly addTags?: string[];
    readonly removeTags?: string[];
  }) => Promise<boolean>;
}) {
  const t = useTranslations("ledger.transactions.bulk");
  const trpc = useTRPC();
  const inputId = useId();
  const errorId = useId();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"add" | "remove">("add");
  const [newTagName, setNewTagName] = useState("");
  const [selectedNames, setSelectedNames] = useState<readonly string[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);

  const tagsQuery = useQuery({
    ...trpc.tags.list.queryOptions(),
    enabled: open && !disabled,
  });
  const existingTags = tagsQuery.data?.state === "ready" ? tagsQuery.data.data : [];
  const selectedNameSet = useMemo(() => new Set(selectedNames), [selectedNames]);

  const reset = () => {
    setMode("add");
    setNewTagName("");
    setSelectedNames([]);
    setValidationError(null);
  };

  const toggleName = (name: string) => {
    setSelectedNames((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  };

  const hasTypedInput = newTagName.length > 0;
  const canApply =
    !disabled &&
    !saving &&
    (mode === "add" ? selectedNames.length > 0 || hasTypedInput : selectedNames.length > 0);

  const submit = async () => {
    if (!canApply) return;
    if (mode === "add" && hasTypedInput && !isStorableTagName(newTagName)) {
      setValidationError(t("tagsInvalidName"));
      return;
    }
    const trimmedNew = newTagName.trim();
    const pendingNames =
      mode === "add"
        ? [...selectedNames, ...(trimmedNew.length > 0 ? [trimmedNew] : [])]
        : [...selectedNames];
    if (pendingNames.length === 0) {
      setValidationError(t("tagsInvalidName"));
      return;
    }
    setValidationError(null);
    const ok = await onApply(
      mode === "add" ? { addTags: pendingNames } : { removeTags: pendingNames },
    );
    if (ok) {
      reset();
      setOpen(false);
    }
  };

  const switchMode = (nextMode: "add" | "remove") => {
    setMode(nextMode);
    setSelectedNames([]);
    setValidationError(null);
    if (nextMode === "remove") setNewTagName("");
  };

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(nextOpen) => {
        if (disabled) return;
        setOpen(nextOpen);
        if (!nextOpen) reset();
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        data-testid="bulk-tags-trigger"
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <span>{t("tags")}</span>
        <ChevronDownIcon aria-hidden="true" className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        aria-label={t("tagsAria")}
        align="start"
        collisionPadding={16}
        className="w-72 space-y-3 p-3"
      >
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant={mode === "add" ? "default" : "ghost"}
            data-testid="bulk-tags-tab-add"
            onClick={() => switchMode("add")}
          >
            {t("tagsAddTab")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === "remove" ? "default" : "ghost"}
            data-testid="bulk-tags-tab-remove"
            onClick={() => switchMode("remove")}
          >
            {t("tagsRemoveTab")}
          </Button>
        </div>

        {mode === "add" ? (
          <div className="space-y-1.5">
            <Label htmlFor={inputId} className="text-xs font-medium text-foreground">
              {t("tagsInputLabel")}
            </Label>
            <Input
              id={inputId}
              value={newTagName}
              placeholder={t("tagsInputPlaceholder")}
              aria-invalid={validationError !== null}
              aria-describedby={validationError !== null ? errorId : undefined}
              data-testid="bulk-tags-input"
              onChange={(event) => {
                setNewTagName(event.target.value);
                if (validationError !== null) setValidationError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && canApply) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
            {validationError === null ? null : (
              <p
                id={errorId}
                role="alert"
                data-slot="bulk-tags-validation-error"
                className="text-xs text-danger-ink"
              >
                {validationError}
              </p>
            )}
          </div>
        ) : null}

        <TagChoiceList
          inputId={inputId}
          mode={mode}
          tags={existingTags}
          selectedNames={selectedNameSet}
          onToggle={toggleName}
        />

        <Button
          type="button"
          size="sm"
          className="w-full"
          disabled={!canApply}
          data-testid="bulk-tags-apply"
          onClick={() => void submit()}
        >
          {saving ? t("tagsSaving") : mode === "add" ? t("tagsApplyAdd") : t("tagsApplyRemove")}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

export function useTransactionsBulkBar({
  places,
  userSelectionGeneration,
  scopeKey,
  selectedIds,
  actionsDisabled = false,
  onClearSelection,
  bulkRequests,
  fallbackFocusRef,
}: {
  readonly places: readonly TransactionPlaceRow[];
  readonly userSelectionGeneration: number;
  readonly scopeKey: string;
  readonly selectedIds: readonly string[];
  readonly actionsDisabled?: boolean;
  readonly onClearSelection: () => void;
  readonly bulkRequests: BulkRequests;
  readonly fallbackFocusRef?: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("ledger.transactions.bulk");
  const tStatus = useTranslations("status");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { beginBulkRequest, isLatestBulkRequest, settleBulkSuccess, settleBulkWarning } =
    bulkRequests;

  const currentSortedIds = useMemo(() => sortedSelectionIds(selectedIds), [selectedIds]);
  const currentBinding = useMemo<BulkSelectionBinding>(
    () => ({ userSelectionGeneration, scopeKey, sortedIds: currentSortedIds }),
    [userSelectionGeneration, scopeKey, currentSortedIds],
  );
  const liveBindingRef = useRef<BulkSelectionBinding>(currentBinding);
  useLayoutEffect(() => {
    liveBindingRef.current = currentBinding;
  }, [currentBinding]);
  const deleteButtonsRef = useRef<Set<HTMLElement>>(new Set());
  const deleteTriggerRef = useRef<HTMLElement | null>(null);

  const registerDeleteButton = useCallback((node: HTMLElement | null) => {
    if (node === null) return;
    const buttons = deleteButtonsRef.current;
    buttons.add(node);
    return () => {
      buttons.delete(node);
    };
  }, []);

  const resolveDeleteFinalFocus = useCallback((): HTMLElement | null => {
    if (isFocusableVisibleElement(deleteTriggerRef.current)) {
      return deleteTriggerRef.current;
    }
    for (const button of deleteButtonsRef.current) {
      if (isFocusableVisibleElement(button)) return button;
    }
    if (isFocusableVisibleElement(fallbackFocusRef?.current ?? null)) {
      return fallbackFocusRef?.current ?? null;
    }
    return null;
  }, [fallbackFocusRef]);

  const [errorState, setErrorState] = useState<BulkErrorState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);

  const activeErrorState = reconcileBulkErrorState(errorState, currentBinding);
  if (activeErrorState !== errorState) {
    setErrorState(activeErrorState);
  }

  const activePendingDelete = reconcilePendingDelete(pendingDelete, currentBinding);
  if (activePendingDelete !== pendingDelete) {
    setPendingDelete(activePendingDelete);
  }

  const clearError = useCallback(() => setErrorState(null), []);

  const beginRequest = useCallback((): number => {
    clearError();
    return beginBulkRequest();
  }, [beginBulkRequest, clearError]);

  const isCurrentRequest = useCallback(
    (requestId: number, binding: BulkSelectionBinding): boolean =>
      isLatestBulkRequest(requestId) && sameSelectionBinding(binding, liveBindingRef.current),
    [isLatestBulkRequest],
  );

  const updateBulkMutation = useMutation(trpc.transactions.updateBulk.mutationOptions());
  const excludeMutation = useMutation(trpc.transactions.exclude.mutationOptions());
  const deleteMutation = useMutation(trpc.transactions.delete.mutationOptions());

  const busy =
    updateBulkMutation.isPending || excludeMutation.isPending || deleteMutation.isPending;

  const invalidateAfterUncertainOutcome = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries(trpc.transactions.pathFilter()),
      queryClient.invalidateQueries(trpc.tags.list.queryFilter()),
      queryClient.invalidateQueries(trpc.accounts.balances.queryFilter()),
      queryClient.invalidateQueries(trpc.accounts.list.queryFilter()),
    ]);
  }, [queryClient, trpc]);

  const messageForErrorKey = useCallback(
    (key: BulkErrorMessageKey): string => {
      switch (key) {
        case "errorForbidden":
          return t("errorForbidden");
        case "errorGeneric":
          return t("errorGeneric");
        case "errorJobsUnavailable":
          return t("errorJobsUnavailable");
        case "errorNotLeftOut":
          return t("errorNotLeftOut");
        case "errorNotPosted":
          return t("errorNotPosted");
        case "errorNotRemovable":
          return t("errorNotRemovable");
        case "errorUncertain":
          return t("errorUncertain");
        case "errorUnavailable":
          return t("errorUnavailable");
        case "tagsInvalidName":
          return t("tagsInvalidName");
        default: {
          const unknownKey: never = key;
          return unknownKey;
        }
      }
    },
    [t],
  );

  const recordMutationError = useCallback(
    async (requestId: number, binding: BulkSelectionBinding, error: unknown) => {
      const classified = classifyBulkError(error);
      const alert: DetachedBulkAlert = {
        scopeKey: binding.scopeKey,
        userSelectionGeneration: binding.userSelectionGeneration,
        message: messageForErrorKey(classified.messageKey),
      };
      if (classified.persistAfterRefresh) {
        settleBulkWarning(requestId, alert);
      } else if (isCurrentRequest(requestId, binding)) {
        setErrorState({ ...alert, idsKey: binding.sortedIds.join(",") });
      }
      if (classified.refreshReads) {
        await invalidateAfterUncertainOutcome();
      }
    },
    [invalidateAfterUncertainOutcome, isCurrentRequest, messageForErrorKey, settleBulkWarning],
  );

  const applyCategory = useCallback(
    async (ids: readonly string[], categoryId: string) => {
      if (actionsDisabled || ids.length === 0 || ids.length > TRANSACTIONS_BULK_MAX || busy) return;
      const requestBinding: BulkSelectionBinding = {
        userSelectionGeneration,
        scopeKey,
        sortedIds: sortedSelectionIds(ids),
      };
      if (!sameSelectionBinding(requestBinding, liveBindingRef.current)) return;
      const requestId = beginRequest();
      try {
        await updateBulkMutation.mutateAsync({ ids: [...ids], categoryId });
        settleBulkSuccess(requestId, requestBinding);
      } catch (error) {
        await recordMutationError(requestId, requestBinding, error);
      }
    },
    [
      actionsDisabled,
      beginRequest,
      busy,
      recordMutationError,
      scopeKey,
      settleBulkSuccess,
      userSelectionGeneration,
      updateBulkMutation,
    ],
  );

  const applyTags = useCallback(
    async (
      ids: readonly string[],
      patch: { readonly addTags?: string[]; readonly removeTags?: string[] },
    ): Promise<boolean> => {
      if (actionsDisabled || ids.length === 0 || ids.length > TRANSACTIONS_BULK_MAX || busy) {
        return false;
      }
      const requestBinding: BulkSelectionBinding = {
        userSelectionGeneration,
        scopeKey,
        sortedIds: sortedSelectionIds(ids),
      };
      if (!sameSelectionBinding(requestBinding, liveBindingRef.current)) return false;
      const requestId = beginRequest();
      try {
        await updateBulkMutation.mutateAsync({ ids: [...ids], ...patch });
        settleBulkSuccess(requestId, requestBinding);
        return true;
      } catch (error) {
        await recordMutationError(requestId, requestBinding, error);
        return false;
      }
    },
    [
      actionsDisabled,
      beginRequest,
      busy,
      recordMutationError,
      scopeKey,
      settleBulkSuccess,
      userSelectionGeneration,
      updateBulkMutation,
    ],
  );

  const applyExclude = useCallback(
    async (ids: readonly string[], excluded: boolean) => {
      if (actionsDisabled || ids.length === 0 || ids.length > TRANSACTIONS_BULK_MAX || busy) return;
      const requestBinding: BulkSelectionBinding = {
        userSelectionGeneration,
        scopeKey,
        sortedIds: sortedSelectionIds(ids),
      };
      if (!sameSelectionBinding(requestBinding, liveBindingRef.current)) return;
      const requestId = beginRequest();
      try {
        await excludeMutation.mutateAsync({ ids: [...ids], excluded });
        settleBulkSuccess(requestId, requestBinding);
      } catch (error) {
        await recordMutationError(requestId, requestBinding, error);
      }
    },
    [
      actionsDisabled,
      beginRequest,
      busy,
      excludeMutation,
      recordMutationError,
      scopeKey,
      settleBulkSuccess,
      userSelectionGeneration,
    ],
  );

  const requestDelete = useCallback(
    async (ids: readonly string[]) => {
      if (actionsDisabled || ids.length === 0 || ids.length > TRANSACTIONS_BULK_MAX || busy) return;
      const requestBinding: BulkSelectionBinding = {
        userSelectionGeneration,
        scopeKey,
        sortedIds: sortedSelectionIds(ids),
      };
      if (!sameSelectionBinding(requestBinding, liveBindingRef.current)) return;
      const requestId = beginRequest();
      try {
        await deleteMutation.mutateAsync({ ids: [...ids] });
        settleBulkSuccess(requestId, requestBinding);
      } catch (error) {
        if (!isCurrentRequest(requestId, requestBinding)) return;
        const data = readDoorErrorData(error);
        if (
          data?.code === "CONFIRM_REQUIRED" &&
          data.reason !== undefined &&
          data.confirmToken !== undefined
        ) {
          setPendingDelete({
            ids: [...ids],
            effect: data.reason,
            confirmToken: data.confirmToken,
            binding: requestBinding,
          });
          return;
        }
        await recordMutationError(requestId, requestBinding, error);
      }
    },
    [
      actionsDisabled,
      beginRequest,
      busy,
      deleteMutation,
      isCurrentRequest,
      recordMutationError,
      scopeKey,
      settleBulkSuccess,
      userSelectionGeneration,
    ],
  );

  const confirmDelete = useCallback(async () => {
    const active = reconcilePendingDelete(pendingDelete, liveBindingRef.current);
    if (actionsDisabled || active === null || busy) {
      if (pendingDelete !== null) setPendingDelete(null);
      return;
    }
    const confirmBinding = active.binding;
    const requestId = beginRequest();
    const confirmedPayload: { readonly ids: string[]; readonly confirmToken: string } = {
      ids: [...active.ids],
      confirmToken: active.confirmToken,
    };
    try {
      await deleteMutation.mutateAsync(confirmedPayload);
      setPendingDelete(null);
      settleBulkSuccess(requestId, confirmBinding);
    } catch (error) {
      setPendingDelete(null);
      await recordMutationError(requestId, confirmBinding, error);
    }
  }, [
    actionsDisabled,
    beginRequest,
    busy,
    deleteMutation,
    pendingDelete,
    recordMutationError,
    settleBulkSuccess,
  ]);

  const bulkActions = useMemo<readonly DataTableBulkAction<Transaction>[]>(
    () => [
      {
        id: "transactions-bulk-controls",
        render: (selectedRows) => {
          const ids = selectedRows.map((row) => row.id);
          const activeError = activeErrorState?.message ?? null;
          const overCeiling = selectedRows.length > TRANSACTIONS_BULK_MAX;
          const disabled = busy || overCeiling || actionsDisabled;
          const allLeftOut =
            selectedRows.length > 0 && selectedRows.every((row) => row.status === LEFT_OUT_STATUS);
          const placeProps: BulkActionPlaceProps = {
            rows: selectedRows,
            ids,
            disabled,
            overCeiling,
            onClearSelection,
          };

          return (
            <div
              data-slot="transactions-bulk-controls"
              className="flex flex-wrap items-center gap-2"
            >
              {overCeiling ? (
                <span
                  role="status"
                  data-slot="bulk-ceiling"
                  className="text-xs font-medium text-warning-ink"
                >
                  {t("ceiling", { max: TRANSACTIONS_BULK_MAX })}
                </span>
              ) : null}

              <span data-slot="bulk-action-category" className="contents">
                {disabled ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled
                    data-placement="bulk"
                    data-testid="bulk-category-disabled"
                  >
                    <span className="truncate text-muted-foreground">{t("categoryDisabled")}</span>
                    <ChevronDownIcon aria-hidden="true" className="text-muted-foreground" />
                  </Button>
                ) : (
                  <CategoryPicker
                    placement="bulk"
                    current={null}
                    onSelect={(categoryId) => void applyCategory(ids, categoryId)}
                  />
                )}
              </span>
              <BulkPlaceSlot after="category" places={places} props={placeProps} />

              <span data-slot="bulk-action-tags" className="contents">
                <BulkTagsPopover
                  disabled={disabled}
                  saving={updateBulkMutation.isPending}
                  onApply={(patch) => applyTags(ids, patch)}
                />
              </span>
              <BulkPlaceSlot after="tags" places={places} props={placeProps} />

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                data-testid="bulk-action-exclude"
                data-restore={allLeftOut ? "true" : undefined}
                onClick={() => void applyExclude(ids, !allLeftOut)}
              >
                {allLeftOut ? t("restore") : t("exclude")}
              </Button>
              <BulkPlaceSlot after="exclude" places={places} props={placeProps} />

              <Button
                ref={registerDeleteButton}
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                data-testid="bulk-action-delete"
                onClick={(event) => {
                  deleteTriggerRef.current = event.currentTarget;
                  void requestDelete(ids);
                }}
              >
                <Trash2Icon aria-hidden="true" />
                <span>{t("delete")}</span>
              </Button>
              <BulkPlaceSlot after="delete" places={places} props={placeProps} />

              {activeError === null ? null : (
                <div
                  role="alert"
                  data-slot="bulk-error"
                  className="flex basis-full items-center gap-2 border-t border-border pt-2 text-xs text-foreground"
                >
                  <StatusChip word={tStatus("error")} variant="danger" />
                  <span className="min-w-0 flex-1">{activeError}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("dismissError")}
                    onClick={clearError}
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
          );
        },
      },
    ],
    [
      actionsDisabled,
      activeErrorState,
      applyCategory,
      applyExclude,
      applyTags,
      busy,
      clearError,
      onClearSelection,
      places,
      registerDeleteButton,
      requestDelete,
      t,
      tStatus,
      updateBulkMutation.isPending,
    ],
  );

  const dismissPendingDelete = useCallback(() => setPendingDelete(null), []);

  const deleteDialog: ReactNode = (
    <Dialog
      open={activePendingDelete !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen && !deleteMutation.isPending) dismissPendingDelete();
      }}
    >
      <DialogContent data-testid="bulk-delete-confirm-dialog" finalFocus={resolveDeleteFinalFocus}>
        <DialogHeader>
          <DialogTitle>{t("deleteConfirmTitle")}</DialogTitle>
          <DialogDescription data-testid="bulk-delete-effect">
            {activePendingDelete?.effect ?? ""}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={deleteMutation.isPending}
            data-testid="bulk-delete-cancel"
            onClick={dismissPendingDelete}
          >
            {t("deleteCancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleteMutation.isPending}
            data-testid="bulk-delete-confirm"
            onClick={() => void confirmDelete()}
          >
            {deleteMutation.isPending ? t("deleteConfirmWorking") : t("deleteConfirmAction")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { bulkActions, deleteDialog };
}

export function MobileBulkBar({
  selectedRows,
  bulkActions,
  onClearSelection,
}: {
  readonly selectedRows: readonly Transaction[];
  readonly bulkActions: readonly DataTableBulkAction<Transaction>[];
  readonly onClearSelection: () => void;
}) {
  const tUi = useTranslations("ui");
  if (selectedRows.length === 0) return null;
  return (
    <section
      aria-label={tUi("table.bulkBarAria")}
      data-slot="mobile-table-bulk-bar"
      className={cn(
        "fixed inset-x-4 bottom-4 z-30 flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground md:hidden",
      )}
    >
      <span data-slot="mobile-table-bulk-count" className="font-medium tabular-nums">
        {tUi("table.selectedCount", { count: selectedRows.length })}
      </span>
      {bulkActions.map((action) =>
        "render" in action ? (
          <Fragment key={action.id}>{action.render(selectedRows)}</Fragment>
        ) : (
          <Button
            key={action.id}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => action.onAction(selectedRows)}
          >
            {action.label}
          </Button>
        ),
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onClearSelection}
        data-testid="mobile-table-bulk-clear"
      >
        <XIcon aria-hidden="true" />
        <span>{tUi("table.clearSelection")}</span>
      </Button>
    </section>
  );
}

export function ReviewBulkBar({
  count,
  busy,
  stale,
  onClear,
  onMerge,
  onDismiss,
}: {
  count: number;
  busy: boolean;
  stale: boolean;
  onClear: () => void;
  onMerge: () => void;
  onDismiss: () => void;
}) {
  const t = useTranslations("ledger.review");
  if (!count) return null;
  return (
    <section
      aria-label={t("bulkBar")}
      data-slot="review-bulk-bar"
      className="fixed inset-x-4 bottom-4 z-30 mx-auto flex max-w-xl flex-wrap items-center justify-between gap-2 rounded-md border border-input bg-card px-3 py-2 text-sm text-card-foreground"
    >
      <span role="status" className="font-medium tabular-nums">
        {stale ? t("staleSelection") : t("selected", { count })}
      </span>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || stale} onClick={onMerge}>
          {t("merge")}
        </Button>
        <Button size="sm" variant="outline" disabled={busy || stale} onClick={onDismiss}>
          {t("dismiss")}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>
          {t("clear")}
        </Button>
      </div>
    </section>
  );
}
