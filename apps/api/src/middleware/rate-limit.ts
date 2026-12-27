import { createHash } from "node:crypto";
import type { Request, RequestHandler } from "express";

export interface RateLimitRedis {
  withCommandOptions(options: { timeout: number; rejectInFlight: boolean }): {
    eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  };
}

export interface RateLimitConfig {
  namespace: string;
  maxRequests: number;
  windowMs: number;
  identifier: (request: Request) => string | undefined;
  onBlocked?: (requestId: string | undefined, category: "rate_limited" | "rate_limit_unavailable") => void;
}

const fixedWindowScript = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local value = redis.call('GET', key)

if not value then
  redis.call('SET', key, '1', 'PX', window)
  return {1, window}
end

local ttl = redis.call('PTTL', key)
if ttl == -1 then
  redis.call('PEXPIRE', key, window)
  ttl = window
end

local count = tonumber(value)
if not count or count < 0 or count ~= math.floor(count) then
  return redis.error_reply('Invalid rate limit counter')
end
if count >= limit then
  return {0, ttl}
end

redis.call('INCR', key)
return {1, ttl}
`;

export function createRateLimiter(redis: RateLimitRedis, config: RateLimitConfig): RequestHandler {
  const { namespace, maxRequests, windowMs, identifier } = config;
  if (
    !namespace || !Number.isSafeInteger(maxRequests) || maxRequests < 1 ||
    !Number.isSafeInteger(windowMs) || windowMs < 1
  ) {
    throw new Error("Invalid rate limiter configuration.");
  }

  const connection = redis.withCommandOptions({ timeout: 1_000, rejectInFlight: true });
  const args = [String(maxRequests), String(windowMs)];

  return async (request, response, next) => {
    try {
      const value = identifier(request);
      if (!value) {
        throw new Error("Rate limit identifier is unavailable.");
      }

      const hash = createHash("sha256").update(value).digest("hex");
      const key = `argus:ratelimit:${namespace}:${hash}`;
      // A timed-out script may already have counted the request, so send it once.
      const result = await connection.eval(fixedWindowScript, { keys: [key], arguments: args });
      if (
        !Array.isArray(result) || (result[0] !== 0 && result[0] !== 1) ||
        typeof result[1] !== "number" || !Number.isSafeInteger(result[1]) || result[1] < 0
      ) {
        throw new Error("Invalid rate limit response.");
      }

      if (result[0] === 0) {
        config.onBlocked?.(response.get("X-Request-ID"), "rate_limited");
        response.set("Retry-After", String(Math.max(1, Math.ceil(result[1] / 1_000))));
        response.status(429).json({ error: "rate_limit_exceeded" });
        return;
      }
    } catch {
      config.onBlocked?.(response.get("X-Request-ID"), "rate_limit_unavailable");
      response.status(503).json({ error: "rate_limit_unavailable" });
      return;
    }

    next();
  };
}
