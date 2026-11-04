import { expect, test } from "bun:test";
import { checkDependencies } from "./workspace-deps";

test("[control:dependency-icons] manifests refuse alternate icon packages", () => {
  expect(
    checkDependencies(
      new Map([["packages/ui/package.json", '{"dependencies":{"react-icons":"1.0.0"}}']]),
    ).diagnostics,
  ).toEqual(["packages/ui/package.json: refused dependency react-icons"]);
});
test("[control:dependency-classes] aliases, catalogues and dashboard database packages cannot bypass refusals", () => {
  expect(
    checkDependencies(
      new Map([
        ["package.json", '{"workspaces":{"catalog":{"tailwindcss":"3.4.19"}}}'],
        [
          "packages/ui/package.json",
          '{"dependencies":{"icons":"npm:@radix-ui/react-icons@1.0.0","tailwindcss":"catalog:"}}',
        ],
        ["apps/dashboard/package.json", '{"dependencies":{"postgres":"3.4.9"}}'],
        ["tooling/never-build.txt", "dep bullmq | no worker"],
        ["apps/api/package.json", '{"devDependencies":{"queue":"npm:bullmq@5"}}'],
      ]),
    ).diagnostics,
  ).toEqual([
    "packages/ui/package.json: refused dependency @radix-ui/react-icons",
    "packages/ui/package.json: Tailwind major 3 is refused",
    "apps/dashboard/package.json: refused dependency postgres",
    "apps/api/package.json: refused dependency bullmq",
  ]);
  expect(
    checkDependencies(
      new Map([
        [
          "packages/ui/package.json",
          '{"dependencies":{"lucide-react":"1.55.0","tailwindcss":"4.3.3"}}',
        ],
      ]),
    ).diagnostics,
  ).toEqual([]);
});
