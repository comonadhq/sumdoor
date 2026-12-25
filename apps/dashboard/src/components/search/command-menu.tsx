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
} from "@sumdoor/ui/components/command";
import { LogOutIcon, MoonIcon, SearchIcon, SunIcon } from "@sumdoor/ui/components/icons";
import { Kbd } from "@sumdoor/ui/components/kbd";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import { type Dispatch, useEffect, useMemo, useReducer, useRef, useTransition } from "react";

import { signOutAction } from "../../app/[locale]/(app)/sign-out-action";
import { NAV_MANIFEST } from "../../lib/nav";
import {
  CLOSED_COMMAND_MENU,
  type CommandMenuAction,
  type CommandMenuState,
  reduceCommandMenu,
} from "./command-menu-state";
import { resolveSearchRegistry, SEARCH_REGISTRY, type SearchRegistration } from "./registry";

export function CommandMenu({
  registrations = SEARCH_REGISTRY,
}: {
  readonly registrations?: readonly SearchRegistration[];
}) {
  const [state, dispatch] = useReducer(reduceCommandMenu, CLOSED_COMMAND_MENU);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const { setTheme } = useTheme();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        dispatch({ type: "toggled" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
  const restoreInputFocusRef = useRef(false);
  const t = useTranslations();
  const { resultSources, commandPages } = useMemo(
    () => resolveSearchRegistry(registrations),
    [registrations],
  );
  const activePage = commandPages.find(({ id }) => id === state.pages.at(-1));

  useEffect(() => {
    if (!state.open) {
      restoreInputFocusRef.current = false;
      return;
    }
    if (activePage === undefined && restoreInputFocusRef.current) {
      restoreInputFocusRef.current = false;
      inputRef.current?.focus();
    }
  }, [state.open, activePage]);

  const setOpen = (open: boolean) => dispatch({ type: "open-changed", open });
  const close = () => setOpen(false);
  const navigate = (href: string) => {
    close();
    onNavigate(href);
  };
  const back = () => {
    restoreInputFocusRef.current = true;
    dispatch({ type: "pages-changed", pages: state.pages.slice(0, -1) });
  };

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
        onOpenChange={setOpen}
        query={state.query}
        onQueryChange={(query) => dispatch({ type: "query-changed", query })}
        pages={state.pages}
        onPagesChange={(pages) => dispatch({ type: "pages-changed", pages })}
      >
        {state.open ? (
          activePage === undefined ? (
            <>
              <CommandInput ref={inputRef} placeholder={t("shell.command.placeholder")} />
              <CommandEmpty>{t("shell.command.empty")}</CommandEmpty>
              <CommandList>
                <CommandGroup heading={t("shell.command.groupNavigate")}>
                  {NAV_MANIFEST.map((item) => (
                    <CommandItem
                      key={item.href}
                      value={item.href}
                      onSelect={() => navigate(item.href)}
                    >
                      {t(item.key)}
                    </CommandItem>
                  ))}
                </CommandGroup>
                <CommandSeparator />
                <CommandGroup heading={t("shell.command.groupTheme")}>
                  <CommandItem
                    value="theme-light"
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
                      {commandPages.map(({ id, labelKey }) => (
                        <CommandItem key={id} value={`page:${id}`} page={id}>
                          {t(labelKey)}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </>
                ) : null}
                {resultSources.map(({ id, component: ResultSource }) => (
                  <ResultSource
                    key={id}
                    query={state.query}
                    onNavigate={navigate}
                    onClose={close}
                  />
                ))}
              </CommandList>
            </>
          ) : (
            <activePage.component onBack={back} onClose={close} />
          )
        ) : null}
      </CommandDialog>
    </>
  );
}
