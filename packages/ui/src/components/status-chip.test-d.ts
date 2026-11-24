import type { StatusChipProps } from "./status-chip";

type Assert<T extends true> = T;
type MissingWordRejected = Assert<{ variant: "info" } extends StatusChipProps ? false : true>;
type WithWordAccepted = Assert<
  { variant: "info"; word: "Updating" } extends StatusChipProps ? true : false
>;

export type StatusChipTypeProof = readonly [MissingWordRejected, WithWordAccepted];
