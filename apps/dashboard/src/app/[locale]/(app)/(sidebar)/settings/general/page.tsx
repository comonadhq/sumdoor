import { getLocale } from "next-intl/server";

import { RealtimeBridge } from "../../../../../../components/realtime-bridge";
import { SettingsGeneralForm } from "../../../../../../components/settings/general-form";
import {
  formatCountryOptions,
  formatCurrencyOptions,
} from "../../../../../../lib/onboarding/country-suggestions";
import { fetchProfile, fetchProfileOptions, HydrateClient } from "../../../../../../trpc/server";

export default async function SettingsGeneralPage() {
  const [copyLocale, profile, options] = await Promise.all([
    getLocale(),
    fetchProfile(),
    fetchProfileOptions(),
  ]);

  return (
    <HydrateClient>
      <SettingsGeneralForm
        countries={formatCountryOptions(options.countries, copyLocale)}
        currencies={formatCurrencyOptions(options.currencies, copyLocale)}
      />
      <RealtimeBridge spaceId={profile.space.id} />
    </HydrateClient>
  );
}
