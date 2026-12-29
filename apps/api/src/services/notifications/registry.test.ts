import { describe, expect, test } from "bun:test";

import "../emission";
import { createActivityRegistry, defaultActivityRegistry } from "./registry";

const FIXTURE_TYPES = ["fixture_created", "fixture_deleted", "fixture_warned"] as const;
const handler = { requiredScope: "transactions.write", prepare: () => null } as const;

test("emission boots with dual-band notices and single-band Undo handlers", () => {
  expect(defaultActivityRegistry.get("api_key.created")?.activities).toEqual([
    { type: "api_key_created", band: "notify", priority: 2 },
    { type: "api_key_created", band: "audit", priority: 4 },
  ]);
  expect(defaultActivityRegistry.handlerFor("api_key_created")).toBeUndefined();
  expect(defaultActivityRegistry.handlerFor("transaction_updated")).toBeDefined();
  expect(defaultActivityRegistry.handlerFor("category_created")).toBeDefined();
  expect(defaultActivityRegistry.has("merchant.approved")).toBe(true);
});

describe("activity handler registry", () => {
  test("binds Undo to the sole audit type even when the same type also sends a notice", () => {
    const registry = createActivityRegistry();
    registry.register(FIXTURE_TYPES, [
      {
        event: "fixture.created",
        handler,
        activities: [
          { type: "fixture_warned", band: "notify", priority: 3 },
          { type: "fixture_created", band: "notify", priority: 2 },
          { type: "fixture_created", band: "audit", priority: 4 },
        ],
      },
    ]);
    expect(registry.handlerFor("fixture_created")).toBe(handler);
    expect(registry.handlerFor("fixture_warned")).toBeUndefined();
    registry.unregister("fixture.created");
    expect(registry.handlerFor("fixture_created")).toBeUndefined();
  });

  test("requires exactly one audit spec for Undo", () => {
    const registry = createActivityRegistry();
    for (const activities of [
      [{ type: "fixture_warned", band: "notify", priority: 3 }],
      [
        { type: "fixture_created", band: "audit", priority: 4 },
        { type: "fixture_deleted", band: "audit", priority: 5 },
      ],
    ] as const) {
      expect(() =>
        registry.register(FIXTURE_TYPES, [{ event: "fixture.invalid", handler, activities }]),
      ).toThrow("exactly one audit");
      expect(registry.has("fixture.invalid")).toBe(false);
    }
  });

  test("rejects duplicate handlers within a batch and across batches without replacing a handler", () => {
    const registry = createActivityRegistry();
    const first = {
      event: "fixture.created",
      handler,
      activities: [{ type: "fixture_created", band: "audit", priority: 4 }],
    } as const;
    const second = { ...first, event: "fixture.also_created", handler: { ...handler } };
    expect(() => registry.register(FIXTURE_TYPES, [first, second])).toThrow(
      "one handler per activity type",
    );
    expect(registry.list()).toEqual([]);
    expect(registry.handlerFor("fixture_created")).toBeUndefined();
    registry.register(FIXTURE_TYPES, [first]);
    expect(() => registry.register(FIXTURE_TYPES, [second])).toThrow(
      "one handler per activity type",
    );
    expect(registry.handlerFor("fixture_created")).toBe(handler);
    expect(registry.has(second.event)).toBe(false);
  });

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
