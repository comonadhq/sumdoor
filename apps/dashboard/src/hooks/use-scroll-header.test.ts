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
  [400, "-70px"],
  [71, "-70px"],
  [70, "0px"],
  [0, "0px"],
] as const)("the header mounts at scrollY %i and returns to the top", async (scrollY, offset) => {
  const dom = createTestDom();
  const root = createMountedRoot(createRoot, dom.doc.createElement("div"));
  try {
    const win = Object.assign(dom.win, { scrollY });
    const styles = dom.doc.documentElement?.styleValues;
    await act(async () => root.render(createElement(Header)));
    expect(styles?.get("--header-offset")).toBe(offset);

    win.scrollY = 0;
    win.dispatchEvent(new DomEvent("scroll"));
    expect(styles?.get("--header-offset")).toBe("0px");
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});
