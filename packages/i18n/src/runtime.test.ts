import { describe, expect, test } from "bun:test";

import { createTranslator, IntlError, IntlErrorCode } from "use-intl/core";

import {
  createServerTranslator,
  messageStrictness,
  type MissingMessageReport,
  pageMessageHandlers,
} from "./runtime";

describe("i18n missing-messages runtime contract (ADR 0023 D1) [control:i18n-runtime]", () => {
  test("messageStrictness stays strict under NODE_ENV=production unless VERCEL_ENV=production", () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(messageStrictness({ VERCEL_ENV: undefined })).toBe(true);
      expect(messageStrictness({ VERCEL_ENV: "development" })).toBe(true);
      expect(messageStrictness({ VERCEL_ENV: "preview" })).toBe(true);
      expect(messageStrictness({ VERCEL_ENV: "production" })).toBe(false);
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }
  });

  test("pageMessageHandlers throws in strict mode and reports + returns empty string in lenient mode", () => {
    const error = new IntlError(IntlErrorCode.MISSING_MESSAGE, "Missing shell.unknown");
    const strictHandlers = pageMessageHandlers({ strict: true, report: () => {} });
    expect(() => strictHandlers.onError(error)).toThrow(error);
    expect(() =>
      strictHandlers.getMessageFallback({ key: "unknown", namespace: "shell", error }),
    ).toThrow(error);

    const reports: MissingMessageReport[] = [];
    const lenientHandlers = pageMessageHandlers({
      strict: false,
      locale: "en-GB",
      route: "/transactions",
      report: (entry) => reports.push(entry),
    });
    expect(() => lenientHandlers.onError(error)).not.toThrow();
    const fallback = lenientHandlers.getMessageFallback({
      key: "unknown",
      namespace: "shell",
      error,
    });
    expect(fallback).toBe("");
    expect(fallback).not.toContain("unknown");
    expect(reports.length).toBe(1);
    expect(reports[0]).toMatchObject({
      code: IntlErrorCode.MISSING_MESSAGE,
      key: "shell.unknown",
      namespace: "shell",
      locale: "en-GB",
      route: "/transactions",
    });

    const formatError = new IntlError(IntlErrorCode.INVALID_MESSAGE, "Bad ICU in shell.title");
    lenientHandlers.onError(formatError);
    expect(reports.length).toBe(2);
    expect(reports[1]).toMatchObject({
      code: IntlErrorCode.INVALID_MESSAGE,
      locale: "en-GB",
      route: "/transactions",
    });
  });

  test("createServerTranslator renders known keys and throws on planted missing or unparsable keys", () => {
    const t = createServerTranslator({ locale: "en-GB", namespace: "common" });
    expect(t("appTitle")).toBe("Sumdoor");

    const dynamicMessages: Record<string, Record<string, string>> = {
      common: {
        brokenIcu: "Invalid {count, bogusType, one {# item}}",
      },
    };
    const rawStrict = createTranslator({
      locale: "en-GB",
      namespace: "common",
      messages: dynamicMessages,
      onError(error) {
        throw error;
      },
      getMessageFallback({ error }) {
        throw error;
      },
    });
    expect(() => rawStrict("missingKey")).toThrow();
    expect(() => rawStrict("brokenIcu", { count: 1 })).toThrow();
  });
});
