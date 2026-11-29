import { createActivityRegistry } from "./registry";

const TUPLE = ["alpha_done", "beta_warned"] as const;
const registry = createActivityRegistry();

registry.register(TUPLE, [
  {
    event: "alpha.done",
    activities: [
      { type: "alpha_done", band: "audit", priority: 4 },
      { type: "beta_warned", band: "notify", priority: 2 },
    ],
  },
]);

registry.register(TUPLE, [
  {
    event: "alpha.bad_type",
    activities: [
      // @ts-expect-error activity type must belong to the supplied lane tuple
      { type: "unlisted_type", band: "audit", priority: 4 },
    ],
  },
]);

registry.register(TUPLE, [
  {
    event: "alpha.bad_notify_priority",
    activities: [
      // @ts-expect-error notify priority must be 1, 2 or 3
      { type: "beta_warned", band: "notify", priority: 4 },
    ],
  },
]);

registry.register(TUPLE, [
  {
    event: "alpha.bad_audit_priority",
    activities: [
      // @ts-expect-error audit priority must be 4..10
      { type: "alpha_done", band: "audit", priority: 3 },
    ],
  },
]);
