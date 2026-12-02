import { afterEach, describe, expect, test } from "bun:test";

import { enabledProviders, type Provider, providerChoice } from "./providers";

const FLAGS = ["NEXT_PUBLIC_AUTH_GOOGLE", "NEXT_PUBLIC_AUTH_APPLE"] as const;

afterEach(() => {
  for (const flag of FLAGS) delete process.env[flag];
});

describe("enabledProviders", () => {
  test.each<[string, Partial<Record<(typeof FLAGS)[number], string>>, readonly Provider[]]>([
    ["shows Google when its flag is true", { NEXT_PUBLIC_AUTH_GOOGLE: "true" }, ["google"]],
    ["shows Apple when its flag is true", { NEXT_PUBLIC_AUTH_APPLE: "true" }, ["apple"]],
    ["hides a flag that is false or unset", { NEXT_PUBLIC_AUTH_GOOGLE: "false" }, []],
  ])("%s", (_case, env, expected) => {
    Object.assign(process.env, env);

    expect(enabledProviders()).toEqual(expected);
  });
});

describe("providerChoice", () => {
  test.each<[string, Partial<Record<(typeof FLAGS)[number], string>>, string, Provider | null]>([
    [
      "takes a provider whose flag is true",
      { NEXT_PUBLIC_AUTH_GOOGLE: "true" },
      "google",
      "google",
    ],
    ["refuses a provider whose flag is unset", { NEXT_PUBLIC_AUTH_APPLE: "true" }, "google", null],
    [
      "refuses a name that is no provider",
      { NEXT_PUBLIC_AUTH_GOOGLE: "true", NEXT_PUBLIC_AUTH_APPLE: "true" },
      "github",
      null,
    ],
  ])("%s", (_case, env, raw, expected) => {
    Object.assign(process.env, env);

    expect(providerChoice(raw)).toBe(expected);
  });
});
