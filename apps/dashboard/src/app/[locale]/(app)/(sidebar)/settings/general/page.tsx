import { getLocale } from "next-intl/server";

import { SettingsGeneralForm } from "../../../../../../components/settings/general-form";
import {
  formatCountryOptions,
  formatCurrencyOptions,
} from "../../../../../../lib/onboarding/country-suggestions";
import { fetchProfile, fetchProfileOptions } from "../../../../../../trpc/server";

export default async function SettingsGeneralPage() {
  const [copyLocale, profile, options] = await Promise.all([
    getLocale(),
    fetchProfile(),
    fetchProfileOptions(),
  ]);

  return (
    <SettingsGeneralForm
      initialFullName={profile.fullName}
      initialCountry={profile.space.homeCountry}
      initialLocale={profile.locale}
      initialTimezone={profile.timezone}
      initialBaseCurrency={profile.space.baseCurrency}
      countries={formatCountryOptions(options.countries, copyLocale)}
      currencies={formatCurrencyOptions(options.currencies, copyLocale)}
    />
  );
}
