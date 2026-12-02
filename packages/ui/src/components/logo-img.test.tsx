import { expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { EmptyState } from "./empty-state";
import { Kbd } from "./kbd";
import { LogoImg } from "./logo-img";

test("[control:ui-logo] logos retain privacy attributes and a named monogram", () => {
  const markup = renderToStaticMarkup(<LogoImg src="/synthetic.svg" name="North Bank" size={32} />);
  expect(markup).toContain('loading="lazy"');
  expect(markup).toContain('referrerPolicy="origin"');
  expect(markup).toContain('width="32" height="32" alt="North Bank"');
  expect(renderToStaticMarkup(<LogoImg name="North Bank" size={32} />)).toMatch(
    /aria-label="North Bank">NB/,
  );
  expect(() => renderToStaticMarkup(<LogoImg name="North" size={129} />)).toThrow("128");
});

test("[control:ui-empty] empty variants retain an action and keyboard hints use kbd semantics", () => {
  const markup = renderToStaticMarkup(
    <EmptyState
      variant="no_match"
      title="Nothing matches"
      body="Choose another filter."
      action={<button type="button">Clear filters</button>}
    />,
  );
  expect(markup).toContain('data-variant="no_match"');
  expect(markup).toContain(">Nothing matches</h3>");
  expect(markup).toContain(">Clear filters</button>");
  expect(renderToStaticMarkup(<Kbd label="Command K">⌘ K</Kbd>)).toMatch(/aria-label="Command K"/);
});
