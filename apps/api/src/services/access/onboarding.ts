import { spaces, users } from "@sumdoor/db";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import type { Read } from "@sumdoor/permissions/read";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { Transaction } from "../../trpc/context";
import { hasEmailedItem } from "../inbox/read-contracts";
import { accountCount } from "../ledger/read-contracts";

// Source: B09/S8, DZ-77. The order here is the order of the wizard.
const STEPS = [
  { id: "home_country", block: "B06", required: true },
  { id: "base_currency", block: "B06", required: true },
  { id: "first_data", block: "B09", required: false },
  { id: "ai_client", block: "B09", required: false },
  { id: "inbox_address", block: "B19", required: false },
] as const;

const CONNECT_COUNTRIES = z.object({
  countries: z.array(z.string()).min(1),
  defaultCountry: z.string().nullable(),
  defaultProvider: z.string().nullable(),
});

const BANK_CONNECT = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ready"), data: CONNECT_COUNTRIES }),
  z.object({
    state: z.literal("not_enabled"),
    reason: z.literal("provider_unsupported"),
    detail: z.string().optional(),
  }),
]);

export const ONBOARDING = z.object({
  state: z.literal("ready"),
  data: z.object({
    requiredComplete: z.boolean(),
    steps: z.array(
      z.object({
        id: z.enum(STEPS.map(({ id }) => id)),
        required: z.boolean(),
        state: z.enum(["done", "todo"]),
      }),
    ),
    bankConnect: BANK_CONNECT,
    checklistDismissedAt: z.iso.datetime({ offset: true }).nullable(),
  }),
});

// DZ-99: B13/S5 supplies usableConnectCountries when bank Providers land.
function bankConnect(homeCountry: string | null) {
  const disabled = { state: "not_enabled", reason: "provider_unsupported" } as const satisfies Read<
    z.output<typeof CONNECT_COUNTRIES>
  >;
  if (homeCountry === null) return disabled;
  const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "onboarding" });
  const country = new Intl.DisplayNames(SOURCE_LOCALE, { type: "region" }).of(homeCountry);
  return {
    ...disabled,
    detail: t("firstData.bankUnavailable", { country: country ?? homeCountry }),
  };
}

export type StepFacts = Record<(typeof STEPS)[number]["id"], boolean>;
export type Progress = Pick<z.output<typeof ONBOARDING>["data"], "requiredComplete" | "steps">;

export function progressOf(done: StepFacts): Progress {
  return {
    requiredComplete: STEPS.every(({ id, required }) => !required || done[id]),
    steps: STEPS.map(({ id, required }) => ({ id, required, state: done[id] ? "done" : "todo" })),
  };
}

type Owner = { readonly userId: string; readonly spaceId: string };

export async function readOnboarding(
  db: Transaction,
  { userId, spaceId }: Owner,
): Promise<z.output<typeof ONBOARDING>> {
  const [row] = await db
    .select({
      homeCountry: spaces.homeCountry,
      baseCurrency: spaces.baseCurrency,
      activeClient: sql<boolean>`private.space_has_active_client(${spaces.id})`,
      checklistDismissedAt: sql<string | null>`to_json(${users.checklistDismissedAt}) #>> '{}'`,
    })
    .from(users)
    .innerJoin(spaces, eq(spaces.ownerId, users.id))
    .where(and(eq(users.id, userId), eq(spaces.id, spaceId)));
  if (row === undefined) throw new Error("The caller has no readable Space");
  const done = {
    home_country: row.homeCountry !== null,
    base_currency: row.baseCurrency !== null,
    first_data: (await accountCount(db, spaceId)) > 0,
    ai_client: row.activeClient,
    inbox_address: await hasEmailedItem(db, spaceId),
  };
  return {
    state: "ready",
    data: {
      ...progressOf(done),
      bankConnect: bankConnect(row.homeCountry),
      checklistDismissedAt: row.checklistDismissedAt,
    },
  };
}

// DZ-77: this Portal-only display preference emits no Activity.
export async function dismissChecklist(db: Transaction, userId: string) {
  await db
    .update(users)
    .set({ checklistDismissedAt: sql`coalesce(${users.checklistDismissedAt}, now())` })
    .where(eq(users.id, userId));
}
