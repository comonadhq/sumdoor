import { translateDocs as t } from "@sumdoor/i18n/docs";

import { openapi } from "../../../lib/inventory";
import { Scalar } from "./scalar";

export const metadata = { title: t("docs.rest.title") };

export default function RestPage() {
  return <Scalar content={JSON.stringify(openapi)} />;
}
