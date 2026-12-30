import { parseAsStringLiteral } from "nuqs/server";

export const NOTIFICATION_PARAMS = {
  view: parseAsStringLiteral(["all", "unread"] as const).withDefault("all"),
};
