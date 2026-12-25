"use client";

import { useTranslations } from "next-intl";

import { CategoryCombobox, type CategoryPlacement, type CreateView } from "./category-combobox";
import { CategoryForm } from "./category-form";
import type { CurrentCategory } from "./door-types";

const focusName = (node: HTMLInputElement | null) => node?.focus();

const InlineCreate: CreateView = ({ initialName, onCreated, onDone, onCancel }) => (
  <CategoryForm
    initialName={initialName}
    nameRef={focusName}
    className="min-h-0 overflow-y-auto p-4"
    onCreated={({ id }) => onCreated(id)}
    onDone={onDone}
    onCancel={onCancel}
  />
);

export function CategoryPicker({
  placement,
  current,
  onSelect,
}: {
  readonly placement: CategoryPlacement;
  readonly current: CurrentCategory | null;
  readonly onSelect: (categoryId: string) => void;
}) {
  const t = useTranslations("categories");
  return (
    <CategoryCombobox
      placement={placement}
      title={t("picker.title")}
      placeholder={t("picker.placeholder")}
      current={current}
      create={InlineCreate}
      onSelect={onSelect}
    />
  );
}
