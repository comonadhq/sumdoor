import { expect, test } from "bun:test";

import { enGB } from "@sumdoor/i18n";

import { renderNoticeEmail } from "../NoticeEmail";
import { fixture } from "./fixture";

test("[control:B16B-COPY] missing production copy fails before delivery", async () => {
  const env = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    const messages = structuredClone(enGB);
    Reflect.deleteProperty(messages.export.notice.completed, "body");
    await expect(renderNoticeEmail(fixture(), messages)).rejects.toThrow(/MISSING_MESSAGE/);
  } finally {
    if (env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env;
  }
});
