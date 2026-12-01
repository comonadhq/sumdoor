"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { useTranslations } from "next-intl";

export function AssistantInput() {
  const t = useTranslations("shell.home");

  return (
    <section
      aria-label={t("assistantHeading")}
      data-slot="assistant-input"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 px-4 py-3 backdrop-blur-xs md:static md:inset-auto md:z-auto md:border-0 md:bg-transparent md:p-0 md:backdrop-blur-none"
    >
      <form
        onSubmit={(event) => event.preventDefault()}
        className="mx-auto flex w-full max-w-6xl items-center gap-2 rounded-md border border-border bg-card p-2"
      >
        <Label htmlFor="assistant-home-input" className="sr-only">
          {t("assistantHeading")}
        </Label>
        <Input
          id="assistant-home-input"
          type="text"
          disabled
          value=""
          placeholder={t("assistantPlaceholder")}
          className="border-0 bg-transparent shadow-none focus-visible:ring-0"
        />
        <Button type="submit" size="sm" disabled>
          {t("assistantSendAria")}
        </Button>
      </form>
    </section>
  );
}
