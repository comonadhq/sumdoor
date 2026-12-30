import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { LANE_B_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";

import "../../emission";
import { defaultActivityRegistry, type RegisteredEvent } from "../../notifications/registry";
import { ENRICHMENT_LANE_B_EVENT_REGISTRATIONS } from "../events";

const EVENTS_DOC = join(
  resolve(import.meta.dir, "../../../../../.."),
  "docs/product/domain/events.md",
);

describe("apps/api/src/services/enrichment/events.ts", () => {
  test("registers the three Category events with the request in their key", () => {
    const registered = (event: string, type: string): RegisteredEvent => ({
      event,
      includeCorrelationIdInKey: true,
      activities: [{ type, band: "audit", priority: 4 }],
    });
    expect(
      ENRICHMENT_LANE_B_EVENT_REGISTRATIONS.map(({ event }) => defaultActivityRegistry.get(event)),
    ).toEqual([
      registered("category.created", "category_created"),
      registered("category.updated", "category_updated"),
      registered("category.deleted", "category_deleted"),
    ]);
  });

  test("domain/events.md holds one row for each, with its Activity type", () => {
    const lines = readFileSync(EVENTS_DOC, "utf8").split("\n");
    for (const type of LANE_B_ACTIVITY_TYPES) {
      const event = type.replace("_", ".");
      const rows = lines.filter((line) => line.startsWith(`| \`${event}\` |`));
      expect(rows).toHaveLength(1);
      const activity = defaultActivityRegistry.get(event)?.activities.find((a) => a.type === type);
      if (!activity) throw new Error(`No Activity for ${event}`);
      const detail = event.startsWith("category.") ? ";" : "";
      expect(rows[0]).toContain(`\`${type}\` (${activity.band} · ${activity.priority}${detail}`);
    }
  });
});

import { ENRICHMENT_LANE_A_EVENT_REGISTRATIONS } from "../events";

test("Rule audits have stable keys except for distinct edits", () => {
  expect(ENRICHMENT_LANE_A_EVENT_REGISTRATIONS.map((row) => row.event)).toEqual([
    "rule.created",
    "rule.updated",
    "rule.apply_requested",
    "rule.applied",
    "rule.deleted",
    "rule.restored",
  ]);
  for (const { event } of ENRICHMENT_LANE_A_EVENT_REGISTRATIONS) {
    expect(defaultActivityRegistry.get(event)).toEqual({
      event,
      includeCorrelationIdInKey: ["rule.updated", "rule.deleted", "rule.restored"].includes(event),
      activities: [{ type: event.replace(".", "_"), band: "audit", priority: 4 }],
    });
  }
  expect(defaultActivityRegistry.consumersFor("transaction.posted").map((c) => c.id)).not.toContain(
    "rules.apply",
  );
});

test("Enrichment checks restored Transactions after a canonical move", () => {
  expect(defaultActivityRegistry.consumersFor("transaction.canonical_moved")).toContainEqual(
    expect.objectContaining({ id: "merchants.apply_merge", kind: "inline" }),
  );
});
