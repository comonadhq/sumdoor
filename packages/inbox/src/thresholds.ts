export const THRESHOLD_VERSION = 1;
export const SUGGESTED_FLOOR = 600;
export const HIGH_CONFIDENCE = 720;
export const AUTO_MATCH_FLOOR = 900;
export const SCALE = 1000;

export const COMPANY_SUFFIXES = [
  "co",
  "company",
  "corp",
  "corporation",
  "inc",
  "incorporated",
  "limited",
  "ltd",
  "llc",
  "plc",
  "gmbh",
  "ag",
  "bv",
  "sa",
  "sas",
  "sarl",
  "sl",
  "srl",
  "spa",
];
export const NAME = { joined: SCALE, containment: 850, prefix: 650, prefixLength: 4, alias: 950 };
export const CURRENCY = { same: SCALE, commonBase: 700, other: 300 };

export const AMOUNT_BANDS = [
  [10, 980],
  [20, 950],
  [50, 850],
  [100, 600],
  [200, 300],
] as const;
export const VAT_PER_THOUSAND = [50, 70, 100, 190, 200, 210, 230];
export const VAT_SCORE = 880;
export const LARGE_BASE_MAJOR = 1000n;
export const LARGE_BAND_DIVISOR = 2n;

export const BANK_DELAY_DAYS = 3;
export const RECEIPT_BANDS = [
  [4, 990],
  [10, 950],
  [33, 900],
  [63, 800],
  [93, 700],
] as const;
export const INVOICE_BANDS = [
  [7, 990],
  [15, 950],
  [30, 900],
  [60, 800],
  [90, 700],
] as const;
export const RECEIPT_BEFORE_DAYS = 10;
export const INVOICE_ADVANCE_DAYS = 90;
export const ADVANCE_SCORE = 850;
export const DATE_FLOOR = 100;

export const WEIGHTS = { name: 10, amount: 30, date: 15, currency: 5 };
export const KNOWN_FOREIGN_WEIGHTS = { ...WEIGHTS, amount: 20, date: 25 };
export const EXACT_BOOSTS = [
  { minName: NAME.prefix, minDate: 850, floor: 920 },
  { minName: NAME.prefix, minDate: 700, floor: 850 },
  { minName: 0, minDate: 0, floor: 780 },
];
export const NO_NAME_FACTOR = 550;
export const STALE_FACTOR = 650;
export const DECLINE = { days: 45, cap: 350, cancelAfter: 2 };
export const CALIBRATED_FLOOR = { min: 550, max: 850 };
export const MAX_EXPONENT = 18;

export const CALIBRATION = {
  days: 90,
  minimum: 20,
  step: 30,
  offset: 300,
  autoMin: 880,
  autoMax: 950,
};
export const CANDIDATES = {
  before: 90,
  receipt: 30,
  invoice: 123,
  similarity: 0.3,
  limit: 30,
  native: { units: 1, percent: 25 },
  base: { units: 50, percent: 15 },
};
