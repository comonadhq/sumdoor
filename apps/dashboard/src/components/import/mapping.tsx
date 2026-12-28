import type { MessageKey } from "@sumdoor/i18n";
import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { Field, SelectField } from "../accounts/field";
import type { Draft, Mapping } from "./contract";

const presetNames = new Map<string, MessageKey>([
  ["amex-uk", "imports.presets.amexUk"],
  ["barclays", "imports.presets.barclays"],
  ["chase", "imports.presets.chase"],
  ["monzo", "imports.presets.monzo"],
  ["n26", "imports.presets.n26"],
  ["revolut", "imports.presets.revolut"],
  ["starling", "imports.presets.starling"],
  ["wise", "imports.presets.wise"],
]);

const fields = {
  date: "imports.fields.date",
  description: "imports.fields.description",
  amount: "imports.fields.amount",
  amount_out: "imports.fields.out",
  amount_in: "imports.fields.in",
  currency: "imports.fields.currency",
  counterparty: "imports.fields.counterparty",
  balance: "imports.fields.balance",
  original_amount: "imports.fields.originalAmount",
  original_currency: "imports.fields.originalCurrency",
} as const satisfies Partial<Record<keyof Mapping, string>>;

type Column = keyof typeof fields;
const columns = Object.keys(fields).filter((key): key is Column => Object.hasOwn(fields, key));

interface MappingProps {
  readonly draft: Draft;
  readonly busy: boolean;
  readonly proceed: () => void;
  readonly cancelEdit: () => void;
  readonly validate: (mapping: Mapping) => void;
}

export function MappingStep({
  draft: { file, proposal },
  busy,
  validate,
  proceed,
  cancelEdit,
}: MappingProps) {
  const t = useTranslations();
  const [editing, edit] = useState(false);
  const { mapping, source, currencies } = proposal;
  const presetName = source && presetNames.get(source);
  return (
    <section className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-base font-medium">{t("imports.mapping.heading")}</h2>
        <p className="wrap-anywhere text-muted-foreground">{file.name}</p>
      </div>
      {editing || !mapping ? (
        <ColumnEditor
          proposal={proposal}
          busy={busy}
          validate={validate}
          cancel={() => {
            cancelEdit();
            edit(false);
          }}
        />
      ) : (
        <>
          <p>
            {source === "model"
              ? t("imports.mapping.model")
              : source === "caller"
                ? t("imports.mapping.checked")
                : presetName
                  ? t("imports.mapping.preset", { name: t(presetName) })
                  : t("imports.mapping.unknownPreset")}
          </p>
          <dl className="divide-y divide-border border-y border-border">
            {columns.map((key) =>
              mapping[key] ? <Pair key={key} name={t(fields[key])} value={mapping[key]} /> : null,
            )}
            {mapping.currency_code && (
              <Pair name={t("imports.fields.code")} value={mapping.currency_code} />
            )}
            {mapping.fee && <Pair name={t("imports.fields.fee")} value={mapping.fee} />}
            {mapping.state && <Pair name={t("imports.fields.state")} value={mapping.state} />}
          </dl>
          {!currencies?.length && <p role="alert">{t("imports.mapping.noCurrencies")}</p>}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button variant="outline" onClick={() => edit(true)}>
              {t("imports.mapping.edit")}
            </Button>
            <Button onClick={proceed} disabled={!currencies?.length}>
              {t("imports.mapping.continue")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export function canCheckMapping(values: Partial<Mapping>) {
  return Boolean(
    values.date &&
    values.description &&
    (values.amount || (values.amount_out && values.amount_in)) &&
    (values.currency || /^[A-Z]{3}$/.test(values.currency_code ?? "")),
  );
}

function ColumnEditor({
  proposal: { header, mapping },
  busy,
  validate,
  cancel,
}: {
  readonly proposal: Draft["proposal"];
  readonly busy: boolean;
  readonly validate: MappingProps["validate"];
  readonly cancel: () => void;
}) {
  const t = useTranslations();
  const [values, setValues] = useState<Partial<Mapping>>(() => ({
    ...Object.fromEntries(columns.map((key) => [key, mapping?.[key]])),
    currency_code: mapping?.currency_code,
  }));
  const items = [
    { value: "", label: t("imports.unmapped") },
    ...header
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => ({ value: name, label: name })),
  ];
  function check() {
    if (!values.date || !values.description) return;
    validate({
      ...values,
      date: values.date,
      description: values.description,
      currency_code: values.currency ? undefined : values.currency_code,
    });
  }
  return (
    <>
      <p>{t("imports.mapping.help")}</p>
      {mapping?.state || mapping?.fee ? <p>{t("imports.mapping.presetOnly")}</p> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        {columns.map((key) => (
          <SelectField
            key={key}
            id={"import-" + key}
            label={t(fields[key])}
            items={items}
            value={values[key] ?? ""}
            onChange={(value) => setValues({ ...values, [key]: value || undefined })}
          />
        ))}
        {!values.currency && (
          <Field label={t("imports.fields.code")} id="import-code">
            <Input
              id="import-code"
              maxLength={3}
              value={values.currency_code ?? ""}
              onChange={(event) =>
                setValues({ ...values, currency_code: event.currentTarget.value.toUpperCase() })
              }
            />
          </Field>
        )}
      </div>
      <div className="flex items-center justify-end gap-3">
        {mapping && (
          <Button variant="outline" onClick={cancel} disabled={busy}>
            {t("imports.cancel")}
          </Button>
        )}
        <Button onClick={check} disabled={busy || !canCheckMapping(values)}>
          {t("imports.mapping.validate")}
        </Button>
      </div>
    </>
  );
}

function Pair({ name, value }: { readonly name: string; readonly value: string }) {
  return (
    <div className="grid min-h-row grid-cols-2 items-center gap-3 py-2">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="wrap-anywhere font-medium">{value}</dd>
    </div>
  );
}
