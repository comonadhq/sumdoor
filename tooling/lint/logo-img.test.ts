import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkLogos, scanRepository } from "./logo-img";

const REPO_ROOT = join(import.meta.dir, "..", "..");

test("[control:ui-logo-lint] refuse optimised images and logos on authentication routes", () => {
  expect(
    checkLogos(
      "apps/dashboard/src/app/(public)/login/page.tsx",
      'import {LogoImg} from "@sumdoor/ui/components/logo-img"; export const X = () => <LogoImg name="A" size={32}/>;',
    ),
  ).toEqual(["logos are forbidden on authentication routes"]);
  expect(
    checkLogos(
      "apps/dashboard/src/app/[locale]/(app)/oauth/authorize/page.tsx",
      'import {LogoImg} from "@sumdoor/ui/components/logo-img"; export const X = () => <LogoImg name="A" size={32}/>;',
    ),
  ).toEqual(["logos are forbidden on authentication routes"]);
  expect(
    checkLogos(
      "apps/dashboard/src/app/[locale]/(public)/verify/page.tsx",
      'export const X = () => <img src="/brand/mark.svg" alt="Sumdoor" />;',
    ),
  ).toEqual(["logos are forbidden on authentication routes"]);
  expect(
    checkLogos(
      "apps/dashboard/src/app/[locale]/(public)/login/page.tsx",
      'export const note = "plain <img> is discussed in docs, not rendered here";',
    ),
  ).toEqual([]);
  expect(
    checkLogos(
      "packages/ui/src/components/example.tsx",
      'import Mark from "next/image"; export const X = () => <Mark src="/logo.svg"/>;',
    ),
  ).toEqual(["next/image is forbidden in financial UI"]);
  expect(
    checkLogos(
      "apps/dashboard/src/components/reexport.ts",
      'export { default } from "next/image";',
    ),
  ).toEqual(["next/image is forbidden in financial UI"]);
  expect(
    checkLogos(
      "apps/dashboard/src/components/lazy.ts",
      'export const load = () => import("next/image");',
    ),
  ).toEqual(["next/image is forbidden in financial UI"]);
  expect(checkLogos("apps/dashboard/src/components/broken.tsx", "export const = ;")).toEqual([
    "cannot parse logo source",
  ]);
  expect(
    checkLogos(
      "apps/dashboard/src/components/account.tsx",
      'import {LogoImg} from "@sumdoor/ui/components/logo-img"; export const X = () => <LogoImg name="A" size={32}/>;',
    ),
  ).toEqual([]);
});

test("live repository scan passes on packages/ui and apps/dashboard and catches planted violations", () => {
  const real = scanRepository(REPO_ROOT);
  expect(real.files).toBeGreaterThan(0);
  expect(real.problems).toEqual([]);

  const fixture = mkdtempSync(join(tmpdir(), "sumdoor-logo-scan-"));
  try {
    mkdirSync(join(fixture, "packages/ui/src/components"), { recursive: true });
    mkdirSync(join(fixture, "apps/dashboard/src/app/[locale]/(app)/oauth/authorize"), {
      recursive: true,
    });
    writeFileSync(
      join(fixture, "packages/ui/src/components/bad.tsx"),
      'import Image from "next/image"; export const Bad = () => <Image src="/a.png" alt="a" />;',
    );
    writeFileSync(
      join(fixture, "apps/dashboard/src/app/[locale]/(app)/oauth/authorize/page.tsx"),
      'import { LogoImg } from "@sumdoor/ui/components/logo-img"; export const Page = () => <LogoImg name="A" size={32} />;',
    );
    const planted = scanRepository(fixture);
    expect(planted.files).toBe(2);
    expect(planted.problems).toEqual([
      "apps/dashboard/src/app/[locale]/(app)/oauth/authorize/page.tsx: logos are forbidden on authentication routes",
      "packages/ui/src/components/bad.tsx: next/image is forbidden in financial UI",
    ]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
