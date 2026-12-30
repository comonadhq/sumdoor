import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const page = (slug: string) =>
  readFileSync(resolve(import.meta.dir, "../../content/docs", slug + ".mdx"), "utf8");

test("[control:S9-EXAMPLES] only synthetic examples appear in either guide", () => {
  const guides = [page("doors"), page("developers")];
  for (const guide of guides) {
    expect(guide).not.toMatch(
      /sumdoor_(pat|at|rt)_|[\w.-]+@[\w.-]+\.[a-z]+|\b[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|\b\d{7,}\b/i,
    );
  }
  const examples = guides.flatMap((text) =>
    Array.from(text.matchAll(/```\w*\n([\s\S]*?)\n```/g), (match) => match[1]),
  );
  expect(examples).toEqual([
    "sumdoor auth login\nsumdoor profile get --json",
    "GET /v1/reports/sankey\nAuthorization: Bearer <example-only>",
    '{"candidateId":"<candidate>","choice":"<survivor>"}',
  ]);
});
