export const DISPLAY_OPT_OUT = "sumdoor_display_prefs_opt_out";

export function displayPreferencesOptedOut(cookies: string) {
  return cookies.split(";").some((pair) => pair.trim() === DISPLAY_OPT_OUT + "=1");
}
