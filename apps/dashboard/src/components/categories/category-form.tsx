"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@sumdoor/ui/components/radio-group";
import { cn } from "@sumdoor/ui/lib/utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, type Ref, useId, useState } from "react";

import { useTRPC } from "../../trpc/client";
import { CategoryCombobox } from "./category-combobox";
import { categoryIcon, type CategoryIconName } from "./category-icons";
import { CATEGORY_COLOURS, COLOUR_CLASSES, COLOUR_MESSAGE_KEYS } from "./colours";
import type { Category, CategoryColour } from "./door-types";
import { failureKey } from "./failure";
import { FailureNote } from "./failure-note";
import { ICON_CHOICES } from "./icon-choices";

const CHOICE =
  "relative flex size-8 cursor-pointer items-center justify-center rounded-md border border-transparent hover:bg-accent has-data-checked:border-primary";
const CHOICE_RADIO = "absolute inset-0 size-full rounded-md border-0 bg-transparent [&>*]:hidden";

export function CategoryForm({
  initialName = "",
  nameRef,
  className,
  onCreated,
  onDone,
  onCancel,
}: {
  readonly initialName?: string;
  readonly nameRef?: Ref<HTMLInputElement>;
  readonly className?: string;
  readonly onCreated?: (category: Category) => void;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}) {
  const t = useTranslations();
  const id = useId();
  const trpc = useTRPC();
  const list = useQuery(trpc.categories.list.queryOptions());
  const createCategory = useMutation(
    trpc.categories.create.mutationOptions({ onSuccess: (category) => onCreated?.(category) }),
  );

  const [name, setName] = useState(initialName);
  const [parentId, setParentId] = useState<string | null>(null);
  const [icon, setIcon] = useState<CategoryIconName | null>(null);
  const [colour, setColour] = useState<CategoryColour | null>(null);

  const categories = list.data?.state === "ready" ? list.data.data : [];
  const canCreate = name.trim() !== "" && !createCategory.isPending;

  const submit = () => {
    if (!canCreate) return;
    createCategory.mutate(
      {
        name: name.trim(),
        ...(parentId === null ? {} : { parentId }),
        ...(icon === null ? {} : { icon }),
        ...(colour === null ? {} : { colour }),
      },
      { onSuccess: onDone },
    );
  };
  const submitOnEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  return (
    <fieldset aria-label={t("categories.create.title")} className={cn("space-y-4", className)}>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-name`}>{t("categories.create.name")}</Label>
        <Input
          id={`${id}-name`}
          ref={nameRef}
          value={name}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={submitOnEnter}
        />
      </div>
      <CategoryCombobox
        placement="sheet"
        title={t("categories.create.parent")}
        placeholder={t("categories.create.noParent")}
        current={categories.find((category) => category.id === parentId) ?? null}
        clear={{ label: t("categories.create.noParent"), onClear: () => setParentId(null) }}
        onSelect={setParentId}
      />
      <div className="space-y-1.5">
        <span id={`${id}-icon`} className="text-sm leading-none font-medium">
          {t("categories.create.icon")}
        </span>
        <RadioGroup
          aria-labelledby={`${id}-icon`}
          value={icon}
          onValueChange={(next) =>
            setIcon(ICON_CHOICES.find((choice) => choice.icon === next)?.icon ?? null)
          }
          className="flex flex-wrap gap-1"
        >
          {ICON_CHOICES.map((choice) => {
            const Icon = categoryIcon(choice.icon);
            return (
              <span key={choice.icon} className={CHOICE}>
                <Icon aria-hidden="true" />
                <RadioGroupItem
                  value={choice.icon}
                  aria-label={t(choice.key)}
                  className={CHOICE_RADIO}
                />
              </span>
            );
          })}
        </RadioGroup>
      </div>
      <div className="space-y-1.5">
        <span id={`${id}-colour`} className="text-sm leading-none font-medium">
          {t("categories.create.colour")}
        </span>
        <RadioGroup
          aria-labelledby={`${id}-colour`}
          value={colour}
          onValueChange={(next) =>
            setColour(CATEGORY_COLOURS.find((choice) => choice === next) ?? null)
          }
          className="flex flex-wrap gap-1"
        >
          {CATEGORY_COLOURS.map((choice) => (
            <span key={choice} className={CHOICE}>
              <span
                aria-hidden="true"
                className={cn("size-4 rounded-full", COLOUR_CLASSES[choice].swatch)}
              />
              <RadioGroupItem
                value={choice}
                aria-label={t(COLOUR_MESSAGE_KEYS[choice])}
                className={CHOICE_RADIO}
              />
            </span>
          ))}
        </RadioGroup>
      </div>
      {createCategory.error === null ? null : (
        <FailureNote failure={createCategory.error} message={t(failureKey(createCategory.error))} />
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t("categories.create.cancel")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!canCreate}
          focusableWhenDisabled
          onClick={submit}
        >
          {createCategory.isPending ? t("categories.create.saving") : t("categories.create.save")}
        </Button>
      </div>
    </fieldset>
  );
}
