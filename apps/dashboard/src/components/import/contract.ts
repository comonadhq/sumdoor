import type { AppRouter } from "@sumdoor/api/trpc";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";

type Inputs = inferRouterInputs<AppRouter>["imports"];
type Outputs = inferRouterOutputs<AppRouter>["imports"];
export type Batch = Extract<Outputs["list"], { state: "ready" }>["data"][number];
export type Kept = Outputs["undo"]["keptForReview"];
export type Mapping = Inputs["create"]["mapping"];
export type Proposal = Extract<Outputs["proposeMapping"], { state: "ready" }>["data"];
export type Preview = Outputs["preview"]["data"];
export type BatchInput = Inputs["preview"];
export interface Draft {
  readonly file: File;
  readonly proposal: Proposal;
}

export function encodeFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string")
        resolve(reader.result.slice(reader.result.indexOf(",") + 1));
      else reject(new Error("unreadable_file"));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
