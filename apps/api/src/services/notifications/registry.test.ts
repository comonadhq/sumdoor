import { describe, expect, test } from "bun:test";

import { createActivityRegistry } from "./registry";

const FIXTURE_TYPES = ["fixture_created", "fixture_deleted", "fixture_warned"] as const;

describe("activity handler registry", () => {
  test("registers single-band and dual-band events against the supplied tuple", () => {
    const registry = createActivityRegistry();
    registry.register(FIXTURE_TYPES, [
      {
        event: "fixture.created",
        activities: [{ type: "fixture_created", band: "audit", priority: 4 }],
      },
      {
        event: "fixture.deleted",
        includeCorrelationIdInKey: true,
        activities: [
          { type: "fixture_deleted", band: "notify", priority: 2 },
          { type: "fixture_deleted", band: "audit", priority: 5 },
        ],
      },
    ]);

    expect(registry.has("fixture.created")).toBe(true);
    expect(registry.get("fixture.created")).toEqual({
      event: "fixture.created",
      includeCorrelationIdInKey: false,
      activities: [{ type: "fixture_created", band: "audit", priority: 4 }],
    });
    expect(registry.get("fixture.deleted")).toEqual({
      event: "fixture.deleted",
      includeCorrelationIdInKey: true,
      activities: [
        { type: "fixture_deleted", band: "notify", priority: 2 },
        { type: "fixture_deleted", band: "audit", priority: 5 },
      ],
    });
    expect(registry.list().length).toBe(2);
    expect(registry.unregister("fixture.created")).toBe(true);
    expect(registry.has("fixture.created")).toBe(false);
  });

  test("rejects duplicate event registration atomically without mutating state", () => {
    const registry = createActivityRegistry();
    registry.register(FIXTURE_TYPES, [
      {
        event: "fixture.created",
        activities: [{ type: "fixture_created", band: "audit", priority: 4 }],
      },
    ]);

    expect(() =>
      registry.register(FIXTURE_TYPES, [
        {
          event: "fixture.warned",
          activities: [{ type: "fixture_warned", band: "notify", priority: 3 }],
        },
        {
          event: "fixture.created",
          activities: [{ type: "fixture_created", band: "audit", priority: 4 }],
        },
      ]),
    ).toThrow('event "fixture.created" is already registered');

    expect(registry.has("fixture.warned")).toBe(false);
  });

  test("rejects blank event names and duplicate band/type pairs on one event", () => {
    const registry = createActivityRegistry();
    expect(() =>
      registry.register(FIXTURE_TYPES, [
        {
          event: "  ",
          activities: [{ type: "fixture_created", band: "audit", priority: 4 }],
        },
      ]),
    ).toThrow("must be non-empty and trimmed");

    expect(() =>
      registry.register(FIXTURE_TYPES, [
        {
          event: "fixture.dup_spec",
          activities: [
            { type: "fixture_warned", band: "notify", priority: 1 },
            { type: "fixture_warned", band: "notify", priority: 2 },
          ],
        },
      ]),
    ).toThrow('declares duplicate notify activity "fixture_warned"');

    const untrimmedTypes = ["   ", " fixture_created "] as const;
    expect(() =>
      registry.register(untrimmedTypes, [
        {
          event: "fixture.blank_type",
          activities: [{ type: "   ", band: "audit", priority: 4 }],
        },
      ]),
    ).toThrow("must be non-empty and trimmed");

    expect(() =>
      registry.register(untrimmedTypes, [
        {
          event: "fixture.padded_type",
          activities: [{ type: " fixture_created ", band: "audit", priority: 4 }],
        },
      ]),
    ).toThrow("must be non-empty and trimmed");
  });
});
