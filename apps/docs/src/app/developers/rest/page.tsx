import { openapi } from "../../../lib/inventory";
import { Scalar } from "./scalar";

export const metadata = { title: "REST reference" };

export default function RestPage() {
  return <Scalar content={JSON.stringify(openapi)} />;
}
