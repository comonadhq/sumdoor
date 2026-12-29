import { expect, test } from "bun:test";

import { inboundKeys } from "../env";
import { parseInbound, verifySvix } from "../inbound";

const secret = "whsec_c3ludGhldGljLWluYm91bmQtc2VjcmV0";
const timestamp = 1792490400;
const signature = "v1,AxvQQ+PnQ5bU8ui0wCNtqcCfkCjkAmT4O2Vau7xFMZU=";
const body = Buffer.from(
  '{"type":"email.received","data":{"email_id":"373ffeeb-53a9-4925-9336-1928893dc883","message_id":"<receipt@example.test>","from":"sender@example.test","to":["123456789a@inbox.sumdoor.com"]}}',
);

test("[control:INBOUND-SVIX] a fixed signature covers every byte for five minutes in either direction", () => {
  const keys = inboundKeys(`whsec_bmV3, ${secret}`);
  const headers = new Headers({
    "svix-id": "msg_test",
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,old v2,unknown ${signature}`,
  });
  for (const offset of [-301, -300, 0, 300, 301]) {
    expect(verifySvix(headers, body, keys, timestamp + offset)).toBe(Math.abs(offset) <= 300);
  }
  expect(verifySvix(headers, body, inboundKeys("whsec_bmV3"), timestamp)).toBe(false);
  expect(verifySvix(headers, Buffer.concat([body, Buffer.from(" ")]), keys, timestamp)).toBe(false);
  headers.set("svix-signature", signature.replace("v1,", "v2,"));
  expect(verifySvix(headers, body, keys, timestamp)).toBe(false);
});

test("[control:INBOUND-METADATA] preserve the message key and omit unexpected body and MIME fields", () => {
  const json = JSON.parse(body.toString());
  const raw = Buffer.from(
    JSON.stringify({ ...json, data: { ...json.data, raw: "mime", html: "body" } }),
  );
  expect(parseInbound(raw)).toEqual({
    kind: "received",
    payload: json,
    sender: "sender@example.test",
    slug: "123456789a",
  });
  expect(parseInbound(Buffer.from([0xff]))).toEqual({ kind: "invalid" });
});

function parseEvent(fields: Record<string, unknown>) {
  const json = JSON.parse(body.toString());
  return parseInbound(Buffer.from(JSON.stringify({ ...json, data: { ...json.data, ...fields } })));
}

const inbox = "123456789a@inbox.sumdoor.com";
for (const field of ["cc", "bcc", "received_for"]) {
  for (const to of [["reader@example.test"], [], undefined]) {
    test(`route the only Inbox in ${field} with to = ${JSON.stringify(to)}`, () => {
      expect(parseEvent({ to, [field]: [inbox] })).toMatchObject({
        kind: "received",
        slug: "123456789a",
      });
    });
  }
}

for (const fields of [
  { to: [`Receipts < ${inbox} >`] },
  { to: [`"Support <Billing>" <${inbox}>`] },
  { to: null, bcc: [inbox] },
  { cc: null, bcc: null, received_for: null, attachments: null },
  { attachments: [{ id: "receipt", content_type: null }] },
  { cc: ["undisclosed-recipients:;"] },
]) {
  test(`route one Inbox with ${JSON.stringify(fields)}`, () => {
    expect(parseEvent(fields)).toMatchObject({ kind: "received", slug: "123456789a" });
  });
}

test("a quoted display name keeps the sender address for block checks", () => {
  expect(parseEvent({ from: '"Support <Billing>" <blocked@example.test>' })).toMatchObject({
    kind: "received",
    sender: "blocked@example.test",
  });
});

test("malformed recipients cannot hide a second Inbox", () => {
  const other = "123456789b@inbox.sumdoor.com";
  for (const value of [
    `Copies: ${other};`,
    `${other}, Copy <reader@example.test>`,
    `"Copy <${other}> <reader@example.test>`,
    `"Copy" <${other}> <reader@example.test>`,
    `Copy <reader@example.test>\r\nBcc: ${other}`,
  ]) {
    expect(parseEvent({ cc: [value] })).toEqual({ kind: "invalid" });
  }
  expect(parseEvent({ to: ["undisclosed-recipients:;"] })).toEqual({ kind: "invalid" });
});

test("[control:INBOUND-AMBIGUOUS] another Inbox address cannot select a second Space", () => {
  const other = "123456789b@inbox.sumdoor.com";
  const fields = ["to", "cc", "bcc", "received_for"];
  for (const [index, field] of fields.entries()) {
    expect(parseEvent({ to: [], [field]: [inbox, other] })).toEqual({ kind: "invalid" });
    for (const next of fields.slice(index + 1)) {
      expect(parseEvent({ to: [], [field]: [inbox], [next]: [other] })).toEqual({
        kind: "invalid",
      });
    }
  }
  expect(parseEvent({ to: [] })).toEqual({ kind: "invalid" });
});
