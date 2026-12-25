import { describe, expect, test } from "bun:test";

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
