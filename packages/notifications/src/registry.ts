import type { MessageKey } from "@sumdoor/i18n";
import type { Scope } from "@sumdoor/permissions/scopes";

export type NotificationDefinition = {
  readonly type: string;
  readonly event: string;
  readonly priority: 1 | 2 | 3;
  readonly asynchronous?: boolean;
  readonly inAppOnly?: boolean;
  readonly class: "service" | "security" | "legal";
  readonly email: "on" | "off" | "locked_on" | "never";
  readonly push: "on" | "off" | "never";
  readonly combine: {
    readonly key: (payload: Readonly<Record<string, unknown>>) => string;
    readonly wait: number;
  } | null;
  readonly digestSlot: string | null;
  readonly copyKey: {
    readonly title: MessageKey;
    readonly body: MessageKey;
    readonly action: MessageKey;
    readonly subject?: MessageKey;
    readonly preview?: MessageKey;
  };
  readonly entityScope: Scope;
  readonly stillRelevant?: (facts: Readonly<Record<string, unknown>>) => boolean;
};

export function notificationMatrix(
  rows: readonly NotificationDefinition[],
): ReadonlyMap<string, NotificationDefinition> {
  const byType = new Map<string, NotificationDefinition>();
  for (const row of rows) {
    if (byType.has(row.type)) throw new Error(`duplicate notification: ${row.type}`);
    if ((row.class !== "service") !== (row.email === "locked_on"))
      throw new Error(`invalid lock: ${row.type}`);
    if (row.class === "legal" && (row.combine !== null || row.push !== "off" || row.priority !== 1))
      throw new Error(`invalid legal notice: ${row.type}`);
    if (row.email !== "never" && (!row.copyKey.subject || !row.copyKey.preview))
      throw new Error(`missing email copy: ${row.type}`);
    byType.set(row.type, row);
  }
  return byType;
}

export function requireDefinition(type: string): NotificationDefinition {
  const row = NOTIFICATION_DEFINITIONS.get(type);
  if (!row) throw new Error(`missing notification definition: ${type}`);
  return row;
}

const dueNotice = {
  priority: 2,
  class: "service",
  email: "on",
  push: "on",
  digestSlot: null,
  entityScope: "recurring.read",
  combine: {
    key: ({ dueDate }) => {
      if (typeof dueDate !== "string") throw new Error("Missing due date");
      return `bills:${dueDate}`;
    },
    wait: 10,
  },
  stillRelevant: ({ status, dueDate, expectedDate }) =>
    status === "expected" && typeof dueDate === "string" && expectedDate === dueDate,
} satisfies Omit<NotificationDefinition, "type" | "event" | "copyKey">;

export const NOTIFICATION_DEFINITIONS = notificationMatrix([
  {
    type: "bill_due",
    event: "bill.due_soon",
    ...dueNotice,
    copyKey: {
      action: "recurring.billDue.action",
      body: "recurring.billDue.body",
      preview: "recurring.billDue.preview",
      subject: "recurring.billDue.subject",
      title: "recurring.billDue.title",
    },
  },
  {
    type: "invoice_due",
    event: "bill.due_soon",
    ...dueNotice,
    copyKey: {
      action: "recurring.invoiceDue.action",
      body: "recurring.invoiceDue.body",
      preview: "recurring.invoiceDue.preview",
      subject: "recurring.invoiceDue.subject",
      title: "recurring.invoiceDue.title",
    },
  },
  {
    type: "series_amount_changed",
    event: "series.amount_changed",
    priority: 3,
    class: "service",
    email: "off",
    push: "off",
    combine: null,
    digestSlot: "changes",
    entityScope: "recurring.read",
    copyKey: {
      action: "recurring.amountChanged.action",
      body: "recurring.amountChanged.body",
      preview: "recurring.amountChanged.preview",
      subject: "recurring.amountChanged.subject",
      title: "recurring.amountChanged.title",
    },
  },
  {
    type: "series_account_changed",
    event: "series.account_changed",
    priority: 3,
    class: "service",
    email: "off",
    push: "off",
    combine: null,
    digestSlot: null,
    entityScope: "recurring.read",
    copyKey: {
      action: "recurring.accountChanged.action",
      body: "recurring.accountChanged.body",
      preview: "recurring.accountChanged.preview",
      subject: "recurring.accountChanged.subject",
      title: "recurring.accountChanged.title",
    },
  },
  {
    type: "series_missed",
    event: "series.missed",
    priority: 3,
    class: "service",
    email: "on",
    push: "off",
    combine: null,
    digestSlot: null,
    entityScope: "recurring.read",
    copyKey: {
      action: "recurring.missed.action",
      body: "recurring.missed.body",
      preview: "recurring.missed.preview",
      subject: "recurring.missed.subject",
      title: "recurring.missed.title",
    },
  },

  {
    type: "base_currency_changed",
    event: "profile.base_currency_changed",
    priority: 2,
    class: "service",
    email: "never",
    push: "never",
    combine: null,
    digestSlot: null,
    entityScope: "profile.read",
    copyKey: {
      title: "settings.notice.baseCurrencyChanged.title",
      body: "settings.notice.baseCurrencyChanged.body",
      action: "settings.notice.baseCurrencyChanged.action",
    },
  },
  {
    type: "api_key_created",
    event: "api_key.created",
    priority: 2,
    class: "security",
    email: "locked_on",
    push: "off",
    combine: null,
    digestSlot: null,
    entityScope: "profile.read",
    copyKey: {
      title: "settings.notice.apiKeyCreated.title",
      body: "settings.notice.apiKeyCreated.body",
      action: "settings.notice.apiKeyCreated.action",
      subject: "settings.notice.apiKeyCreated.subject",
      preview: "settings.notice.apiKeyCreated.preview",
    },
  },
  {
    type: "oauth_client_authorised",
    event: "oauth.client_authorised",
    priority: 2,
    class: "security",
    email: "locked_on",
    push: "off",
    combine: null,
    digestSlot: null,
    entityScope: "profile.read",
    copyKey: {
      title: "settings.notice.oauthClientAuthorised.title",
      body: "settings.notice.oauthClientAuthorised.body",
      action: "settings.notice.oauthClientAuthorised.action",
      subject: "settings.notice.oauthClientAuthorised.subject",
      preview: "settings.notice.oauthClientAuthorised.preview",
    },
  },
  {
    type: "export_completed",
    asynchronous: true,
    event: "export.completed",
    priority: 2,
    class: "service",
    email: "on",
    push: "off",
    combine: null,
    digestSlot: null,
    entityScope: "transactions.read",
    copyKey: {
      title: "export.notice.completed.title",
      body: "export.notice.completed.body",
      action: "export.notice.completed.action",
      subject: "export.notice.completed.subject",
      preview: "export.notice.completed.preview",
    },
  },
  {
    type: "base_currency_recomputed",
    asynchronous: true,
    event: "base_currency.recomputed",
    priority: 2,
    class: "service",
    email: "off",
    push: "off",
    combine: null,
    digestSlot: null,
    entityScope: "profile.read",
    copyKey: {
      title: "fx.notice.baseCurrencyRecomputed.title",
      body: "fx.notice.baseCurrencyRecomputed.body",
      action: "fx.notice.baseCurrencyRecomputed.action",
      subject: "fx.notice.baseCurrencyRecomputed.subject",
      preview: "fx.notice.baseCurrencyRecomputed.preview",
    },
  },
  {
    type: "duplicate_found",
    event: "duplicate.found",
    priority: 3,
    class: "service",
    email: "off",
    push: "off",
    inAppOnly: true,
    combine: { key: () => "duplicate_found", wait: 24 * 60 },
    digestSlot: null,
    entityScope: "transactions.read",
    copyKey: {
      title: "notifications.duplicates.title",
      body: "notifications.duplicates.body",
      action: "notifications.duplicates.action",
      subject: "notifications.duplicates.subject",
      preview: "notifications.duplicates.preview",
    },
  },
  {
    type: "transaction_needs_review",
    event: "transaction.needs_review",
    priority: 3,
    class: "service",
    email: "off",
    push: "off",
    inAppOnly: true,
    combine: { key: () => "transaction_needs_review", wait: 24 * 60 },
    digestSlot: null,
    entityScope: "transactions.read",
    copyKey: {
      title: "notifications.review.title",
      body: "notifications.review.body",
      action: "notifications.review.action",
      subject: "notifications.review.subject",
      preview: "notifications.review.preview",
    },
  },
  {
    type: "import_completed",
    asynchronous: true,
    event: "import.completed",
    priority: 3,
    class: "service",
    email: "never",
    push: "never",
    combine: null,
    digestSlot: null,
    entityScope: "transactions.read",
    copyKey: {
      title: "imports.notice.completed.title",
      body: "imports.notice.completed.body",
      action: "imports.notice.completed.action",
    },
  },
  {
    type: "merchant_approved",
    asynchronous: true,
    event: "merchant.approved",
    priority: 3,
    class: "service",
    email: "never",
    push: "never",
    combine: null,
    digestSlot: null,
    entityScope: "merchants.read",
    copyKey: {
      title: "ui.merchants.notice.approved.title",
      body: "ui.merchants.notice.approved.body",
      action: "ui.merchants.notice.approved.action",
    },
  },
  {
    type: "merchant_rejected",
    asynchronous: true,
    event: "merchant.rejected",
    priority: 3,
    class: "service",
    email: "never",
    push: "never",
    combine: null,
    digestSlot: null,
    entityScope: "merchants.read",
    copyKey: {
      title: "ui.merchants.notice.rejected.title",
      body: "ui.merchants.notice.rejected.body",
      action: "ui.merchants.notice.rejected.action",
    },
  },
  {
    type: "inbox_address_rotated",
    event: "inbox.address_rotated",
    priority: 2,
    class: "security",
    email: "locked_on",
    push: "off",
    combine: null,
    digestSlot: null,
    entityScope: "inbox.read",
    copyKey: {
      title: "inbox.notice.rotated.title",
      body: "inbox.notice.rotated.body",
      action: "inbox.notice.rotated.action",
      subject: "inbox.notice.rotated.subject",
      preview: "inbox.notice.rotated.preview",
    },
  },
  {
    type: "receipt_match_suggested",
    event: "receipt.match_suggested",
    priority: 3,
    class: "service",
    email: "off",
    push: "off",
    combine: { key: () => "receipt_match_suggested", wait: 24 * 60 },
    digestSlot: null,
    entityScope: "inbox.read",
    copyKey: {
      title: "inbox.notice.suggested.title",
      body: "inbox.notice.suggested.body",
      action: "inbox.notice.suggested.action",
      subject: "inbox.notice.suggested.subject",
      preview: "inbox.notice.suggested.preview",
    },
  },
  {
    type: "receipt_matched",
    event: "receipt.match_confirmed",
    priority: 3,
    class: "service",
    email: "never",
    push: "never",
    combine: null,
    digestSlot: null,
    entityScope: "inbox.read",
    copyKey: {
      title: "inbox.notice.matched.title",
      body: "inbox.notice.matched.body",
      action: "inbox.notice.matched.action",
    },
  },
]);
