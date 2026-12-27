"use client";

import { READ_REASON_MESSAGE_KEYS, SOURCE_LOCALE } from "@sumdoor/i18n";
import owner from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };
import { BandBarChart } from "@sumdoor/ui/charts/chart-shell";
import type { ChartDatum } from "@sumdoor/ui/charts/data-table-twin";
import { Amount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@sumdoor/ui/components/radio-group";
import { ReadValue } from "@sumdoor/ui/components/read";
import { Switch } from "@sumdoor/ui/components/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@sumdoor/ui/components/tabs";
import type { Read, Reason } from "@sumdoor/ui/read";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { FlowTypeChip } from "../categories/flow-type-chip";
import { FLOW_TYPES } from "../categories/messages";

const signedAmount = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

const READ_WORDS = {
  loading: "Loading value",
  updating: "Updating",
  partial: "Partial",
  notAvailable: "Not available",
  error: "Error",
  retry: "Retry",
};

const READ_STATES: readonly { readonly title: string; readonly read: Read<number> }[] = [
  { title: "Loading", read: { state: "loading" } },
  { title: "Updating", read: { state: "updating", value: 145000 } },
  {
    title: "Partial",
    read: {
      state: "partial",
      value: 98000,
      reason: "needs_reauth",
      detail: "2 of 5 accounts synced",
    },
  },
  {
    title: "Not available",
    read: {
      state: "not_available",
      reason: "missing_rate",
      detail: "No FX rate published for 2026-10-01",
    },
  },
  { title: "Empty", read: { state: "empty" } },
  { title: "Error", read: { state: "error", requestId: "req_01JSUMDOOR42" } },
  { title: "Ready", read: { state: "ready", value: 245000 } },
];

const CHART_SERIES: readonly ChartDatum[] = [
  {
    id: "income",
    date: "2026-10-01",
    name: "Income",
    amountMinor: 420000,
    currency: owner.currency,
    basis: "accrual",
    source: "Synthetic gallery fixture",
  },
  {
    id: "essential",
    date: "2026-10-01",
    name: "Essential",
    amountMinor: 165000,
    currency: owner.currency,
    basis: "accrual",
    source: "Synthetic gallery fixture",
  },
  {
    id: "discretionary",
    date: "2026-10-01",
    name: "Discretionary",
    amountMinor: 78000,
    currency: owner.currency,
    basis: "accrual",
    source: "Synthetic gallery fixture",
  },
  {
    id: "fees",
    date: "2026-10-01",
    name: "Fees",
    amountMinor: 12500,
    currency: owner.currency,
    basis: "accrual",
    source: "Synthetic gallery fixture",
  },
  {
    id: "savings",
    date: "2026-10-01",
    name: "Savings",
    amountMinor: 112000,
    currency: owner.currency,
    basis: "accrual",
    source: "Synthetic gallery fixture",
  },
  {
    id: "kept",
    date: "2026-10-01",
    name: "Kept",
    amountMinor: 52500,
    currency: owner.currency,
    basis: "accrual",
    source: "Synthetic gallery fixture",
  },
];

export function GalleryInteractiveSections() {
  const t = useTranslations();
  const [retries, setRetries] = useState(0);
  const [checked, setChecked] = useState(true);
  const [switched, setSwitched] = useState(true);
  const [basis, setBasis] = useState("accrual");
  const readLabels = {
    ...READ_WORDS,
    notEnabled: t("status.notEnabled"),
    reason: (reason: Reason) => t(READ_REASON_MESSAGE_KEYS[reason]),
  };

  return (
    <div className="space-y-10">
      <section aria-labelledby="gallery-states-heading" className="space-y-4">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="gallery-states-heading" className="text-base font-medium">
            Read state matrix
          </h2>
          <span className="font-mono text-xs text-muted-foreground">
            Retries triggered: {retries}
          </span>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {READ_STATES.map(({ title, read }) => (
            <div key={title} className="space-y-3 rounded-md border border-border bg-card p-4">
              <div className="text-xs font-medium text-muted-foreground">{title}</div>
              <ReadValue
                read={read}
                labels={readLabels}
                onRetry={() => setRetries((count) => count + 1)}
                empty={
                  <EmptyState
                    variant="none_yet"
                    title="No rows yet"
                    action={
                      <Button type="button" variant="outline" size="sm">
                        Import CSV
                      </Button>
                    }
                  />
                }
                renderValue={(value) => (
                  <Amount
                    amountMinor={value}
                    currency={owner.currency}
                    locale={SOURCE_LOCALE}
                    signedLabel={signedAmount}
                  />
                )}
              />
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="gallery-flow-types-heading" className="space-y-4">
        <h2 id="gallery-flow-types-heading" className="text-base font-medium">
          Flow type chips
        </h2>
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card p-4">
          {FLOW_TYPES.map((flowType) => (
            <FlowTypeChip key={flowType} flowType={flowType} />
          ))}
        </div>
      </section>

      <section aria-labelledby="gallery-controls-heading" className="space-y-4">
        <h2 id="gallery-controls-heading" className="text-base font-medium">
          Base controls
        </h2>
        <div className="grid gap-6 rounded-md border border-border bg-card p-4 md:grid-cols-2">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button">Primary action</Button>
              <Button type="button" variant="outline">
                Outline
              </Button>
              <Button type="button" variant="ghost">
                Ghost
              </Button>
              <Button type="button" variant="destructive">
                Delete
              </Button>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gallery-account-name">Account name</Label>
              <Input
                id="gallery-account-name"
                defaultValue="Current account"
                placeholder="Enter account name"
              />
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="gallery-reconciled"
                  checked={checked}
                  onCheckedChange={(value) => setChecked(value === true)}
                />
                <Label htmlFor="gallery-reconciled">Reconciled (4px corners)</Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch id="gallery-mask-mode" checked={switched} onCheckedChange={setSwitched} />
                <Label htmlFor="gallery-mask-mode">Private mode</Label>
              </div>
            </div>

            <RadioGroup
              value={basis}
              onValueChange={(value) => {
                if (value !== null) setBasis(value);
              }}
              aria-label="Accounting basis"
              className="flex flex-wrap items-center gap-6"
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem id="basis-accrual" value="accrual" />
                <Label htmlFor="basis-accrual">Accrual basis</Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem id="basis-cash" value="cash" />
                <Label htmlFor="basis-cash">Cash basis</Label>
              </div>
            </RadioGroup>

            <Tabs defaultValue="overview">
              <TabsList>
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="rules">Rules</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="pt-2 text-xs text-muted-foreground">
                Underline tabs with no fill and a 2px foreground bar.
              </TabsContent>
              <TabsContent value="rules" className="pt-2 text-xs text-muted-foreground">
                Keyboard focus uses the ink ring with 2px offset.
              </TabsContent>
            </Tabs>
          </div>
        </div>
      </section>

      <section aria-labelledby="gallery-chart-heading" className="space-y-4">
        <h2 id="gallery-chart-heading" className="text-base font-medium">
          Chart shell and DataTableTwin
        </h2>
        <BandBarChart
          series={CHART_SERIES}
          summary={`Monthly cash allocation across six bands in ${owner.currency.code}`}
          locale={SOURCE_LOCALE}
          signedLabel={signedAmount}
        />
      </section>
    </div>
  );
}
