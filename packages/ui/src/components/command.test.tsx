import { describe, expect, test } from "bun:test";

import { CommandPage } from "@ui-sdk/react/command";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  fuzzyCommandFilter,
} from "./command";
import {
  Select,
  SelectContent,
  SelectEmpty,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

describe("CommandEmpty and SelectEmpty", () => {
  test("gate vertical padding on data-empty so non-empty lists do not reserve blank space", () => {
    const commandMarkup = renderToStaticMarkup(
      <Command>
        <CommandEmpty>Nothing found</CommandEmpty>
        <CommandList>
          <CommandItem value="home">Home</CommandItem>
        </CommandList>
      </Command>,
    );
    expect(commandMarkup).toContain("data-empty:not-data-loading:py-6");
    expect(commandMarkup).not.toMatch(/class="[^"]*(?:^|\s)py-6(?:\s|")/);

    const loadingMarkup = renderToStaticMarkup(
      <Command items={[]} status="loading">
        <CommandEmpty>Nothing found</CommandEmpty>
        <CommandList />
      </Command>,
    );
    expect(loadingMarkup).toContain('data-loading=""');
    expect(loadingMarkup).not.toContain("Nothing found");

    const idleEmptyMarkup = renderToStaticMarkup(
      <Command items={[]} status="idle">
        <CommandEmpty>Nothing found</CommandEmpty>
        <CommandList />
      </Command>,
    );
    expect(idleEmptyMarkup).toContain("Nothing found");

    const selectMarkup = renderToStaticMarkup(
      <Select open items={[{ value: "gb", label: "United Kingdom" }]}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectEmpty>Nothing found</SelectEmpty>
          <SelectItem value="gb">United Kingdom</SelectItem>
        </SelectContent>
      </Select>,
    );
    expect(selectMarkup).toContain("data-empty:py-4");
    expect(selectMarkup).not.toMatch(/class="[^"]*(?:^|\s)py-4(?:\s|")/);
  });

  test("CommandDialog forwards controlled query to its CommandInput", () => {
    const markup = renderToStaticMarkup(
      <CommandDialog
        open
        query="tesco"
        onQueryChange={() => {}}
        pages={[]}
        onPagesChange={() => {}}
      >
        <CommandInput />
        <CommandList>
          <CommandItem value="home">Home</CommandItem>
        </CommandList>
      </CommandDialog>,
    );
    expect(markup).toContain('value="tesco"');
  });

  test("CommandDialog forwards pages, onQueryChange, and onPagesChange to Command", () => {
    const pageMarkup = renderToStaticMarkup(
      <CommandDialog
        open
        query=""
        onQueryChange={() => {}}
        pages={["shortcuts"]}
        onPagesChange={() => {}}
      >
        <CommandList>
          <CommandPage>
            <CommandItem value="root">Root item</CommandItem>
          </CommandPage>
          <CommandPage value="shortcuts">
            <CommandItem value="shortcut-row">Shortcut list</CommandItem>
          </CommandPage>
        </CommandList>
      </CommandDialog>,
    );
    expect(pageMarkup).toContain("Shortcut list");
    expect(pageMarkup).not.toContain("Root item");

    const queries: string[] = [];
    const pagesLog: string[][] = [];
    let inputKeyDown: React.KeyboardEventHandler<HTMLInputElement> | undefined;
    let itemClick: React.MouseEventHandler<HTMLDivElement> | undefined;

    renderToStaticMarkup(
      <CommandDialog
        open
        query="tesco"
        onQueryChange={(next) => queries.push(next)}
        pages={[]}
        onPagesChange={(next) => pagesLog.push(next)}
      >
        <CommandInput
          render={(props) => {
            inputKeyDown = props.onKeyDown;
            return <input {...props} />;
          }}
        />
        <CommandList>
          <CommandItem
            value="open-shortcuts"
            page="shortcuts"
            render={(props) => {
              itemClick = props.onClick;
              return <div {...props} />;
            }}
          >
            Shortcuts
          </CommandItem>
        </CommandList>
      </CommandDialog>,
    );

    if (inputKeyDown === undefined || itemClick === undefined) {
      throw new Error("expected CommandInput onKeyDown and CommandItem onClick handlers");
    }

    const esc = {
      key: "Escape",
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    Reflect.apply(inputKeyDown, undefined, [
      {
        nativeEvent: esc,
        isDefaultPrevented: () => esc.defaultPrevented,
        preventDefault: () => esc.preventDefault(),
      },
    ]);
    expect(queries).toEqual([""]);

    const click = {
      type: "click",
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    Reflect.apply(itemClick, undefined, [
      {
        nativeEvent: click,
        isDefaultPrevented: () => click.defaultPrevented,
        preventDefault: () => click.preventDefault(),
      },
    ]);
    expect(pagesLog).toEqual([["shortcuts"]]);
  });

  test("fuzzyCommandFilter scores a matching keyword and returns 0 for a miss", () => {
    expect(
      fuzzyCommandFilter({ value: "x", label: "Transactions", keywords: ["spending"] }, "spend"),
    ).toBeGreaterThan(0);
    expect(
      fuzzyCommandFilter({ value: "x", label: "Transactions", keywords: ["accounts"] }, "spend"),
    ).toBe(0);
  });

  test("CommandDialog forwards filter and status to Command", () => {
    const markup = renderToStaticMarkup(
      <CommandDialog
        open
        query="monzo"
        onQueryChange={() => {}}
        pages={[]}
        onPagesChange={() => {}}
        status="loading"
        filter={(item, query) =>
          item.value.startsWith("source:") ? 1 : fuzzyCommandFilter(item, query)
        }
      >
        <CommandInput />
        <CommandEmpty>Nothing found</CommandEmpty>
        <CommandList>
          <CommandItem value="home" label="Home">
            Home
          </CommandItem>
          <CommandItem value="source:global:tx-1" label="Tesco Extra">
            Tesco Extra
          </CommandItem>
        </CommandList>
      </CommandDialog>,
    );
    expect(markup).toMatch(/data-slot="command"[^>]*data-loading=""/);
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toMatch(/id="[^"]*-option-home"[^>]*hidden=""/);
    expect(markup).not.toMatch(/id="[^"]*-option-source:global:tx-1"[^>]*hidden=""/);
    expect(markup).not.toContain("Nothing found");
  });
});
