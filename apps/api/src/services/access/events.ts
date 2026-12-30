import {
  LANE_C_ACTIVITY_TYPES,
  SPINE_ACTIVITY_TYPES,
  type SpineActivityType,
} from "@sumdoor/db/vocabularies";

import { type EventRegistration, registerActivityEvents } from "../notifications/events";

/* ═══ Spine (stack lane ops) — Access · Agentic (ADR 0019 D1) ════════════════════════════════ */

/** Access and Agentic domain events registered in the in-process activity handler registry (ADR 0019 D1). */
export const ACCESS_SPINE_EVENT_REGISTRATIONS = [
  {
    event: "space.onboarded",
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
    activities: [
      { type: "api_key_created", band: "notify", priority: 2 },
      { type: "api_key_created", band: "audit", priority: 4 },
    ],
  },
  {
    event: "api_key.revoked",
    activities: [{ type: "api_key_revoked", band: "audit", priority: 4 }],
  },
  {
    event: "oauth.client_authorised",
    activities: [
      { type: "oauth_client_authorised", band: "notify", priority: 2 },
      { type: "oauth_client_authorised", band: "audit", priority: 4 },
    ],
  },
  {
    event: "oauth.token_revoked",
    activities: [{ type: "oauth_token_revoked", band: "audit", priority: 4 }],
  },
] as const satisfies readonly EventRegistration<SpineActivityType>[];

registerActivityEvents(SPINE_ACTIVITY_TYPES, ACCESS_SPINE_EVENT_REGISTRATIONS);

registerActivityEvents(LANE_C_ACTIVITY_TYPES, [
  {
    event: "api_key.tools_updated",
    includeCorrelationIdInKey: true,
    activities: [{ type: "api_key_tools_updated", band: "audit", priority: 4 }],
  },
]);
