import { Button } from "@sumdoor/ui/components/button";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { SelectField } from "../accounts/field";
import type { BatchInput, Mapping, Preview } from "./contract";

export const signs = {
  outflow_negative: "imports.sign.negative",
  outflow_positive: "imports.sign.positive",
} as const satisfies Record<Preview["signage"], string>;
const dates = {
  dmy: "imports.date.day",
  mdy: "imports.date.month",
  ymd: "imports.date.year",
} as const satisfies Record<NonNullable<Mapping["date_format"]>, string>;
const separators = {
  comma: "imports.decimal.comma",
  point: "imports.decimal.point",
} as const satisfies Record<NonNullable<Mapping["decimal_separator"]>, string>;

export function needsChoice(data: Preview) {
  return data.choices.length > 0 || data.signageNeedsChoice;
}
export function Choices({
  input,
  data,
  apply,
}: {
  readonly input: BatchInput;
  readonly data: Preview;
  readonly apply: (value: BatchInput) => void;
}) {
  const t = useTranslations();
  const uid = useId();
  const [date, setDate] = useState<Mapping["date_format"]>();
  const [separator, setSeparator] = useState<Mapping["decimal_separator"]>();
  const [sign, setSign] = useState<Preview["signage"]>();
  const askDate = data.choices.includes("date_format");
  const askSeparator = data.choices.includes("decimal_separator");
  const askSign = data.signageNeedsChoice || data.choices.includes("signage");
  const ready = (!askDate || date) && (!askSeparator || separator) && (!askSign || sign);
  return (
    <div className="max-w-lg space-y-4">
      <p>{t("imports.choice.hint")}</p>
      {askDate && (
        <SelectField
          id={uid + "date"}
          label={t("imports.choice.date")}
          value={date ?? null}
          placeholder={t("imports.choice.select")}
          items={Object.entries(dates).map(([value, key]) => ({ value, label: t(key) }))}
          onChange={(value) => {
            if (value === "dmy" || value === "mdy" || value === "ymd") setDate(value);
          }}
        />
      )}
      {askSeparator && (
        <SelectField
          id={uid + "separator"}
          label={t("imports.choice.decimal")}
          value={separator ?? null}
          placeholder={t("imports.choice.select")}
          items={Object.entries(separators).map(([value, key]) => ({ value, label: t(key) }))}
          onChange={(value) => {
            if (value === "comma" || value === "point") setSeparator(value);
          }}
        />
      )}
      {askSign && (
        <SelectField
          id={uid + "sign"}
          label={t("imports.choice.sign")}
          value={sign ?? null}
          placeholder={t("imports.choice.select")}
          items={Object.entries(signs).map(([value, key]) => ({ value, label: t(key) }))}
          onChange={(value) => {
            if (value === "outflow_negative" || value === "outflow_positive") setSign(value);
          }}
        />
      )}
      <Button
        disabled={!ready}
        onClick={() =>
          apply({
            id: input.id,
            signage: sign ?? input.signage,
            mapping: {
              ...data.mapping,
              ...(date && { date_format: date }),
              ...(separator && { decimal_separator: separator }),
            },
          })
        }
      >
        {t("imports.choice.apply")}
      </Button>
    </div>
  );
}
