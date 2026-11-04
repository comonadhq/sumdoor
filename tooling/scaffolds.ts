import type { Sources } from "./source";

export function deployFilterNotes(workflow: string, changed: readonly string[]): readonly string[] {
  if (workflow === "")
    return ["deploy-filters advisory until B04/S4: production workflow not built"];
  if (
    changed.some((path) => path.startsWith("packages/supabase/supabase/migrations/")) &&
    !/migrate/.test(workflow)
  )
    return ["deploy-filters advisory until B04/S4: migration-only changes do not select migrate"];
  return [];
}
export function workflowNotes(workflow: string, fly: string): readonly string[] {
  if (workflow === "")
    return ["workflow-parity advisory until B04/S4: production workflow not built"];
  return [
    ...(/deploy-/.test(workflow) &&
    !/needs:\s*(?:\[[^\]]*\bmigrate\b[^\]]*\]|migrate)/.test(workflow)
      ? ["workflow-parity advisory until B04/S4: deployment lacks migrate dependency"]
      : []),
    ...(/release_command\s*=/.test(fly)
      ? [
          "workflow-parity advisory until B04/S4: Fly release_command duplicates migration ownership",
        ]
      : []),
  ];
}
export function scaffoldNotes(files: Sources): readonly string[] {
  const workflow = files.get(".github/workflows/production.yml") ?? "";
  return [
    ...deployFilterNotes(workflow, [...files.keys()]),
    ...workflowNotes(workflow, files.get("apps/api/fly.toml") ?? ""),
  ];
}
