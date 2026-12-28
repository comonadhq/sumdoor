import type { Database } from "@sumdoor/db";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { Hono } from "hono";
import { html } from "hono/html";

import { ADDRESS_CALLS_PER_WINDOW, addressRateLimit, RATE_WINDOW_MS } from "../api/rate-limit";
import { asService } from "../api/roles";
import {
  applyEmailAction,
  type EmailAction,
  verifySubscription,
} from "../services/notifications/unsubscribe";

function confirmation(action?: EmailAction) {
  const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "notifications" });
  const title = t("preferences.title");
  const message =
    action === "undo"
      ? t("preferences.restored")
      : action === "unsubscribe"
        ? t("preferences.disabled")
        : t("preferences.confirm");
  return html`<!doctype html>
    <html lang="${SOURCE_LOCALE}">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
      </head>
      <body>
        <main>
          <h1>${title}</h1>
          <p>${message}</p>
          <form method="post">
            <button name="List-Unsubscribe" value="One-Click">${t("email.optOut")}</button>
            <button name="action" value="undo">${t("preferences.undo")}</button>
          </form>
        </main>
      </body>
    </html>`;
}

export function emailUnsubscribe(database: Database, secret: string | undefined) {
  const limit = addressRateLimit({
    limit: ADDRESS_CALLS_PER_WINDOW,
    windowMs: RATE_WINDOW_MS,
    now: () => Date.now(),
  });
  return new Hono().on(["GET", "POST"], "/email/unsubscribe", limit, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    const signed = verifySubscription(secret, c.req.query("t") ?? "");
    if (!signed) return c.body(null, 400);
    if (c.req.method === "GET") return c.html(confirmation());
    const data = await c.req.raw.formData().catch(() => null);
    if (!data || [...data.keys()].length !== 1) return c.body(null, 400);
    const action =
      data.get("action") === "undo"
        ? "undo"
        : data.get("List-Unsubscribe") === "One-Click"
          ? "unsubscribe"
          : null;
    if (!action) return c.body(null, 400);
    await asService(database, "read write", (db) => applyEmailAction(db, signed, action));
    return c.html(confirmation(action));
  });
}
