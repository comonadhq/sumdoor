import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@sumdoor/ui/components/table";
import type { TokenGalleryRow, TokenGroup } from "@sumdoor/ui/styles/gallery";

const GROUP_ORDER: readonly TokenGroup[] = [
  "surfaces",
  "status",
  "money",
  "charts",
  "sidebar",
  "layout",
];

const GROUP_HEADING: Readonly<Record<TokenGroup, string>> = {
  surfaces: "Surfaces, text, borders",
  status: "Status",
  money: "Money and flow",
  charts: "Charts",
  sidebar: "Sidebar aliases",
  layout: "Radius and elevation",
};

export function tokenNamesInGallery(rows: readonly TokenGalleryRow[]): string[] {
  return rows.map((row) => row.name).sort();
}

export function diffTokenSets(
  expected: readonly string[],
  actual: readonly string[],
): { readonly missing: string[]; readonly extra: string[] } {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const missing = [...expectedSet].filter((name) => !actualSet.has(name)).sort();
  const extra = [...actualSet].filter((name) => !expectedSet.has(name)).sort();
  return { missing, extra };
}

export function TokenTable({ rows }: { readonly rows: readonly TokenGalleryRow[] }) {
  const grouped = new Map<TokenGroup, TokenGalleryRow[]>();
  for (const group of GROUP_ORDER) grouped.set(group, []);
  for (const row of rows) {
    grouped.get(row.group)?.push(row);
  }

  return (
    <div data-slot="token-table" className="space-y-6">
      {GROUP_ORDER.map((group) => {
        const items = grouped.get(group) ?? [];
        if (items.length === 0) return null;
        return (
          <div key={group} className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {GROUP_HEADING[group]} ({items.length})
            </h3>
            <div className="border border-border">
              <Table containerLabel={`${GROUP_HEADING[group]} (${items.length})`}>
                <TableHeader>
                  <TableRow>
                    <TableHead>Token</TableHead>
                    <TableHead>Swatch</TableHead>
                    <TableHead>Light</TableHead>
                    <TableHead>Dark</TableHead>
                    <TableHead>Measured contrast (lowest)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((row) => (
                    <TableRow key={row.name} data-token={row.name}>
                      <TableCell className="font-mono text-xs">{row.name}</TableCell>
                      <TableCell>
                        {row.isColor ? (
                          <span
                            aria-hidden="true"
                            className="inline-block size-5 rounded-md border border-border align-middle"
                            style={{ backgroundColor: `var(${row.name})` }}
                          />
                        ) : (
                          <span className="text-xs text-muted-foreground">non-colour</span>
                        )}
                      </TableCell>
                      <TableCell className="max-w-xs whitespace-normal break-words py-2 font-mono text-xs text-muted-foreground">
                        {row.lightResolved}
                      </TableCell>
                      <TableCell className="max-w-xs whitespace-normal break-words py-2 font-mono text-xs text-muted-foreground">
                        {row.darkResolved}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        {row.contrast === null ? (
                          <span className="text-muted-foreground">surface / alias</span>
                        ) : (
                          <span>
                            L {row.contrast.lightLowest.ratio.toFixed(2)}:1 (
                            {row.contrast.lightLowest.against}) · D{" "}
                            {row.contrast.darkLowest.ratio.toFixed(2)}:1 (
                            {row.contrast.darkLowest.against}) · floor {row.contrast.floor}:1
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        );
      })}
    </div>
  );
}
