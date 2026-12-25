"use client";

import { Button } from "@sumdoor/ui/components/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  fuzzyCommandFilter,
} from "@sumdoor/ui/components/command";
import { LogOutIcon, MoonIcon, SearchIcon, SunIcon } from "@sumdoor/ui/components/icons";
import { Kbd } from "@sumdoor/ui/components/kbd";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import {
  type ComponentProps,
  type Dispatch,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useTransition,
} from "react";

import { signOutAction } from "../../app/[locale]/(app)/sign-out-action";
import { NAV_MANIFEST } from "../../lib/nav";
import {
  CLOSED_COMMAND_MENU,
  type CommandMenuAction,
  type CommandMenuState,
  reduceCommandMenu,
} from "./command-menu-state";
import {
  isSearchResultValue,
  resolveSearchRegistry,
  type ResultSourceRegistration,
  SEARCH_REGISTRY,
  type SearchRegistration,
} from "./registry";

const filterCommandItem: NonNullable<ComponentProps<typeof CommandDialog>["filter"]> = (
  item,
  query,
) => {
  if (isSearchResultValue(item.value)) {
    return 1;
  }
  return fuzzyCommandFilter(item, query);
};

function MountedResultSource({
  id,
  component: ResultSource,
  query,
  onNavigate,
  onClose,
  dispatch,
}: {
  readonly id: string;
  readonly component: ResultSourceRegistration["component"];
  readonly query: string;
  readonly onNavigate: (href: string) => void;
  readonly onClose: () => void;
  readonly dispatch: Dispatch<CommandMenuAction>;
}) {
  const onLoadingChange = useCallback(
    (loading: boolean) => dispatch({ type: "source-loading-changed", id, loading }),
    [dispatch, id],
  );

  useEffect(
    () => () => dispatch({ type: "source-loading-changed", id, loading: false }),
    [dispatch, id],
  );

  return (
    <ResultSource
      query={query}
      onNavigate={onNavigate}
      onClose={onClose}
      onLoadingChange={onLoadingChange}
    />
  );
}

export function CommandMenu({
  registrations = SEARCH_REGISTRY,
}: {
  readonly registrations?: readonly SearchRegistration[];
}) {
  const [state, dispatch] = useReducer(reduceCommandMenu, CLOSED_COMMAND_MENU);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const { setTheme } = useTheme();

  return (
    <CommandMenuView
      state={state}
      dispatch={dispatch}
      registrations={registrations}
      onNavigate={(href) => router.push(href)}
      onSelectTheme={setTheme}
      onSignOut={() => {
        startTransition(async () => {
          await signOutAction();
        });
      }}
    />
  );
}

export function CommandMenuView({
  state,
  dispatch,
  registrations,
  onNavigate,
  onSelectTheme,
  onSignOut,
}: {
  readonly state: CommandMenuState;
  readonly dispatch: Dispatch<CommandMenuAction>;
  readonly registrations: readonly SearchRegistration[];
  readonly onNavigate: (href: string) => void;
  readonly onSelectTheme: (theme: "light" | "dark") => void;
  readonly onSignOut: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pageContainerRef = useRef<HTMLDivElement>(null);
  const previousPageIdRef = useRef<string | undefined>(undefined);
  const t = useTranslations();
  const { resultSources, commandPages } = useMemo(
    () => resolveSearchRegistry(registrations),
    [registrations],
  );
  const activePage = commandPages.find(({ id }) => id === state.pages.at(-1));
  const activePageId = activePage?.id;
  const loadingSourceIds = new Set(state.loadingSources);
  const isLoading =
    state.open &&
    activePage === undefined &&
    resultSources.some(({ id }) => loadingSourceIds.has(id));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        dispatch({ type: "toggled" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dispatch]);

  useEffect(() => {
    if (!state.open) {
      previousPageIdRef.current = undefined;
      return;
    }
    const previousPageId = previousPageIdRef.current;
    previousPageIdRef.current = activePageId;
    if (activePageId !== undefined) {
      const container = pageContainerRef.current;
      if (container !== null && !container.contains(document.activeElement)) {
        container.focus();
      }
      return;
    }
    if (previousPageId !== undefined) {
      inputRef.current?.focus();
    }
  }, [state.open, activePageId]);

  const setOpen = (open: boolean) => dispatch({ type: "open-changed", open });
  const close = () => setOpen(false);
  const navigate = (href: string) => {
    close();
    onNavigate(href);
  };
  const back = () => dispatch({ type: "pages-changed", pages: state.pages.slice(0, -1) });

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => setOpen(true)}
        data-testid="command-trigger"
        className="w-44 justify-between text-muted-foreground sm:w-64"
      >
        <span className="inline-flex items-center gap-2">
          <SearchIcon aria-hidden="true" />
          <span>{t("shell.command.trigger")}</span>
        </span>
        <Kbd label={t("shell.command.triggerAria")}>⌘K</Kbd>
      </Button>

      <CommandDialog
        open={state.open}
        onOpenChange={(open, details) => {
          if (details.reason === "escape-key" && activePage !== undefined) {
            details.cancel();
            back();
            return;
          }
          setOpen(open);
        }}
        onOpenChangeComplete={(open) => {
          if (!open) dispatch({ type: "close-completed" });
        }}
        query={state.query}
        onQueryChange={(query) => dispatch({ type: "query-changed", query })}
        pages={state.pages}
        onPagesChange={(pages) => dispatch({ type: "pages-changed", pages })}
        filter={filterCommandItem}
        status={isLoading ? "loading" : "idle"}
      >
        {activePage === undefined ? (
          <>
            <CommandInput ref={inputRef} placeholder={t("shell.command.placeholder")} />
            <CommandEmpty>{t("shell.command.empty")}</CommandEmpty>
            <CommandList>
              <CommandGroup heading={t("shell.command.groupNavigate")}>
                {NAV_MANIFEST.map((item) => {
                  const label = t(item.key);
                  return (
                    <CommandItem
                      key={item.href}
                      value={item.href}
                      label={label}
                      onSelect={() => navigate(item.href)}
                    >
                      {label}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
              <CommandSeparator />
              <CommandGroup heading={t("shell.command.groupTheme")}>
                <CommandItem
                  value="theme-light"
                  label={t("common.theme.light")}
                  onSelect={() => {
                    onSelectTheme("light");
                    close();
                  }}
                >
                  <SunIcon aria-hidden="true" />
                  {t("common.theme.light")}
                </CommandItem>
                <CommandItem
                  value="theme-dark"
                  label={t("common.theme.dark")}
                  onSelect={() => {
                    onSelectTheme("dark");
                    close();
                  }}
                >
                  <MoonIcon aria-hidden="true" />
                  {t("common.theme.dark")}
                </CommandItem>
              </CommandGroup>
              <CommandSeparator />
              <CommandGroup heading={t("shell.command.groupAccount")}>
                <CommandItem
                  value="sign-out"
                  label={t("common.signOut")}
                  onSelect={() => {
                    close();
                    onSignOut();
                  }}
                >
                  <LogOutIcon aria-hidden="true" />
                  {t("common.signOut")}
                </CommandItem>
              </CommandGroup>
              {commandPages.length > 0 ? (
                <>
                  <CommandSeparator />
                  <CommandGroup>
                    {commandPages.map(({ id, labelKey }) => {
                      const label = t(labelKey);
                      return (
                        <CommandItem key={id} value={`page:${id}`} label={label} page={id}>
                          {label}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </>
              ) : null}
              {resultSources.map(({ id, component }) => (
                <Suspense key={id} fallback={null}>
                  <MountedResultSource
                    id={id}
                    component={component}
                    query={state.query}
                    onNavigate={navigate}
                    onClose={close}
                    dispatch={dispatch}
                  />
                </Suspense>
              ))}
            </CommandList>
          </>
        ) : (
          <div
            key={activePage.id}
            ref={pageContainerRef}
            tabIndex={-1}
            data-slot="command-page"
            className="outline-hidden"
          >
            <Suspense fallback={null}>
              <activePage.component onBack={back} onClose={close} />
            </Suspense>
          </div>
        )}
      </CommandDialog>
    </>
  );
}
