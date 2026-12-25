import { beforeEach, describe, expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { CommandItem } from "@sumdoor/ui/components/command";
import { type ReactNode, Suspense, use } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nClientProvider } from "../../i18n/client-provider";
import { CommandMenuView } from "./command-menu";
import {
  CLOSED_COMMAND_MENU,
  type CommandMenuAction,
  type CommandMenuState,
  reduceCommandMenu,
} from "./command-menu-state";
import {
  type CommandPageProps,
  type ResultSourceProps,
  SEARCH_REGISTRY,
  type SearchRegistration,
  searchResultValue,
} from "./registry";

const mounted: { results: ResultSourceProps[]; pages: CommandPageProps[] } = {
  results: [],
  pages: [],
};
const pushed: string[] = [];

const PLANTED: readonly SearchRegistration[] = [
  {
    kind: "results",
    id: "planted-hits",
    block: "B09",
    component: (props) => {
      mounted.results.push(props);
      return (
        <CommandItem
          value={searchResultValue("planted-hits", "tx-1")}
          label="Tesco Extra"
          onSelect={() => props.onNavigate("/transactions?id=1")}
        >
          Hits for “{props.query}”
        </CommandItem>
      );
    },
  },
  {
    kind: "page",
    id: "planted-page",
    block: "B09",
    labelKey: "shell.sheets.quickSheetTitle",
    component: (props) => {
      mounted.pages.push(props);
      return <p>Planted page body</p>;
    },
  },
];

function renderView(
  state: CommandMenuState,
  dispatch: (action: CommandMenuAction) => void,
  registrations: readonly SearchRegistration[],
): string {
  mounted.results.length = 0;
  mounted.pages.length = 0;
  const view: ReactNode = (
    <I18nClientProvider locale="en-GB" messages={selectClientMessages(enGB)} strict>
      <CommandMenuView
        state={state}
        dispatch={dispatch}
        registrations={registrations}
        onNavigate={(href) => {
          pushed.push(href);
        }}
        onSelectTheme={() => {}}
        onSignOut={() => {}}
      />
    </I18nClientProvider>
  );
  return renderToStaticMarkup(view);
}

function openMenu(registrations: readonly SearchRegistration[] = PLANTED) {
  let state = CLOSED_COMMAND_MENU;
  let html = "";
  const render = () => {
    html = renderView(state, dispatch, registrations);
  };
  const dispatch = (action: CommandMenuAction) => {
    state = reduceCommandMenu(state, action);
    render();
  };
  dispatch({ type: "toggled" });
  return {
    dispatch,
    state: () => state,
    html: () => html,
    openPage: (id: string) => {
      expect(html).toContain(`-option-page:${id}"`);
      dispatch({ type: "pages-changed", pages: [...state.pages, id] });
    },
  };
}

function optionLabels(html: string): string[] {
  const labels: string[] = [];
  let parts: string[] | null = null;
  new HTMLRewriter()
    .on('[role="option"]', {
      element(element) {
        if (element.hasAttribute("hidden")) return;
        const next: string[] = [];
        parts = next;
        element.onEndTag(() => {
          labels.push(next.join(""));
          parts = null;
        });
      },
      text(chunk) {
        parts?.push(chunk.text);
      },
    })
    .transform(html);
  return labels;
}

function only<T>(values: readonly T[]): T {
  const [value] = values;
  if (value === undefined || values.length !== 1) {
    throw new Error(`expected one mount, got ${values.length}`);
  }
  return value;
}

beforeEach(() => {
  pushed.length = 0;
});

describe("CommandMenu registrations", () => {
  test("mounts no result source and no page while cmdk is closed", () => {
    const closedHtml = renderView(CLOSED_COMMAND_MENU, () => {}, PLANTED);
    expect(closedHtml).toContain('data-testid="command-trigger"');
    expect(closedHtml).not.toContain('role="option"');
    expect(mounted).toEqual({ results: [], pages: [] });

    const staleClosedHtml = renderView(
      { open: false, query: "tesco", pages: ["planted-page"], loadingSources: ["planted-hits"] },
      () => {},
      PLANTED,
    );
    expect(staleClosedHtml).not.toContain("Planted page body");
    expect(mounted).toEqual({ results: [], pages: [] });
  });

  test("mounts a result source with the typed query beside the built-in commands", () => {
    const menu = openMenu();
    expect(only(mounted.results).query).toBe("");

    menu.dispatch({ type: "query-changed", query: "tesco" });

    expect(only(mounted.results).query).toBe("tesco");
    expect(menu.html()).toContain("Hits for “tesco”");
    expect(menu.html()).toContain("Sign out");
    expect(mounted.pages).toEqual([]);
  });

  test("keeps server-matched result hits visible for non-fuzzy queries while filtering built-ins", () => {
    const menu = openMenu();

    menu.dispatch({ type: "query-changed", query: "monzo" });
    expect(optionLabels(menu.html())).toEqual(["Hits for “monzo”"]);

    menu.dispatch({ type: "query-changed", query: "tesko" });
    expect(optionLabels(menu.html())).toEqual(["Hits for “tesko”"]);

    menu.dispatch({ type: "query-changed", query: "trns" });
    expect(optionLabels(menu.html())).toEqual(["Transactions", "Hits for “trns”"]);
  });

  test("forwards result source loading state to cmdk and clears it on close or page change", () => {
    const menu = openMenu();
    expect(menu.html()).not.toContain('aria-busy="true"');

    only(mounted.results).onLoadingChange(true);
    expect(menu.html()).toMatch(/data-slot="command"[^>]*data-loading=""/);
    expect(menu.html()).toContain('aria-busy="true"');
    expect(menu.html()).toContain('data-slot="command-empty"');
    expect(menu.html()).not.toContain("No matching commands.");

    only(mounted.results).onLoadingChange(false);
    expect(menu.html()).not.toContain('aria-busy="true"');

    only(mounted.results).onLoadingChange(true);
    menu.openPage("planted-page");
    expect(menu.state().loadingSources).toEqual([]);
    expect(menu.html()).not.toContain('data-loading=""');

    only(mounted.pages).onBack();
    only(mounted.results).onLoadingChange(true);
    only(mounted.results).onClose();
    expect(menu.state()).toEqual(CLOSED_COMMAND_MENU);
  });

  test("closes cmdk, unmounts the source and pushes the href when a source navigates", () => {
    const menu = openMenu();

    only(mounted.results).onNavigate("/transactions?sheet=transaction&id=1");

    expect(menu.state()).toEqual(CLOSED_COMMAND_MENU);
    expect(pushed).toEqual(["/transactions?sheet=transaction&id=1"]);
    expect(mounted).toEqual({ results: [], pages: [] });
  });

  test("closes cmdk and pushes nothing when a source closes it", () => {
    const menu = openMenu();

    only(mounted.results).onClose();

    expect(menu.state()).toEqual(CLOSED_COMMAND_MENU);
    expect(pushed).toEqual([]);
    expect(mounted).toEqual({ results: [], pages: [] });
  });

  test("opens a registered page in place of the root commands, and back returns to the root list", () => {
    const menu = openMenu();
    menu.dispatch({ type: "query-changed", query: "quick" });
    expect(menu.html()).toContain("Quick sheet");

    menu.openPage("planted-page");

    expect(menu.html()).toContain("Planted page body");
    expect(menu.html()).not.toContain("Sign out");
    expect(menu.html()).not.toContain('role="combobox"');
    expect(mounted.results).toEqual([]);

    only(mounted.pages).onBack();

    expect(menu.html()).toContain('role="combobox"');
    expect(menu.html()).toContain("Sign out");
    expect(only(mounted.results).query).toBe("");
    expect(mounted.pages).toEqual([]);
  });

  test("unmounts an open page on close and opens again at the root list with no query", () => {
    const menu = openMenu();
    menu.openPage("planted-page");
    menu.dispatch({ type: "query-changed", query: "arrow" });

    only(mounted.pages).onClose();
    expect(menu.state()).toEqual(CLOSED_COMMAND_MENU);
    expect(mounted).toEqual({ results: [], pages: [] });

    menu.dispatch({ type: "toggled" });
    expect(only(mounted.results).query).toBe("");
    expect(mounted.pages).toEqual([]);
    expect(menu.html()).toContain("Sign out");
  });

  test("renders the shipped registry as the built-in commands alone", () => {
    const menu = openMenu(SEARCH_REGISTRY);

    expect(optionLabels(menu.html())).toEqual([
      "Home",
      "Transactions",
      "Accounts",
      "Merchants",
      "Inbox",
      "Flow",
      "Calendar",
      "Recurring",
      "Budgets",
      "Debts",
      "Investments",
      "Trips",
      "Settings",
      "Light",
      "Dark",
      "Sign out",
    ]);
  });

  test("isolates a suspending result source and command page from the outer shell", () => {
    const pending = new Promise<string>(() => {});
    const suspendingRows: readonly SearchRegistration[] = [
      {
        kind: "results",
        id: "suspending-source",
        block: "B09",
        component: () => (
          <CommandItem value={searchResultValue("suspending-source", "1")}>
            {use(pending)}
          </CommandItem>
        ),
      },
      ...PLANTED,
      {
        kind: "page",
        id: "suspending-page",
        block: "B09",
        labelKey: "shell.sheets.quickSheetTitle",
        component: () => <p>{use(pending)}</p>,
      },
    ];

    const rootHtml = renderToStaticMarkup(
      <Suspense fallback={<p>SHELL_FALLBACK</p>}>
        <I18nClientProvider locale="en-GB" messages={selectClientMessages(enGB)} strict>
          <CommandMenuView
            state={{ open: true, query: "monzo", pages: [], loadingSources: [] }}
            dispatch={() => {}}
            registrations={suspendingRows}
            onNavigate={() => {}}
            onSelectTheme={() => {}}
            onSignOut={() => {}}
          />
        </I18nClientProvider>
      </Suspense>,
    );
    expect(rootHtml).not.toContain("SHELL_FALLBACK");
    expect(rootHtml).toContain("Sign out");
    expect(rootHtml).toContain("Hits for “monzo”");

    const pageHtml = renderToStaticMarkup(
      <Suspense fallback={<p>SHELL_FALLBACK</p>}>
        <I18nClientProvider locale="en-GB" messages={selectClientMessages(enGB)} strict>
          <CommandMenuView
            state={{ open: true, query: "", pages: ["suspending-page"], loadingSources: [] }}
            dispatch={() => {}}
            registrations={suspendingRows}
            onNavigate={() => {}}
            onSelectTheme={() => {}}
            onSignOut={() => {}}
          />
        </I18nClientProvider>
      </Suspense>,
    );
    expect(pageHtml).not.toContain("SHELL_FALLBACK");
    expect(pageHtml).toContain('role="dialog"');
    expect(pageHtml).toContain('data-testid="command-trigger"');
  });
});
