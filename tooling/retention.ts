import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { rowCells, section } from "./markdown";
import type { GateReport, Sources } from "./source";

const rule = z.strictObject({
  keep: z.string().regex(/^(?:space_life|global|P\d+[DMY])$/),
  from: z.string().optional(),
  where: z.record(z.string(), z.string()).optional(),
  action: z.union([z.literal("delete"), z.strictObject({ null: z.array(z.string()).min(1) })]),
  objects: z.string().optional(),
  keep_latest_per: z.string().optional(),
});
const retention = z.strictObject({ rules: z.array(rule).min(1), export: z.boolean() });
type Retention = z.infer<typeof retention>;

function scheduleClause(text: string): Retention | undefined {
  const parts = text
    .replace(/`/g, "")
    .trim()
    .split(/\s*·\s*/);
  const schedule = parts[0];
  const exportPart = parts[1];
  if (!schedule || parts.length !== 2 || (exportPart !== "export" && exportPart !== "no export"))
    return undefined;
  const deletion =
    /^(.*)(?:,|;) delete(?: with objects = ([a-z_]+))?(?:; space_id, before and after nulled at erasure by private\.redact_platform_audit \(B31\))?$/.exec(
      schedule,
    );
  const basis = deletion?.[1];
  if (!basis) return undefined;
  const objects = deletion?.[2];
  const objectRule = objects === undefined ? {} : { objects };
  const exported = exportPart === "export";
  if (basis === "space_life" || basis === "global")
    return { rules: [{ keep: basis, action: "delete", ...objectRule }], export: exported };
  const expiry =
    /^revoked: (P\d+[DMY]) from ([a-z_]+); not revoked with an expiry: (P\d+[DMY]) from ([a-z_]+); neither: space_life$/.exec(
      basis,
    );
  const otherwise =
    /^revoked: (P\d+[DMY]) from ([a-z_]+); otherwise (P\d+[DMY]) from ([a-z_]+)$/.exec(basis);
  const revoked = expiry ?? otherwise;
  if (revoked?.[1] && revoked[2] && revoked[3] && revoked[4])
    return {
      rules: [
        {
          keep: revoked[1],
          from: revoked[2],
          where: { revoked_at: "not_null" },
          action: "delete",
          ...objectRule,
        },
        {
          keep: revoked[3],
          from: revoked[4],
          where: expiry ? { revoked_at: "null", expires_at: "not_null" } : { revoked_at: "null" },
          action: "delete",
          ...objectRule,
        },
        ...(expiry
          ? [
              {
                keep: "space_life",
                where: { revoked_at: "null", expires_at: "null" },
                action: "delete" as const,
                ...objectRule,
              },
            ]
          : []),
      ],
      export: exported,
    };
  const timed = /^(P\d+[DMY]) from ([a-z_]+)$/.exec(basis);
  if (timed?.[1] && timed[2])
    return {
      rules: [{ keep: timed[1], from: timed[2], action: "delete", ...objectRule }],
      export: exported,
    };
  return undefined;
}

type SqlToken =
  | { readonly kind: "word" | "identifier" | "symbol"; readonly value: string }
  | { readonly kind: "literal"; readonly value: string | undefined };
type SqlStatement = { readonly text: string; readonly tokens: readonly SqlToken[] };

function sqlStatements(text: string): readonly SqlStatement[] {
  const statements: SqlStatement[] = [];
  let statement = "";
  let tokens: SqlToken[] = [];
  for (let index = 0; index < text.length; ) {
    const char = text[index];
    if (char === undefined) break;
    if (text.startsWith("--", index)) {
      const end = text.indexOf("\n", index + 2);
      index = end < 0 ? text.length : end;
      statement += " ";
    } else if (text.startsWith("/*", index)) {
      let depth = 1;
      index += 2;
      while (depth > 0 && index < text.length) {
        if (text.startsWith("/*", index)) {
          depth += 1;
          index += 2;
        } else if (text.startsWith("*/", index)) {
          depth -= 1;
          index += 2;
        } else index += 1;
      }
      if (depth !== 0) throw new Error("retention: unterminated SQL comment");
      statement += " ";
    } else if (char === "'" || char === '"') {
      const start = index;
      const escaped = char === "'" && /(?:^|\W)e$/i.test(statement);
      index += 1;
      let closed = false;
      while (index < text.length) {
        if (escaped && text[index] === "\\") {
          index += 2;
          continue;
        }
        if (text[index] !== char) {
          index += 1;
          continue;
        }
        if (text[index + 1] === char) {
          index += 2;
          continue;
        }
        index += 1;
        closed = true;
        break;
      }
      if (!closed) throw new Error("retention: unterminated SQL quote");
      const raw = text.slice(start, index);
      statement += raw;
      tokens.push(
        char === '"'
          ? { kind: "identifier", value: raw.slice(1, -1).replace(/""/g, '"') }
          : {
              kind: "literal",
              value:
                escaped || raw.includes("\\") ? undefined : raw.slice(1, -1).replace(/''/g, "'"),
            },
      );
    } else if (char === "$" && /^\$(?:[a-z_][a-z0-9_]*)?\$/i.test(text.slice(index))) {
      const marker = /^\$(?:[a-z_][a-z0-9_]*)?\$/i.exec(text.slice(index))?.[0];
      if (marker === undefined) throw new Error("retention: missing SQL dollar marker");
      const end = text.indexOf(marker, index + marker.length);
      if (end < 0) throw new Error("retention: unterminated SQL dollar quote");
      statement += text.slice(index, end + marker.length);
      tokens.push({ kind: "literal", value: text.slice(index + marker.length, end) });
      index = end + marker.length;
    } else if (char === ";") {
      if (statement.trim()) statements.push({ text: statement.trim(), tokens });
      statement = "";
      tokens = [];
      index += 1;
    } else if (/[a-z_]/i.test(char)) {
      const start = index;
      index += 1;
      while (index < text.length && /[a-z0-9_$]/i.test(text[index] ?? "")) index += 1;
      const value = text.slice(start, index);
      statement += value;
      tokens.push({ kind: "word", value });
    } else {
      statement += char;
      if (!/\s/.test(char)) tokens.push({ kind: "symbol", value: char });
      index += 1;
    }
  }
  if (statement.trim()) statements.push({ text: statement.trim(), tokens });
  return statements;
}

function unresolvedConfigurationEffect(tokens: readonly SqlToken[]): boolean {
  for (const [index, token] of tokens.entries()) {
    const name = token.kind === "word" ? token.value.toLowerCase() : token.value;
    if (
      (token.kind !== "word" && token.kind !== "identifier") ||
      name !== "set_config" ||
      tokens[index + 1]?.kind !== "symbol" ||
      tokens[index + 1]?.value !== "("
    )
      continue;
    const key = tokens[index + 2];
    const separator = tokens[index + 3];
    if (
      key?.kind !== "literal" ||
      key.value === undefined ||
      separator?.kind !== "symbol" ||
      separator.value !== "," ||
      ["search_path", "role", "session_authorization"].includes(key.value.toLowerCase())
    )
      return true;
  }
  return false;
}

type SchemaDirective =
  | { readonly kind: "unrelated" }
  | { readonly kind: "invalidate" }
  | { readonly kind: "path"; readonly local: boolean; readonly value: string | undefined };

function schemaDirective(statement: string, tokens: readonly SqlToken[]): SchemaDirective {
  const [command, operation, ...trailingTokens] = tokens;
  if (command?.kind === "word" && command.value.toLowerCase() === "discard") {
    const resourceOnly =
      operation?.kind === "word" &&
      ["plans", "sequences", "temp", "temporary"].includes(operation.value.toLowerCase()) &&
      trailingTokens.length === 0;
    return { kind: resourceOnly ? "unrelated" : "invalidate" };
  }
  if (!/^(?:set|reset)\b/i.test(statement)) return { kind: "unrelated" };
  const key = String.raw`(?:"(?:[^"\n]|"")*"|[a-z_][a-z0-9_.]*(?=$|[\s=']))`;
  const decode = (name: string): string =>
    (name.startsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name).toLowerCase();
  if (/^reset\b/i.test(statement)) {
    const name = new RegExp(`^reset\\b\\s*(${key})\\s*$`, "i").exec(statement)?.[1];
    return name === undefined ||
      ["search_path", "role", "session_authorization", "all"].includes(decode(name))
      ? { kind: "invalidate" }
      : { kind: "unrelated" };
  }
  if (/^set\b\s+session\s+authorization\b/i.test(statement)) return { kind: "invalidate" };
  const qualifier =
    operation?.kind === "word" &&
    ["local", "session"].includes(operation.value.toLowerCase()) &&
    tokens[2]?.value !== "."
      ? operation.value.toLowerCase()
      : undefined;
  const parameter = statement.replace(
    qualifier === undefined ? /^set\b\s*/i : /^set\b\s*(?:local|session)\b\s*/i,
    "",
  );
  const parsed = new RegExp(`^(${key})([\\s\\S]*)$`, "i").exec(parameter);
  const rawName = parsed?.[1];
  if (!parsed || rawName === undefined) return { kind: "invalidate" };
  const name = decode(rawName);
  if (["role", "session_authorization"].includes(name)) return { kind: "invalidate" };
  if (name !== "search_path" && name !== "schema") return { kind: "unrelated" };
  const tail = parsed[2]?.trim() ?? "";
  const value = name === "schema" ? tail : /^(?:=\s*|to\b\s*)([\s\S]+)$/i.exec(tail)?.[1];
  return { kind: "path", local: qualifier === "local", value };
}

type TransactionEffect =
  | { readonly kind: "unrelated" | "begin" | "uncertain" }
  | { readonly kind: "finish"; readonly outcome: "commit" | "rollback"; readonly chain: boolean };
type TransactionContext =
  | { readonly kind: "idle" | "unknown" }
  | { readonly kind: "active"; readonly schema: string | undefined };

function transactionEffect(tokens: readonly SqlToken[]): TransactionEffect {
  const words = tokens.map((token) =>
    token.kind === "word" ? token.value.toLowerCase() : undefined,
  );
  const command = words[0];
  if (command === "begin" || (command === "start" && words[1] === "transaction"))
    return { kind: "begin" };
  if (
    command === "savepoint" ||
    command === "release" ||
    (command === "prepare" && words[1] === "transaction")
  )
    return { kind: "uncertain" };
  const rollback = command === "rollback" || command === "abort";
  if (!rollback && command !== "commit" && command !== "end") return { kind: "unrelated" };
  let tail = words.slice(1);
  if (tail[0] === "work" || tail[0] === "transaction") tail = tail.slice(1);
  const outcome = rollback ? "rollback" : "commit";
  if (tail.length === 0) return { kind: "finish", outcome, chain: false };
  if (tail.length === 2 && tail[0] === "and" && tail[1] === "chain")
    return { kind: "finish", outcome, chain: true };
  if (tail.length === 3 && tail[0] === "and" && tail[1] === "no" && tail[2] === "chain")
    return { kind: "finish", outcome, chain: false };
  return { kind: "uncertain" };
}

function retentionTables(files: Sources): {
  readonly declared: ReadonlySet<string>;
  readonly comments: ReadonlyMap<string, readonly string[]>;
  readonly diagnostics: readonly string[];
} {
  const declared = new Set<string>();
  const comments = new Map<string, string[]>();
  const diagnostics: string[] = [];
  const identifier = String.raw`(?:"[a-z_][a-z0-9_]*"|[a-z_][a-z0-9_]*)`;
  const create = new RegExp(
    `^create\\s+(?:unlogged\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?(${identifier})(?:\\s*\\.\\s*(${identifier}))?(?=\\s|\\()`,
    "i",
  );
  const comment = new RegExp(
    `^comment\\s+on\\s+table\\s+(${identifier})(?:\\s*\\.\\s*(${identifier}))?\\s+is\\s+'((?:[^']|'')*)'\\s*$`,
    "i",
  );
  const decode = (value: string): string =>
    value.startsWith('"') ? value.slice(1, -1) : value.toLowerCase();
  let sessionSchema: string | undefined = "public";
  let localSchema: string | undefined;
  let localActive = false;
  let transaction: TransactionContext = { kind: "idle" };
  for (const [path, text] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!/^packages\/supabase\/supabase\/schemas\/[^/]+\.sql$/.test(path)) continue;
    const nameOf = (first: string | undefined, second: string | undefined): string | undefined => {
      if (first === undefined) {
        diagnostics.push(`${path}: unsupported retention table identifier`);
        return undefined;
      }
      const schema =
        second === undefined ? (localActive ? localSchema : sessionSchema) : decode(first);
      if (schema === undefined) {
        diagnostics.push(`${path}: retention cannot resolve an unqualified table schema`);
        return undefined;
      }
      return schema === "public" || schema === "private"
        ? `${schema}.${decode(second ?? first)}`
        : undefined;
    };
    for (const { text: statement, tokens } of sqlStatements(text)) {
      const effect = transactionEffect(tokens);
      switch (effect.kind) {
        case "unrelated":
          break;
        case "begin":
          if (transaction.kind === "idle") {
            transaction = { kind: "active", schema: sessionSchema };
            localActive = false;
          } else if (transaction.kind === "unknown") {
            transaction = { kind: "active", schema: undefined };
          }
          continue;
        case "uncertain":
          sessionSchema = undefined;
          transaction = { kind: "unknown" };
          localActive = false;
          continue;
        case "finish":
          if (effect.outcome === "rollback" && transaction.kind !== "idle")
            sessionSchema = transaction.kind === "active" ? transaction.schema : undefined;
          if (effect.chain && transaction.kind === "idle") {
            sessionSchema = undefined;
            transaction = { kind: "unknown" };
          } else {
            transaction = effect.chain
              ? { kind: "active", schema: sessionSchema }
              : { kind: "idle" };
          }
          localActive = false;
          continue;
        default: {
          const unhandled: never = effect;
          throw new Error(`retention: unhandled transaction effect ${unhandled}`);
        }
      }
      const directive = schemaDirective(statement, tokens);
      switch (directive.kind) {
        case "unrelated":
          break;
        case "invalidate":
          sessionSchema = undefined;
          localActive = false;
          continue;
        case "path": {
          const raw = directive.value?.trim() ?? "";
          const wholeLiteral = /^'((?:[^']|'')*)'$/.exec(raw)?.[1];
          const list = wholeLiteral === undefined ? raw : wholeLiteral.replace(/''/g, "'");
          const first =
            /^\s*('(?:[^']|'')*'|"[a-z_][a-z0-9_]*"|[a-z_][a-z0-9_]*)(?=\s*(?:,|$))/i.exec(
              list,
            )?.[1] ?? "";
          const target = first.startsWith("'") ? first.slice(1, -1).replace(/''/g, "'") : first;
          const decoded = new RegExp(`^${identifier}$`, "i").test(target)
            ? decode(target)
            : undefined;
          const schema = decoded === "public" || decoded === "private" ? decoded : undefined;
          if (directive.local) {
            localSchema = transaction.kind === "active" ? schema : undefined;
            localActive = true;
          } else {
            sessionSchema = schema;
            localActive = false;
          }
          if (transaction.kind === "idle") transaction = { kind: "unknown" };
          continue;
        }
        default: {
          const unhandled: never = directive;
          throw new Error(`retention: unhandled schema directive ${unhandled}`);
        }
      }
      if (
        !/^create\s+(?:or\s+replace\s+)?(?:function|procedure)\b/i.test(statement) &&
        (/^(?:do|call)\b/i.test(statement) || unresolvedConfigurationEffect(tokens))
      ) {
        sessionSchema = undefined;
        localActive = false;
      }
      const table = create.exec(statement);
      if (table) {
        const name = nameOf(table[1], table[2]);
        if (name) declared.add(name);
      } else if (/^create\s+(?:unlogged\s+)?table\b/i.test(statement))
        diagnostics.push(`${path}: unsupported retention table identifier`);
      const purpose = comment.exec(statement);
      if (
        !table &&
        !purpose &&
        !/^comment\s+on\s+table\b/i.test(statement) &&
        /\b(?:create\s+(?:unlogged\s+)?table|comment\s+on\s+table)\b/i.test(statement)
      )
        diagnostics.push(`${path}: unsupported dynamic retention statement`);
      if (purpose) {
        const name = nameOf(purpose[1], purpose[2]);
        if (name) comments.set(name, [...(comments.get(name) ?? []), purpose[3] ?? ""]);
      } else if (/^comment\s+on\s+table\b/i.test(statement))
        diagnostics.push(`${path}: unsupported retention table comment`);
    }
  }
  return { declared, comments, diagnostics: [...new Set(diagnostics)] };
}

export function checkRetention(files: Sources): GateReport {
  const privacy = files.get("docs/PRIVACY.md");
  if (!privacy) return { diagnostics: ["retention: missing PRIVACY.md"], pending: [] };
  const schedules = new Map<string, string>();
  for (const line of section(privacy, /^## 3\. Retention schedule/, "PRIVACY.md")) {
    const cells = rowCells(line);
    if (!cells?.[0]?.startsWith("`")) continue;
    for (const match of cells[0].matchAll(/`([^`]+)`/g))
      if (match[1])
        schedules.set(match[1].includes(".") ? match[1] : `public.${match[1]}`, cells[1] ?? "");
  }
  const inventory = retentionTables(files);
  const diagnostics = [...inventory.diagnostics];
  const declared = inventory.declared;
  for (const name of declared) {
    const comments = inventory.comments.get(name) ?? [];
    const raw =
      comments.length === 1
        ? /retention:\s*(\{[\s\S]*\})\s*$/.exec((comments[0] ?? "").replace(/''/g, "'"))?.[1]
        : undefined;
    if (!raw) {
      diagnostics.push(`${name}: missing unique retention clause`);
      continue;
    }
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      diagnostics.push(`${name}: invalid retention JSON`);
      continue;
    }
    const parsed = retention.safeParse(data);
    if (!parsed.success) {
      diagnostics.push(`${name}: invalid retention shape`);
      continue;
    }
    const cell = schedules.get(name);
    if (!cell) {
      diagnostics.push(`${name}: missing PRIVACY.md schedule`);
      continue;
    }
    const expected = scheduleClause(cell);
    if (!expected) {
      diagnostics.push(`${name}: unsupported PRIVACY.md clause: ${cell}`);
      continue;
    }
    if (!isDeepStrictEqual(parsed.data, expected))
      diagnostics.push(`${name}: retention differs from PRIVACY.md`);
  }

  return {
    diagnostics,
    pending: [...schedules.keys()]
      .filter((name) => !declared.has(name))
      .map((name) => `${name}: table not built`),
  };
}
