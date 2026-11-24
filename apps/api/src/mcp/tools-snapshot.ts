import { buildRegistry } from "../api/registry";
import { mcpDescriptors } from "../api/translate";
import { appRouter } from "../trpc/routers/_app";

export const TOOLS_SNAPSHOT = new URL("./tools.snapshot.json", import.meta.url);

export const snapshotTools = () => mcpDescriptors(buildRegistry(appRouter));

if (import.meta.main) {
  await Bun.write(TOOLS_SNAPSHOT, `${JSON.stringify(snapshotTools(), null, 2)}\n`);
}
