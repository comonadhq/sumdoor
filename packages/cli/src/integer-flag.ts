import { CliError, EXIT_CODES } from "./errors";

const BASE_10_INTEGER = /^-?\d+$/;

export function parseIntegerFlag(flag: string) {
  let seen = false;
  return (raw: string, previous?: number): number => {
    if (seen && previous !== undefined) {
      throw new CliError(EXIT_CODES.USAGE, `Give --${flag} only once`);
    }
    const value = Number(raw);
    if (!BASE_10_INTEGER.test(raw) || !Number.isSafeInteger(value)) {
      throw new CliError(EXIT_CODES.USAGE, `--${flag} takes a whole number`);
    }
    seen = true;
    return value === 0 ? 0 : value;
  };
}
