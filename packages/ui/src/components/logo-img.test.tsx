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
  expect(markup).toContain('style="width:32px;height:32px"');
  expect(markup).toContain("object-contain");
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

test("[control:B18-TAKEDOWN-UI] a takedown omits every URL, including the private override", () => {
  const props = {
    name: "𐐀 & Étoile",
    size: 128,
    domain: "example.invalid",
    brandfetchClientId: "example",
  };
  for (const src of ["/vault/signed", "/media/admin", "https://provider.invalid/icon", undefined]) {
    const html = renderToStaticMarkup(<LogoImg {...props} takenDown src={src} />);
    expect(html).toMatch(/role="img" aria-label="𐐀 &amp; Étoile">𐐀É/);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("example");
  }
});

test("[control:B18-BROWSER] only the explicit source reaches server markup, even if the caller also supplies a domain and client ID", () => {
  const props = { name: "North Bank", size: 1, domain: "example.invalid" };
  for (const brandfetchClientId of ["client/key", undefined, "  "]) {
    for (const src of ["", " ", undefined]) {
      const html = renderToStaticMarkup(
        <LogoImg {...props} src={src} brandfetchClientId={brandfetchClientId} />,
      );
      expect(html).toMatch(/aria-label="North Bank">NB/);
      expect(html).not.toContain("<img");
    }
    const html = renderToStaticMarkup(
      <LogoImg {...props} src="  /logo.webp  " brandfetchClientId={brandfetchClientId} />,
    );
    expect(html).toContain('src="/logo.webp"');
    expect(html).toContain('width="1" height="1"');
    expect(html).not.toContain("brandfetch");
  }
  for (const size of [0, 1.5, 129])
    expect(() => renderToStaticMarkup(<LogoImg {...props} size={size} />)).toThrow(RangeError);
});
