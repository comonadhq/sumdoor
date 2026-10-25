import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { toPlainText } from "@react-email/render";
import { renderAuthTemplates, TEMPLATES_DIR } from "./render-auth";

const rendered = await renderAuthTemplates();
const CONFIG: unknown = Bun.TOML.parse(
  readFileSync(resolve(TEMPLATES_DIR, "../config.toml"), "utf8"),
);

function isTable(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function at(node: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((value, key) => (isTable(value) ? value[key] : undefined), node);
}

function byFile<T>(read: (html: string) => T): Record<string, T> {
  return Object.fromEntries([...rendered].map(([file, html]) => [file, read(html)]));
}

describe("email:auth", () => {
  const committed = new Map(
    readdirSync(TEMPLATES_DIR).map((file) => [
      file,
      readFileSync(join(TEMPLATES_DIR, file), "utf8"),
    ]),
  );

  test("the committed templates folder holds exactly what email:auth renders now", () => {
    expect(committed).toEqual(new Map(rendered));
  });

  test("planted: a committed template edited by hand no longer matches", () => {
    const edited = new Map(committed);
    edited.set("magic_link.html", `${committed.get("magic_link.html")}\n`);
    expect(edited).not.toEqual(new Map(rendered));
  });
});

test("config.toml points each GoTrue template at its rendered file", () => {
  const sections = at(CONFIG, ["auth", "email", "template"]);
  const paths = isTable(sections)
    ? Object.fromEntries(
        Object.entries(sections).map(([name, section]) => [name, at(section, ["content_path"])]),
      )
    : {};
  expect(paths).toEqual({
    email_change: "./supabase/templates/email_change.html",
    magic_link: "./supabase/templates/magic_link.html",
    reauthentication: "./supabase/templates/reauthentication.html",
  });
});

test("no subject in config.toml is empty or carries a GoTrue variable", () => {
  const sections = at(CONFIG, ["auth", "email", "template"]);
  const subjects = isTable(sections)
    ? Object.values(sections).map((section) => at(section, ["subject"]))
    : [];
  expect(subjects).toHaveLength(rendered.size);
  expect(subjects.filter((s) => typeof s !== "string" || s === "" || s.includes("{{"))).toEqual([]);
});

test("each template uses only the GoTrue variables its own mail carries", () => {
  expect(byFile((html) => [...new Set(html.match(/\{\{[^}]*\}\}/g))].sort())).toEqual({
    "email_change.html": ["{{.NewEmail}}", "{{.Token}}"],
    "magic_link.html": ["{{.SiteURL}}", "{{.TokenHash}}", "{{.Token}}"],
    "reauthentication.html": ["{{.Token}}"],
  });
});

test("each template shows its code as the first line of text, after the hidden preview", () => {
  expect(byFile((html) => toPlainText(html).trimStart().split("\n")[0])).toEqual({
    "email_change.html": "{{.Token}}",
    "magic_link.html": "{{.Token}}",
    "reauthentication.html": "{{.Token}}",
  });
});

test("only the sign-in code links anywhere, to /verify with the token hash", () => {
  expect(byFile((html) => [...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href))).toEqual({
    "email_change.html": [],
    "magic_link.html": ["{{.SiteURL}}/verify?token_hash={{.TokenHash}}"],
    "reauthentication.html": [],
  });
});

test("each mail has one hidden preview, and no preview carries a GoTrue variable", () => {
  const previews = byFile((html) =>
    [...html.matchAll(/<div\s+data-skip-in-text="true"[^>]*>([^<]*)<\/div>/g)].map(([, text]) =>
      /\{\{/.test(text ?? "{{"),
    ),
  );
  expect(previews).toEqual({
    "email_change.html": [false],
    "magic_link.html": [false],
    "reauthentication.html": [false],
  });
});
