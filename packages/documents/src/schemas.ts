import { z } from "zod";

export const decimal = z.string().regex(/^\d+(?:\.\d+)?$/);
const name = z.string().trim().min(1);
const date = z.iso.date().nullable();
const amount = decimal.nullable();

const fields = {
  total: amount,
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  subtotal: amount.optional(),
  tax: amount.optional(),
  taxRate: decimal.nullish(),
  lineItems: z.array(z.strictObject({ name, amount })).nullish(),
};

export const receiptSchema = z.strictObject({
  type: z.literal("receipt"),
  ...fields,
  merchant: name.nullable(),
  date,
});

export const invoiceSchema = z.strictObject({
  type: z.literal("invoice"),
  ...fields,
  issuer: name.nullable(),
  invoiceDate: date,
  dueDate: date,
  invoiceNumber: name.nullish(),
});

export type Receipt = z.infer<typeof receiptSchema>;
export type Invoice = z.infer<typeof invoiceSchema>;

const details = ["subtotal", "tax", "taxRate", "lineItems"] as const;
export const priorities = {
  receipt: {
    critical: ["total", "currency", "merchant", "date"],
    details,
  },
  invoice: {
    critical: ["total", "currency", "issuer", "invoiceDate", "dueDate"],
    details: ["invoiceNumber", ...details],
  },
} as const;
