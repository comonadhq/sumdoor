import { expect, test } from "bun:test";
import { checkLogos } from "./logo-img";

test("[control:ui-logo-lint] refuse optimised images and logos on authentication routes", () => {
  expect(
    checkLogos(
      "apps/dashboard/src/app/(public)/login/page.tsx",
      'import {LogoImg} from "@nech/ui/components/logo-img"; export const X = () => <LogoImg name="A" size={32}/>;',
    ),
  ).toEqual(["logos are forbidden on authentication routes"]);
  expect(
    checkLogos(
      "apps/dashboard/src/app/[locale]/(app)/oauth/authorize/page.tsx",
      'import {LogoImg} from "@nech/ui/components/logo-img"; export const X = () => <LogoImg name="A" size={32}/>;',
    ),
  ).toEqual(["logos are forbidden on authentication routes"]);
  expect(
    checkLogos(
      "apps/dashboard/src/app/[locale]/(public)/verify/page.tsx",
      'export const X = () => <img src="/brand/mark.svg" alt="Nech" />;',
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
      'import {LogoImg} from "@nech/ui/components/logo-img"; export const X = () => <LogoImg name="A" size={32}/>;',
    ),
  ).toEqual([]);
});
