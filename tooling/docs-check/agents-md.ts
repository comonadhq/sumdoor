import { normalize } from "node:path";

export type Link =
  | { kind: "symlink"; target: string }
  | { kind: "not a symlink" }
  | { kind: "missing" };

const AGENTS = "AGENTS.md";
const CLAUDE = "CLAUDE.md";
// Source: B03.md Contracts, "Docs legs (S1)": "`AGENTS.md` ≤ 300 lines, `CLAUDE.md` a symlink".
const MAX_LINES = 300;

function lineCount(text: string): number {
  const lines = text.split("\n").length;
  return text.endsWith("\n") ? lines - 1 : lines;
}

export function checkAgentsMd(agents: string | undefined, claude: Link): string[] {
  const problems: string[] = [];
  if (agents === undefined) problems.push(`${AGENTS}: the file is missing`);
  else if (lineCount(agents) > MAX_LINES) {
    problems.push(
      `${AGENTS}:${MAX_LINES + 1}: ${AGENTS} has ${lineCount(agents)} lines; it holds at most ${MAX_LINES}`,
    );
  }
  const must = `it must be a symlink to ${AGENTS} (D52)`;
  switch (claude.kind) {
    case "missing":
      problems.push(`${CLAUDE}: the file is missing; ${must}`);
      break;
    case "not a symlink":
      problems.push(`${CLAUDE}: is not a symlink; ${must}`);
      break;
    case "symlink":
      if (normalize(claude.target) !== AGENTS) {
        problems.push(`${CLAUDE}: links to ${claude.target}; ${must}`);
      }
      break;
    default: {
      const unknown: never = claude;
      throw new Error(`${CLAUDE}: ${JSON.stringify(unknown)} is not a link`);
    }
  }
  return problems;
}
