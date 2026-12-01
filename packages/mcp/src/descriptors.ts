import { z } from "zod";

export type JsonSchema = { readonly [keyword: string]: unknown };

export const MCP_DESCRIPTOR = z.strictObject({
  name: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z.strictObject({
    readOnlyHint: z.boolean(),
    destructiveHint: z.boolean(),
    idempotentHint: z.boolean(),
  }),
  confirm: z.boolean(),
  scope: z.string().min(1),
  operationId: z.string().min(1),
});

export type McpDescriptor = z.output<typeof MCP_DESCRIPTOR>;

export function loadDescriptors(raw: unknown): readonly McpDescriptor[] {
  const parsed = z.array(MCP_DESCRIPTOR).parse(raw);
  const seen = new Set<string>();
  for (const descriptor of parsed) {
    if (seen.has(descriptor.name)) {
      throw new Error(`duplicate MCP descriptor "${descriptor.name}"`);
    }
    seen.add(descriptor.name);
  }
  return parsed;
}

export type DescriptorInputSchema = {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly value: Record<string, unknown> }
      | { readonly issues: readonly { readonly message: string }[] };
    readonly jsonSchema: {
      readonly input: (options: { readonly target: string }) => Record<string, unknown>;
      readonly output: (options: { readonly target: string }) => Record<string, unknown>;
    };
  };
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function descriptorInputSchema(schema: JsonSchema): DescriptorInputSchema {
  const normalized: Record<string, unknown> = { type: "object", properties: {}, ...schema };
  return {
    "~standard": {
      version: 1,
      vendor: "sumdoor-descriptor",
      validate: (value) => {
        if (value === undefined) return { value: {} };
        if (!isPlainObject(value)) {
          return { issues: [{ message: "Tool arguments must be a JSON object." }] };
        }
        return { value };
      },
      jsonSchema: {
        input: () => normalized,
        output: () => normalized,
      },
    },
  };
}
