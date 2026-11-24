import type { Messages } from "@nech/i18n";

declare module "next-intl" {
  interface AppConfig {
    Messages: Messages;
  }
}
