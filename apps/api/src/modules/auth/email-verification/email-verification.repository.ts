import { createHash } from "node:crypto";
import {
  passwordResetCooldownSeconds, passwordResetMaxAttempts, passwordResetPurpose, passwordResetTtlSeconds,
  signupVerificationPurpose,
} from "./email-verification.otp.js";

export interface EmailVerificationRedis {
  withCommandOptions(options: { timeout: number; rejectInFlight: boolean }): {
    eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
    hGet(key: string, field: string): Promise<string | null>;
  };
}

interface ChallengeOptions {
  ttlSeconds: number;
  maxAttempts: number;
  resendCooldownSeconds: number;
  globalDailyLimit: number;
}

type IssueResult = { status: "issued"; resendAfterSeconds?: number }
  | { status: "verification_in_progress" | "cooldown" | "rate_limited"; retryAfterSeconds: number };

type ChallengeState = "pending" | "validated";

// Keep issuance keys in the same Redis slot so the email and global budgets are charged atomically.
const keyPrefix = `argus:auth:email-verification:{${signupVerificationPurpose}}`;
export const emailVerificationGlobalIssuanceKey = `${keyPrefix}:global-issuance`;

export function emailVerificationChallengeKey(email: string): string {
  const emailHash = createHash("sha256").update(email).digest("hex");
  return `${keyPrefix}:${emailHash}`;
}

export function emailVerificationIssuanceKey(email: string): string {
  return `${emailVerificationChallengeKey(email)}:issuance`;
}

export function passwordResetChallengeKey(email: string): string {
  return `${emailVerificationChallengeKey(email)}:${passwordResetPurpose}`;
}

export function passwordResetIssuanceKey(email: string): string {
  return `${passwordResetChallengeKey(email)}:issuance`;
}

function passwordResetAttemptsKey(email: string): string {
  return `${passwordResetChallengeKey(email)}:incorrect-attempts`;
}

const issueScript = `
local window = 3600000
local dailyWindow = 86400000
local now = redis.call('TIME')
local nowMs = tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)
if redis.call('HGET', KEYS[1], 'state') == 'validated' then
  local ttl = redis.call('PTTL', KEYS[1])
  return {'verification_in_progress', math.max(1, math.ceil(ttl / 1000))}
end

redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', nowMs - window)
local recent = redis.call('ZRANGE', KEYS[2], 0, -1, 'WITHSCORES')
local waitMs = 0
local reason = 'cooldown'
if #recent > 0 then
  waitMs = tonumber(recent[#recent]) + tonumber(ARGV[4]) * 1000 - nowMs
end
if #recent >= 6 then
  reason = 'rate_limited'
  waitMs = math.max(waitMs, tonumber(recent[2]) + window - nowMs)
end

if KEYS[4] then
  redis.call('ZREMRANGEBYSCORE', KEYS[4], '-inf', nowMs - window)
  if redis.call('ZCARD', KEYS[4]) >= tonumber(ARGV[6]) then
    local firstAttempt = redis.call('ZRANGE', KEYS[4], 0, 0, 'WITHSCORES')
    reason = 'rate_limited'
    waitMs = math.max(waitMs, tonumber(firstAttempt[2]) + window - nowMs)
  end
end

redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', nowMs - dailyWindow)
if redis.call('ZCARD', KEYS[3]) >= tonumber(ARGV[5]) then
  local oldest = redis.call('ZRANGE', KEYS[3], 0, 0, 'WITHSCORES')
  reason = 'rate_limited'
  waitMs = math.max(waitMs, tonumber(oldest[2]) + dailyWindow - nowMs)
end
if waitMs > 0 then
  return {reason, math.ceil(waitMs / 1000)}
end

local digest = ARGV[2]
if digest == '' then digest = string.rep('!', 64) end
redis.call('HSET', KEYS[1], 'id', ARGV[1], 'digest', digest, 'incorrectAttempts', 0, 'state', 'pending')
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('ZADD', KEYS[2], nowMs, ARGV[1])
redis.call('PEXPIRE', KEYS[2], window)
if ARGV[2] ~= '' or ARGV[7] == 'reserve' then
  redis.call('ZADD', KEYS[3], nowMs, ARGV[1])
  redis.call('PEXPIRE', KEYS[3], dailyWindow)
end
-- The third request fills the hourly window, even for a placeholder challenge.
if #recent == 4 then
  local remaining = math.ceil((tonumber(recent[2]) + window - nowMs) / 1000)
  if remaining > tonumber(ARGV[4]) then return {'issued', remaining} end
end
return {'issued'}
`;

// Keep validated challenges until signup commits so the original OTP can be retried within its TTL.
const validateScript = `
if redis.call('PTTL', KEYS[1]) <= 0 or redis.call('HGET', KEYS[1], 'id') ~= ARGV[1] then
  return 'invalid_code'
end

local stored = redis.call('HGET', KEYS[1], 'digest')
local attempts = tonumber(redis.call('HGET', KEYS[1], 'incorrectAttempts'))
local state = redis.call('HGET', KEYS[1], 'state')
local limit = tonumber(ARGV[3])
if not stored or #stored ~= 64 or #ARGV[2] ~= 64 or not attempts or (state ~= 'pending' and state ~= 'validated') then
  return 'invalid_code'
end
if attempts >= limit then
  return 'attempts_exhausted'
end

local diff = 0
for i = 1, 64 do
  diff = bit.bor(diff, bit.bxor(string.byte(stored, i), string.byte(ARGV[2], i)))
end
if diff ~= 0 then
  local updated = redis.call('HINCRBY', KEYS[1], 'incorrectAttempts', 1)
  if updated >= limit then return 'attempts_exhausted' end
  return 'invalid_code'
end

redis.call('HSET', KEYS[1], 'state', 'validated')
return 'validated'
`;

const activateChallengeScript = `
if redis.call('PTTL', KEYS[1]) <= 0 or redis.call('HGET', KEYS[1], 'id') ~= ARGV[1]
    or redis.call('HGET', KEYS[1], 'state') ~= 'pending' then
  return 0
end
redis.call('HSET', KEYS[1], 'digest', ARGV[2])
return 1
`;

// A rolling per-email attempt budget survives replacement and expiry of individual challenges.
const consumePasswordResetScript = `
if redis.call('PTTL', KEYS[1]) <= 0 or redis.call('HGET', KEYS[1], 'id') ~= ARGV[1] then
  return 0
end

local window = 3600000
local now = redis.call('TIME')
local nowMs = tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', nowMs - window)
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[3]) then return 0 end

local supplied = ARGV[2]
local expected = redis.call('HGET', KEYS[1], 'digest')
if not expected or #expected ~= #supplied then return 0 end
local difference = 0
for i = 1, #expected do
  difference = bit.bor(difference, bit.bxor(string.byte(expected, i), string.byte(supplied, i)))
end

if difference ~= 0 then
  local sequence = redis.call('HINCRBY', KEYS[1], 'incorrectAttempts', 1)
  redis.call('ZADD', KEYS[2], nowMs, ARGV[1] .. ':' .. sequence)
  redis.call('PEXPIRE', KEYS[2], window)
  return 0
end

return redis.call('DEL', KEYS[1])
`;

const removeScript = `
if redis.call('HGET', KEYS[1], 'id') == ARGV[1] and redis.call('HGET', KEYS[1], 'state') == ARGV[2] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export function createEmailVerificationRepository(redis: EmailVerificationRedis, options: ChallengeOptions) {
  const connection = redis.withCommandOptions({ timeout: 1_000, rejectInFlight: true });
  async function issueChallenge(keys: string[], args: string[]): Promise<IssueResult> {
    const reply = await connection.eval(issueScript, { keys, arguments: args });
    if (Array.isArray(reply)) {
      const [status, retryAfterSeconds] = reply;
      if (status === "issued" && retryAfterSeconds === undefined) return { status };
      if (status === "issued" && Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds > 0) {
        return { status, resendAfterSeconds: retryAfterSeconds };
      }
      if ((status === "cooldown" || status === "rate_limited" || status === "verification_in_progress") &&
        typeof retryAfterSeconds === "number" && Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds > 0) {
        return { status, retryAfterSeconds };
      }
    }
    throw new Error("Invalid email verification issuance response.");
  }

  return {
    issue(email: string, challengeId: string, digest: string, reserveBudget = false) {
      return issueChallenge(
        [emailVerificationChallengeKey(email), emailVerificationIssuanceKey(email), emailVerificationGlobalIssuanceKey],
        [challengeId, digest, String(options.ttlSeconds), String(options.resendCooldownSeconds),
          String(options.globalDailyLimit), "", reserveBudget ? "reserve" : ""],
      );
    },
    async activateSignupOtp(email: string, challengeId: string, digest: string): Promise<boolean> {
      const reply = await connection.eval(activateChallengeScript, {
        keys: [emailVerificationChallengeKey(email)], arguments: [challengeId, digest],
      });
      return reply === 1;
    },
    issuePasswordReset(email: string, challengeId: string, digest: string) {
      return issueChallenge(
        [passwordResetChallengeKey(email), passwordResetIssuanceKey(email), emailVerificationGlobalIssuanceKey, passwordResetAttemptsKey(email)],
        [challengeId, digest, String(passwordResetTtlSeconds), String(passwordResetCooldownSeconds),
          String(options.globalDailyLimit), String(passwordResetMaxAttempts)],
      );
    },
    async setPasswordResetDigest(email: string, challengeId: string, digest: string): Promise<boolean> {
      const reply = await connection.eval(activateChallengeScript, {
        keys: [passwordResetChallengeKey(email)], arguments: [challengeId, digest],
      });
      return reply === 1;
    },
    async consumePasswordReset(email: string, challengeId: string, digest: string): Promise<boolean> {
      const reply = await connection.eval(consumePasswordResetScript, {
        keys: [passwordResetChallengeKey(email), passwordResetAttemptsKey(email)],
        arguments: [challengeId, digest, String(passwordResetMaxAttempts)],
      });
      if (reply === 0 || reply === 1) return reply === 1;
      throw new Error("Invalid password reset verification response.");
    },
    async validate(email: string, challengeId: string, digest: string): Promise<"validated" | "invalid_code" | "attempts_exhausted"> {
      const status = await connection.eval(validateScript, {
        keys: [emailVerificationChallengeKey(email)],
        arguments: [challengeId, digest, String(options.maxAttempts)],
      });
      if (status === "validated" || status === "invalid_code" || status === "attempts_exhausted") return status;
      throw new Error("Invalid email verification validation response.");
    },
    async isCurrent(email: string, challengeId: string): Promise<boolean> {
      return await connection.hGet(emailVerificationChallengeKey(email), "id") === challengeId;
    },
    async remove(email: string, challengeId: string, state: ChallengeState): Promise<void> {
      await connection.eval(removeScript, { keys: [emailVerificationChallengeKey(email)], arguments: [challengeId, state] });
    },
  };
}
