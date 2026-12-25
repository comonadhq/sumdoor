import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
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
    expect(commandMarkup).toContain("data-empty:py-6");
    expect(commandMarkup).not.toMatch(/class="[^"]*(?:^|\s)py-6(?:\s|")/);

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
});
