"use client";

import { useCallback, useState } from "react";
import { StatusChip } from "./status-chip";

export type TokenSpec = { name: string; on?: readonly string[]; min?: number };
export type TokenGroup = { title: string; note?: string; tokens: readonly TokenSpec[] };

type Rgb = readonly [number, number, number];
type Measured = { surface: string; ratio: number };

function parseColour(computed: string): Rgb | undefined {
  const rgb = computed.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const srgb = computed.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
  if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255];
  return undefined;
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function resolve(host: HTMLElement, token: string): Rgb | undefined {
  const probe = document.createElement("span");
  probe.style.color = `var(--${token})`;
  host.appendChild(probe);
  const colour = parseColour(getComputedStyle(probe).color);
  probe.remove();
  return colour;
}

function surfaceName(surface: string): string {
  return surface === "background" ? "page" : surface;
}

function Swatch({ spec }: { spec: TokenSpec }) {
  const [value, setValue] = useState("");
  const [measured, setMeasured] = useState<readonly Measured[]>([]);
  const measure = useCallback(
    (element: HTMLSpanElement | null) => {
      if (!element) return;
      setValue(getComputedStyle(element).getPropertyValue(`--${spec.name}`).trim());
      const ink = resolve(element, spec.name);
      if (!ink || !spec.on) return;
      const rows: Measured[] = [];
      for (const surface of spec.on) {
        const paper = resolve(element, surface);
        if (paper) rows.push({ surface, ratio: contrast(ink, paper) });
      }
      setMeasured(rows);
    },
    [spec],
  );

  const lowest = Math.min(...measured.map((row) => row.ratio));
  const passes = spec.min !== undefined && lowest >= spec.min;

  return (
    <li className="flex items-start gap-2.5 py-1.5">
      <span
        ref={measure}
        aria-hidden
        style={{ background: `var(--${spec.name})` }}
        className="size-7 shrink-0 rounded-md border border-border"
      />
      <span className="flex min-w-0 flex-col">
        <code className="truncate font-mono text-foreground text-xs">--{spec.name}</code>
        <code className="tabular truncate font-mono text-[11px] text-muted-foreground">
          {value || " "}
        </code>
        {measured.length > 0 && spec.min !== undefined ? (
          <span className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
            <span className="tabular font-mono">
              {measured
                .map((row) => `${surfaceName(row.surface)} ${row.ratio.toFixed(2)}`)
                .join(" · ")}
            </span>
            <StatusChip
              tone={passes ? "quiet" : "soft"}
              variant={passes ? "positive" : "danger"}
              word={passes ? `Passes ${spec.min}:1` : `Fails ${spec.min}:1`}
            />
          </span>
        ) : null}
      </span>
    </li>
  );
}

export function TokenSwatches({ groups }: { groups: readonly TokenGroup[] }) {
  return (
    <div className="gap-6 sm:columns-2 xl:columns-3">
      {groups.map((group) => (
        <div key={group.title} className="mb-6 min-w-0 break-inside-avoid last:mb-0">
          <h4 className="mb-1 font-medium text-muted-foreground text-xs">{group.title}</h4>
          {group.note ? (
            <p className="mb-1 text-[11px] text-muted-foreground">{group.note}</p>
          ) : null}
          <ul>
            {group.tokens.map((spec) => (
              <Swatch key={spec.name} spec={spec} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
