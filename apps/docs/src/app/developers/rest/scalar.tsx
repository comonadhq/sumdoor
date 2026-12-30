"use client";

import "@scalar/api-reference-react/style.css";
import "./reference.css";
import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";

const Reference = dynamic(
  () => import("@scalar/api-reference-react").then((module) => module.ApiReferenceReact),
  { ssr: false },
);

function parentTheme() {
  const html = window.frameElement?.ownerDocument.documentElement;
  if (!html) return undefined;
  return html.classList.contains("dark") ? "dark" : "light";
}

function observeParentTheme(onChange: () => void) {
  const html = window.frameElement?.ownerDocument.documentElement;
  if (!html) return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(html, { attributes: true, attributeFilter: ["class"] });
  const onHide = (event: PageTransitionEvent) => {
    if (!event.persisted) observer.disconnect();
  };
  window.addEventListener("pagehide", onHide);
  return () => {
    window.removeEventListener("pagehide", onHide);
    observer.disconnect();
  };
}

// Scalar mounts operations as they scroll into view. Untagged operations have no parent tag heading.
function labelOperations(root: HTMLDivElement | null) {
  if (!root) return;
  function updateOutline(section: Element) {
    for (const heading of section.querySelectorAll("[data-scalar-operation] h3")) {
      heading.setAttribute("aria-level", "2");
    }
    for (const heading of section.querySelectorAll("[data-scalar-operation] h4")) {
      heading.setAttribute("aria-level", "3");
    }
    for (const picker of section.querySelectorAll("button.response-example-selector")) {
      if (picker.textContent?.trim()) picker.ariaLabel = null;
    }
  }
  updateOutline(root);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const added of record.addedNodes) {
        if (added instanceof Element) updateOutline(added);
      }
    }
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}

export function Scalar({ content }: { readonly content: string }) {
  const theme = useSyncExternalStore(observeParentTheme, parentTheme, () => undefined);
  return (
    <div ref={labelOperations} className="rest-reference">
      <Reference
        key={theme}
        configuration={{
          content,
          forceDarkModeState: theme,
          slug: "v1",
          layout: "classic",
          showSidebar: false,
          showDeveloperTools: "never",
          hideClientButton: true,
          hideTestRequestButton: true,
          hideOpenInAiLinks: true,
          showOperationId: true,
          showExtensions: ["x-sumdoor-scope"],
          telemetry: false,
          generateOperationSlug: ({ operationId, path }) => operationId ?? path,
        }}
      />
    </div>
  );
}
