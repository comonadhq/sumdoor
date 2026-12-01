import type { Messages } from "@sumdoor/i18n";

declare module "next-intl" {
  interface AppConfig {
    Messages: Messages;
  }
}
