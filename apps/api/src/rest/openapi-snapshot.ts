import { buildRegistry } from "../api/registry";
import { openApiDocument } from "../api/translate";
import { appRouter } from "../trpc/routers/_app";

// Source: docs/DEPLOYMENT.md §5, the production SUMDOOR_API_URL.
const SNAPSHOT_SERVER = "https://api.sumdoor.com";

export const OPENAPI_SNAPSHOT = new URL("../__snapshots__/openapi.json", import.meta.url);

export const snapshotDocument = () => openApiDocument(buildRegistry(appRouter), SNAPSHOT_SERVER);

if (import.meta.main) {
  await Bun.write(OPENAPI_SNAPSHOT, `${JSON.stringify(snapshotDocument(), null, 2)}\n`);
}
