import { deepStrictEqual } from "node:assert";

import { committedRows } from "./src/db";
import { login } from "./src/login";
import { type User, withSpace } from "./src/space";

export { login, withSpace };
export type { User };

export type Rows = Awaited<ReturnType<typeof committedRows>>;
export type Smoke = Parameters<typeof withSpace>[0] &
  Parameters<typeof login>[1] & {
    importStatement(): Promise<string>;
    snapshot: Parameters<typeof committedRows>[0];
    replay(): Promise<void>;
    reports(user: User, rows: Rows, batch: string): Promise<void>;
  };

async function csvToReports(smoke: Smoke) {
  await withSpace(smoke, async (user, space) => {
    await login(user.email, smoke);
    const batch = await smoke.importStatement();
    const rows = await committedRows(smoke.snapshot, space, batch);
    await smoke.replay();
    deepStrictEqual(await committedRows(smoke.snapshot, space, batch), rows);
    await smoke.reports(user, rows, batch);
  });
}

export function registerSankey(register: (name: string, run: typeof csvToReports) => void) {
  register("CSV to Flow and Home on four Doors", csvToReports);
}

interface Graph {
  nodes: { id: string; column: string; amountMinor: number }[];
  links: { source: string; target: string; amountMinor: number }[];
}

export function assertAllocation({ nodes, links }: Graph) {
  const ids = new Set(nodes.map((node) => node.id));
  deepStrictEqual(ids.size, nodes.length);
  for (const { source, target } of links) {
    deepStrictEqual(ids.has(source) && ids.has(target), true);
  }
  let sources = 0;
  let sinks = 0;
  for (const node of nodes) {
    const incoming = links.filter((link) => link.target === node.id);
    const outgoing = links.filter((link) => link.source === node.id);
    const sum = (edges: Graph["links"]) =>
      edges.reduce((total, edge) => total + edge.amountMinor, 0);
    if (node.column === "source") {
      deepStrictEqual(incoming.length, 0);
      sources += node.amountMinor;
    } else deepStrictEqual(sum(incoming), node.amountMinor);
    if (outgoing.length) deepStrictEqual(sum(outgoing), node.amountMinor);
    else sinks += node.amountMinor;
  }
  deepStrictEqual([sources, sinks], [4200, 4200]);
}
