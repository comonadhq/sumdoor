import { expect, spyOn, test } from "bun:test";

import * as renderer from "@react-email/render";
import { Children, isValidElement, type ReactNode } from "react";

import { renderNoticeEmail } from "../NoticeEmail";
import { fixture } from "./fixture";

test("combined security notices with the same action URL have distinct section keys", async () => {
  const group = {
    ...fixture(),
    notices: [{ type: "api_key_created" }, { type: "oauth_client_authorised" }],
  };
  const log = spyOn(console, "error").mockImplementation(() => {});
  const render = spyOn(renderer, "render");
  try {
    const first = await renderNoticeEmail(group);
    expect(await renderNoticeEmail(structuredClone(group))).toEqual(first);
    expect(first.html.match(/\/settings\/developer/g)).toHaveLength(2);
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/same key|unique.*key/i);
    const layout = render.mock.calls[0]?.[0];
    if (!isValidElement<{ children: ReactNode }>(layout)) throw new Error("Missing layout");
    const keys = new Set<string>();
    Children.forEach(layout.props.children, (child) => {
      if (isValidElement(child) && child.type === "section" && child.key !== null)
        keys.add(child.key);
    });
    expect(keys.size).toBe(2);
  } finally {
    render.mockRestore();
    log.mockRestore();
  }
});

test("[control:B16B-BYTES] retry emits identical HTML, text, subject and preview", async () => {
  const input = fixture();
  const group = { ...input, notices: [...input.notices, ...fixture().notices] };
  const first = await renderNoticeEmail(group);
  for (const n of group.notices) expect(first.html).toContain(n.jobId ?? "missing");
  expect(await renderNoticeEmail(structuredClone(group))).toEqual(first);
});
