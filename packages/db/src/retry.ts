// Source: measured on postgres 3.4.9: an ended backend gives CONNECTION_CLOSED (57P01 while the
// connection opens), a reset socket ECONNRESET; Drizzle puts each in its error's `cause`.
const CONNECTION_LOST_CODES: ReadonlySet<string> = new Set([
  "CONNECTION_CLOSED",
  "57P01",
  "ECONNRESET",
]);

function lostItsConnection(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ("code" in error && typeof error.code === "string" && CONNECTION_LOST_CODES.has(error.code)) {
    return true;
  }
  return lostItsConnection(error.cause);
}

/**
 * Runs `run`. When the first attempt lost its connection, `withReconnect` runs it one more time
 * on a fresh connection from the pool. Two events lose a connection: the server ends its backend,
 * or a Fly suspend and resume resets its socket. Any other error, and a second lost connection,
 * go to the caller unchanged. Wrap only work that is safe to run two times. If the connection
 * drops after the client sends COMMIT, the first attempt can already be in the database.
 */
export async function withReconnect<T>(run: () => PromiseLike<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!lostItsConnection(error)) throw error;
    return await run();
  }
}
