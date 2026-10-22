import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listFiles, REPO_ROOT } from "../never-name";

export type Docs = ReadonlyMap<string, string>;
export type Tree = { files: readonly string[]; docs: Docs };

export function readTexts(
  files: readonly string[],
  keep: (file: string) => boolean,
  root = REPO_ROOT,
): Docs {
  const texts = new Map<string, string>();
  for (const file of files) {
    if (!keep(file)) continue;
    const path = join(root, file);
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() === true) {
      texts.set(file, readFileSync(path, "utf8"));
    }
  }
  return texts;
}

export function readTree(root = REPO_ROOT): Tree {
  const files = [...new Set(listFiles(root))].sort();
  return { files, docs: readTexts(files, (file) => file.endsWith(".md"), root) };
}
