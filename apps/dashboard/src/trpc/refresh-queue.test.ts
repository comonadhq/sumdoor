import { expect, test } from "bun:test";

import { createRefreshQueue } from "./refresh-queue";

test("writes during a refresh share one trailing refresh and release sheets after both commits", async () => {
  let starts = 0;
  const queue = createRefreshQueue(() => starts++);
  await queue.wait();
  queue.request();
  let closed = false;
  const close = queue.wait().then(() => {
    closed = true;
  });
  queue.request();
  queue.request();
  expect(starts).toBe(1);
  queue.committed();
  await Promise.resolve();
  expect(starts).toBe(2);
  expect(closed).toBe(false);
  queue.committed();
  await close;
  expect(starts).toBe(2);
  expect(closed).toBe(true);
});

test("unmount releases sheets and drops the trailing refresh and late requests", async () => {
  let starts = 0;
  const queue = createRefreshQueue(() => starts++);
  const unmount = queue.mount();
  queue.request();
  queue.request();
  const waiting = queue.wait();
  unmount();
  await waiting;
  queue.request();
  await queue.wait();
  expect(starts).toBe(1);
});

test("a refresh that cannot start releases sheets and allows a later request", async () => {
  let starts = 0;
  const queue = createRefreshQueue(() => {
    if (++starts === 2) throw new Error("refresh failed");
  });
  queue.request();
  const waiting = queue.wait();
  queue.request();
  expect(queue.committed).toThrow("refresh failed");
  await waiting;
  queue.request();
  expect(starts).toBe(3);
  queue.committed();
  await queue.wait();
});
