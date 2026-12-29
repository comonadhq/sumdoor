import type { MessageKey } from "@sumdoor/i18n";
import type { ComponentType } from "react";

export const SEARCH_RESULT_VALUE_PREFIX = "source:";

export function searchResultValue(sourceId: string, key: string): string {
  return `${SEARCH_RESULT_VALUE_PREFIX}${sourceId}:${key}`;
}

export function isSearchResultValue(value: string): boolean {
  return value.startsWith(SEARCH_RESULT_VALUE_PREFIX);
}

export interface ResultSourceProps {
  readonly query: string;
  readonly onNavigate: (href: string) => void;
  readonly onClose: () => void;
  readonly onLoadingChange: (loading: boolean) => void;
}

export interface CommandPageProps {
  readonly onBack: () => void;
  readonly onClose: () => void;
}

export interface ResultSourceRegistration {
  readonly kind: "results";
  readonly id: string;
  readonly block: string;
  readonly component: ComponentType<ResultSourceProps>;
}

export interface CommandPageRegistration {
  readonly kind: "page";
  readonly id: string;
  readonly block: string;
  readonly labelKey: MessageKey;
  readonly component: ComponentType<CommandPageProps>;
}

export type SearchRegistration = ResultSourceRegistration | CommandPageRegistration;

// Source: DS-163 (append-only, a Spine section and one section per lane).
export const SEARCH_REGISTRY: readonly SearchRegistration[] = [
  /* lane: spine */
  /* lane: A */
  ...((): SearchRegistration[] => {
    const { lazy }: typeof import("react") = require("react");
    return [
      {
        kind: "results",
        id: "global",
        block: "B09",
        component: lazy(() => import("../transactions/global-results")),
      },
      {
        kind: "page",
        id: "shortcuts",
        block: "B09",
        labelKey: "ledger.transactions.shortcuts.footerAria",
        component: lazy(() => import("../transactions/shortcuts-help")),
      },
    ];
  })(),
  /* lane: B */
  /* lane: C */
  {
    kind: "results",
    id: "merchants",
    block: "B18",
    component: (() => {
      const { lazy }: typeof import("react") = require("react");
      return lazy(() => import("../merchants/merchant-results"));
    })(),
  },
];

export function resolveSearchRegistry(registrations: readonly SearchRegistration[]): {
  readonly resultSources: readonly ResultSourceRegistration[];
  readonly commandPages: readonly CommandPageRegistration[];
} {
  const ids = new Set<string>();
  const resultSources: ResultSourceRegistration[] = [];
  const commandPages: CommandPageRegistration[] = [];
  for (const registration of registrations) {
    if (ids.has(registration.id)) {
      throw new Error(`Duplicate search registration id "${registration.id}"`);
    }
    ids.add(registration.id);
    switch (registration.kind) {
      case "results":
        resultSources.push(registration);
        break;
      case "page":
        commandPages.push(registration);
        break;
      default: {
        const unknown: never = registration;
        return unknown;
      }
    }
  }
  return { resultSources, commandPages };
}
