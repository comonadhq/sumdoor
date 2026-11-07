import type { GateReport, Sources } from "./source";
import { LANE_MINUTES } from "./stack/lanes";
export function checkMigrations(files: Sources): GateReport {
  const diagnostics: string[] = [];
  const versions = new Set<string>();
  for (const [path, text] of files) {
    if (!path.startsWith("packages/supabase/supabase/migrations/") || !path.endsWith(".sql"))
      continue;
    const version = /\/(\d{14})_[a-z0-9_]+\.sql$/.exec(path)?.[1];
    if (!version) {
      diagnostics.push(`${path}: expected a 14-digit migration version`);
      continue;
    }
    if (versions.has(version)) diagnostics.push(`${version}: duplicate migration version`);
    versions.add(version);
    const parts = [
      version.slice(0, 4),
      version.slice(4, 6),
      version.slice(6, 8),
      version.slice(8, 10),
      version.slice(10, 12),
      version.slice(12),
    ].map(Number);
    const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = parts;
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() + 1 !== month ||
      date.getUTCDate() !== day ||
      date.getUTCHours() !== hour ||
      date.getUTCMinutes() !== minute ||
      second !== 0
    )
      diagnostics.push(`${path}: invalid migration timestamp or nonzero seconds`);
    const lane = /^-- stack lane: (a|b|c|ops)$/.exec(text.split("\n")[0] ?? "")?.[1];
    if (!lane) diagnostics.push(`${path}: missing exact stack lane header`);
    else if (Math.floor(minute / 10) !== LANE_MINUTES[lane])
      diagnostics.push(`${path}: minute ${version.slice(10, 12)} is outside lane ${lane}'s decade`);
  }
  return { diagnostics, pending: [] };
}
