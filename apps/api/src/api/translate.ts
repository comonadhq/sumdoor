import { z } from "zod";

function withoutOptional(schema: unknown): unknown {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) {
    return withoutOptional(schema.unwrap());
  }
  return schema;
}

export function objectShapeOf(inputs: readonly unknown[]): z.ZodObject | null {
  const objects = inputs.map((input) => {
    const schema = withoutOptional(input);
    if (!(schema instanceof z.ZodObject)) throw new Error("its input is not a zod object");
    return schema;
  });
  const [first, ...rest] = objects;
  if (first === undefined) return null;
  return rest.reduce<z.ZodObject>((merged, next) => merged.extend(next.shape), first);
}
