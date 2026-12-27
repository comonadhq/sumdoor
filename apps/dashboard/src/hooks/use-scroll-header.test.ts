import { expect, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { createMountedRoot, createTestDom, DomEvent } from "../test/dom";
import { useScrollHeader } from "./use-scroll-header";

function Header() {
  useScrollHeader();
  return null;
}

test.each([
  [400, "-70px", 396, "-70px"],
  [400, "-70px", 395, "0px"],
  [400, "-70px", 0, "0px"],
  [400, "-70px", -50, "0px"],
  [71, "-70px", 0, "0px"],
  [70, "0px", 0, "0px"],
  [0, "0px", 0, "0px"],
  [-50, "0px", 0, "0px"],
] as const)(
  "the header mounts at scrollY %i with offset %s and scrolls to %i with offset %s",
  async (scrollY: number, offset, nextY, nextOffset) => {
    const dom = createTestDom();
    const root = createMountedRoot(createRoot, dom.doc.createElement("div"));
    try {
      const win = Object.assign(dom.win, { scrollY });
      const styles = dom.doc.documentElement?.styleValues;
      await act(async () => root.render(createElement(Header)));
      expect(styles?.get("--header-offset")).toBe(offset);

      win.scrollY = nextY;
      win.dispatchEvent(new DomEvent("scroll"));
      expect(styles?.get("--header-offset")).toBe(nextOffset);
    } finally {
      await act(async () => root.unmount());
      dom.restore();
    }
  },
);

test("unmount removes the header offset and stops listening for scrolls", async () => {
  const dom = createTestDom();
  const root = createMountedRoot(createRoot, dom.doc.createElement("div"));
  try {
    const win = Object.assign(dom.win, { scrollY: 400 });
    const styles = dom.doc.documentElement?.styleValues;
    await act(async () => root.render(createElement(Header)));
    await act(async () => root.unmount());
    expect(styles?.has("--header-offset")).toBe(false);

    win.scrollY = 0;
    win.dispatchEvent(new DomEvent("scroll"));
    expect(styles?.has("--header-offset")).toBe(false);
  } finally {
    dom.restore();
  }
});
