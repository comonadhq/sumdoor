import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listFiles, REPO_ROOT } from "../never-name";

export type Docs = ReadonlyMap<string, string>;
export type Tree = { files: readonly string[]; docs: Docs };

export function readTree(root = REPO_ROOT): Tree {
  const files = [...new Set(listFiles(root))].sort();
  const docs = new Map<string, string>();
  for (const file of files) {
    if (!file.endsWith(".md")) continue;
    const path = join(root, file);
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() === true) {
      docs.set(file, readFileSync(path, "utf8"));
    }
  }
  return { files, docs };
}
