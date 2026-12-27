import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { defaultActivityRegistry, type RegisteredEvent } from "../notifications/registry";
import { ACCESS_SPINE_EVENT_REGISTRATIONS } from "./events";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");
const EVENTS_DOC = join(REPO_ROOT, "docs/product/domain/events.md");

const EXPECTED: readonly RegisteredEvent[] = [
  {
    event: "space.onboarded",
    includeCorrelationIdInKey: false,
    activities: [{ type: "space_onboarded", band: "audit", priority: 4 }],
  },
  {
    event: "profile.home_country_changed",
    includeCorrelationIdInKey: true,
    activities: [{ type: "home_country_changed", band: "audit", priority: 4 }],
  },
  {
    event: "profile.base_currency_changed",
    includeCorrelationIdInKey: true,
    activities: [
      { type: "base_currency_changed", band: "notify", priority: 2 },
      { type: "base_currency_changed", band: "audit", priority: 4 },
    ],
  },
  {
    event: "profile.updated",
    includeCorrelationIdInKey: true,
    activities: [{ type: "profile_updated", band: "audit", priority: 4 }],
  },
  {
    event: "api_key.created",
    includeCorrelationIdInKey: false,
    activities: [
      { type: "api_key_created", band: "notify", priority: 2 },
      { type: "api_key_created", band: "audit", priority: 4 },
    ],
  },
  {
    event: "api_key.revoked",
    includeCorrelationIdInKey: false,
    activities: [{ type: "api_key_revoked", band: "audit", priority: 4 }],
  },
  {
    event: "oauth.client_authorised",
    includeCorrelationIdInKey: false,
    activities: [
      { type: "oauth_client_authorised", band: "notify", priority: 2 },
      { type: "oauth_client_authorised", band: "audit", priority: 4 },
    ],
  },
  {
    event: "oauth.token_revoked",
    includeCorrelationIdInKey: false,
    activities: [{ type: "oauth_token_revoked", band: "audit", priority: 4 }],
  },
];

describe("apps/api/src/services/access/events.ts", () => {
  test("[control:T27-ACCESS-EVENTS] registers every Access and Agentic event with its bands, priorities and key rule", () => {
    expect(
      ACCESS_SPINE_EVENT_REGISTRATIONS.map(({ event }) => defaultActivityRegistry.get(event)),
    ).toEqual([...EXPECTED]);
  });

  test.each([...EXPECTED])("domain/events.md catalogues $event and its Activity types", (entry) => {
    const catalogue = readFileSync(EVENTS_DOC, "utf8");
    const named = [entry.event, ...entry.activities.map(({ type }) => type)];
    expect(named.filter((name) => !catalogue.includes(`\`${name}\``))).toEqual([]);
  });
});
