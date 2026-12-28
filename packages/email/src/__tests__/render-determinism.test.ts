import { expect, test } from "bun:test";

import { renderNoticeEmail } from "../NoticeEmail";
import { fixture } from "./fixture";

test("[control:B16B-BYTES] retry emits identical HTML, text, subject and preview", async () => {
  const input = fixture();
  const group = { ...input, notices: [...input.notices, ...fixture().notices] };
  const first = await renderNoticeEmail(group);
  for (const n of group.notices) expect(first.html).toContain(n.jobId ?? "missing");
  expect(await renderNoticeEmail(structuredClone(group))).toEqual(first);
});
