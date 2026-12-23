export const DEFAULT_MAX_ATTEMPTS = 10;
export const DEFAULT_RETRY_BASE_MS = 5_000;
export const DEFAULT_RETRY_MAX_MS = 300_000;

export function calculateRetryDelay(attempt: number, baseMs: number, maxMs: number): number {
  const upper = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  const lower = Math.max(baseMs, Math.floor(upper / 2));
  return lower + Math.floor(Math.random() * (upper - lower + 1));
}
