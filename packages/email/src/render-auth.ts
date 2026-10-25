import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { render } from "@react-email/render";
import { createElement } from "react";
import { EmailChange } from "../emails/auth/email-change";
import { Reauthentication } from "../emails/auth/reauthentication";
import { SignInCode } from "../emails/auth/sign-in-code";

export const TEMPLATES_DIR = resolve(import.meta.dir, "../../supabase/supabase/templates");

const AUTH_TEMPLATES = [
  { name: "magic_link", Email: SignInCode },
  { name: "email_change", Email: EmailChange },
  { name: "reauthentication", Email: Reauthentication },
] as const;

export async function renderAuthTemplates(): Promise<ReadonlyMap<string, string>> {
  const files = await Promise.all(
    AUTH_TEMPLATES.map(
      async ({ name, Email }): Promise<[string, string]> => [
        `${name}.html`,
        await render(createElement(Email), { pretty: true }),
      ],
    ),
  );
  return new Map(files);
}

if (import.meta.main) {
  const files = await renderAuthTemplates();
  mkdirSync(TEMPLATES_DIR, { recursive: true });
  for (const [file, html] of files) writeFileSync(join(TEMPLATES_DIR, file), html);
  const shown = relative(process.cwd(), TEMPLATES_DIR);
  process.stdout.write(`email:auth: wrote ${[...files.keys()].join(", ")} to ${shown}\n`);
}
