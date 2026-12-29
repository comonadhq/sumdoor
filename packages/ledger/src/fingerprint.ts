const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;
const WHITESPACE_OR_CONTROL = /[\s\p{Cc}]+/gu;
const PART_SEPARATOR = "\u001f";

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export type FingerprintErrorCode =
  | "invalid_input"
  | "invalid_account_id"
  | "invalid_amount_minor"
  | "invalid_currency"
  | "invalid_description";

export class FingerprintError extends RangeError {
  override readonly name = "FingerprintError";

  constructor(
    readonly code: FingerprintErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type RawDescription = string;

export type NormalisedDescription = string;

export type TransactionFingerprint = string | null;

export type FingerprintInput = {
  readonly accountId: string;
  readonly amountMinor: number | null;
  readonly currency: string;
  readonly description: RawDescription | null | undefined;
};

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function readWord(words: Uint32Array, index: number): number {
  const value = words[index];
  if (value === undefined) {
    throw new Error("sha256: schedule index out of bounds");
  }
  return value;
}

function sha256Hex(input: string): string {
  const data = new TextEncoder().encode(input);
  const paddedLength = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setBigUint64(paddedLength - 8, BigInt(data.length) * 8n, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const schedule = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      schedule[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = readWord(schedule, i - 15);
      const w2 = readWord(schedule, i - 2);
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      schedule[i] = (readWord(schedule, i - 16) + s0 + readWord(schedule, i - 7) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + readWord(SHA256_K, i) + readWord(schedule, i)) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

/** Normalises a raw transaction description for tier-4 fingerprinting: NFKC, lower case, collapsed whitespace/controls, trimmed (ADR 0014 D3). */
export function normaliseFingerprintDescription(
  description: RawDescription,
): NormalisedDescription {
  if (typeof description !== "string") {
    throw new FingerprintError(
      "invalid_description",
      "normaliseFingerprintDescription: description must be a string",
    );
  }
  return description.normalize("NFKC").toLowerCase().replace(WHITESPACE_OR_CONTROL, " ").trim();
}

export function isFingerprintAccountId(value: unknown): boolean {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/** Computes the tier-4 SHA-256 transaction fingerprint over accountId, amountMinor, currency and normalised description, or null when the description is empty or the amount is null (ADR 0014 D3). */
export function fingerprint(input: FingerprintInput): TransactionFingerprint {
  if (typeof input !== "object" || input === null) {
    throw new FingerprintError("invalid_input", "fingerprint: input must be an object");
  }
  if (!isFingerprintAccountId(input.accountId)) {
    throw new FingerprintError("invalid_account_id", "fingerprint: accountId must be a UUID");
  }
  if (input.amountMinor !== null && !Number.isSafeInteger(input.amountMinor)) {
    throw new FingerprintError(
      "invalid_amount_minor",
      "fingerprint: amountMinor must be a safe integer",
    );
  }
  if (typeof input.currency !== "string" || !CURRENCY_PATTERN.test(input.currency)) {
    throw new FingerprintError(
      "invalid_currency",
      "fingerprint: currency must be a 3-letter currency code",
    );
  }
  if (input.description === null || input.description === undefined) {
    return null;
  }
  if (typeof input.description !== "string") {
    throw new FingerprintError(
      "invalid_description",
      "fingerprint: description must be a string, null, or undefined",
    );
  }

  const normalisedDescription = normaliseFingerprintDescription(input.description);
  if (normalisedDescription === "" || input.amountMinor === null) {
    return null;
  }

  const parts = [
    input.accountId.toLowerCase(),
    input.amountMinor === 0 ? "0" : String(input.amountMinor),
    input.currency.toUpperCase(),
    normalisedDescription,
  ];
  return sha256Hex(parts.join(PART_SEPARATOR));
}
