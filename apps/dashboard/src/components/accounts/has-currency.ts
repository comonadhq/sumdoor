import type { Account } from "./door-types";

const NO_CURRENCY = "XXX";

export const hasCurrency = ({ currency }: Account): boolean => currency !== NO_CURRENCY;
