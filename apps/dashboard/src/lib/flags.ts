import { customSankey } from "@sumdoor/permissions/flags";
import { flag } from "flags/next";

export const customSankeyEnabled = flag<boolean>({
  key: customSankey.key,
  defaultValue: customSankey.default,
  decide: () => customSankey.default,
});
