import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import { Suspense } from "react";

import { AssistantInput } from "../../../../components/assistant-input";
import { HomeGrid } from "../../../../components/home/home-grid";
import { RealtimeBridge } from "../../../../components/realtime-bridge";
import { CONDITIONAL_WIDGETS, resolveHomeWidgets } from "../../../../components/widgets/registry";
import { WidgetSlot } from "../../../../components/widgets/slot";
import { parseHomeLayout } from "../../../../lib/home-layout";
import { fetchProfile } from "../../../../trpc/server";
import { SignedInEmail } from "../signed-in-email";

export default async function HomePage() {
  const [t, profile] = await Promise.all([getTranslations(), fetchProfile()]);
  const widgets = resolveHomeWidgets();
  const initial = parseHomeLayout((await cookies()).toString(), widgets);
  const cards = widgets.map((widget) => {
    const item = initial.find((row) => row.id === widget.id);
    return {
      id: widget.id,
      title: t(widget.titleKey),
      defaultSpan: widget.defaultSpan,
      defaultOn: widget.defaultOn,
      slot: (
        <WidgetSlot
          widget={widget}
          span={item?.span}
          period={item?.period}
          hidden={!item || item.hidden}
        />
      ),
    };
  });

  return (
    <div className="space-y-6 pb-20 md:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight">{t("common.appTitle")}</h1>
        <div className="text-xs text-muted-foreground">
          <SignedInEmail />
        </div>
      </div>

      <AssistantInput />

      <HomeGrid key={profile.space.id} initial={initial} cards={cards}>
        {CONDITIONAL_WIDGETS.filter((widget) => widget.defaultOn).map((widget) => (
          <Suspense key={widget.id} fallback={null}>
            {widget.render()}
          </Suspense>
        ))}
      </HomeGrid>

      <RealtimeBridge spaceId={profile.space.id} />
    </div>
  );
}
