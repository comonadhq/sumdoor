import { getTranslations } from "next-intl/server";
import { Suspense } from "react";

import { AssistantInput } from "../../../../components/assistant-input";
import { RealtimeBridge } from "../../../../components/realtime-bridge";
import { CONDITIONAL_WIDGETS, resolveHomeWidgets } from "../../../../components/widgets/registry";
import { WidgetSlot } from "../../../../components/widgets/slot";
import { fetchProfile } from "../../../../trpc/server";
import { SignedInEmail } from "../signed-in-email";

export default async function HomePage() {
  const [t, profile] = await Promise.all([getTranslations(), fetchProfile()]);
  const activeWidgets = resolveHomeWidgets().filter((widget) => widget.defaultOn);

  return (
    <div className="space-y-6 pb-20 md:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight">{t("common.appTitle")}</h1>
        <div className="text-xs text-muted-foreground">
          <SignedInEmail />
        </div>
      </div>

      <AssistantInput />

      <section
        aria-label={t("shell.home.widgetsRegionAria")}
        data-slot="home-widgets-grid"
        className="grid grid-cols-1 gap-4 md:grid-cols-12"
      >
        {CONDITIONAL_WIDGETS.filter((widget) => widget.defaultOn).map((widget) => (
          <Suspense key={widget.id} fallback={null}>
            {widget.render()}
          </Suspense>
        ))}
        {activeWidgets.map((widget) => (
          <WidgetSlot key={widget.id} widget={widget} />
        ))}
      </section>

      <RealtimeBridge spaceId={profile.space.id} />
    </div>
  );
}
