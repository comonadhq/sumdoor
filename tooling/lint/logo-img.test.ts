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
      "packages/ui/src/components/example.tsx",
      'import Mark from "next/image"; export const X = () => <Mark src="/logo.svg"/>;',
    ),
  ).toEqual(["next/image is forbidden in financial UI"]);
  expect(
    checkLogos(
      "apps/dashboard/src/components/account.tsx",
      'import {LogoImg} from "@nech/ui/components/logo-img"; export const X = () => <LogoImg name="A" size={32}/>;',
    ),
  ).toEqual([]);
});
