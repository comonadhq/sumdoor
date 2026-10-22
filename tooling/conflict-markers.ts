import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listFiles } from "./never-name";

const OPEN = /^<{7}(?: |$)/;
const BASE = /^\|{7}(?: |$)/;
const SPLIT = /^={7}$/;
const CLOSE = /^>{7}(?: |$)/;

/** The listed regular files that hold no NUL byte, as text. */
export function readTextFiles(root: string): Map<string, string> {
  const texts = new Map<string, string>();
  for (const file of new Set(listFiles(root))) {
    const path = join(root, file);
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) continue;
    const bytes = readFileSync(path);
    if (!bytes.includes(0)) texts.set(file, bytes.toString("utf8"));
  }
  return texts;
}

/**
 * Each line that opens or closes a merge conflict reds. A base or split marker reds only inside an
 * open conflict, because seven `=` alone underline a Markdown heading.
 */
export function checkConflictMarkers(texts: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [file, text] of texts) {
    let open = false;
    for (const [index, raw] of text.split("\n").entries()) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      const opens = OPEN.test(line);
      const closes = CLOSE.test(line);
      if (opens || closes || (open && (BASE.test(line) || SPLIT.test(line)))) {
        problems.push(`${file}:${index + 1}: conflict marker "${line.slice(0, 7)}"`);
      }
      if (opens) open = true;
      if (closes) open = false;
    }
  }
  return problems;
}
