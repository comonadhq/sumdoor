"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Kbd } from "@sumdoor/ui/components/kbd";
import { useTranslations } from "next-intl";

import type { CommandPageProps } from "../search/registry";
import { TRANSACTION_HELP_SHORTCUTS } from "./shortcuts";

export default function ShortcutsHelp({ onBack }: CommandPageProps) {
  const t = useTranslations();
  return (
    <section aria-labelledby="shortcuts-title" className="p-4 text-sm">
      <h2 id="shortcuts-title" className="font-medium">
        {t("ledger.transactions.shortcuts.footerAria")}
      </h2>
      <dl className="my-3 divide-y divide-border">
        <div className="flex items-center justify-between py-2">
          <dt>{t("ledger.transactions.shortcuts.command")}</dt>
          <dd>
            <Kbd label={t("ledger.transactions.shortcuts.commandKey")}>⌘K</Kbd>
          </dd>
        </div>
        {TRANSACTION_HELP_SHORTCUTS.map(({ id, key, descriptionKey, keyLabelKey }) => (
          <div key={id} className="flex items-center justify-between py-2">
            <dt>{t(descriptionKey)}</dt>
            <dd>
              <Kbd label={t(keyLabelKey)}>{key}</Kbd>
            </dd>
          </div>
        ))}
      </dl>
      <Button type="button" variant="outline" size="sm" onClick={onBack}>
        {t("ledger.transactions.shortcuts.back")}
      </Button>
    </section>
  );
}
