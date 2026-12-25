import { randomUUID } from "node:crypto";
import type { EmailProvider } from "@argus/email";

type BudgetConnection = {
  eval(script: string, input: { keys: string[]; arguments: string[] }): Promise<unknown>;
};

const reserveScript = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local day = 86400000
local month = 30 * day
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - month)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
if redis.call('ZCOUNT', KEYS[1], '(' .. (now - day), '+inf') >= tonumber(ARGV[1]) then return 0 end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], month)
return 1
`;

export function withIncidentEmailBudget(
  provider: EmailProvider,
  connect: () => Promise<BudgetConnection>,
  { daily, monthly }: { daily: number; monthly: number },
  key = "argus:email:incident-attempts",
): EmailProvider {
  return {
    async sendEmail(message, firstAttemptAt) {
      try {
        const redis = await connect();
        const result = await redis.eval(reserveScript, {
          keys: [key], arguments: [String(daily), String(monthly), randomUUID()],
        });
        if (result === 0) return { kind: "quota_exhausted", code: "incident_budget_exhausted" };
        if (result !== 1) throw new Error("Invalid incident budget response");
      } catch {
        // No provider call took place. Use the existing bounded retry policy for infrastructure failures.
        return { kind: "retryable_failure", code: "rate_limit_exceeded" };
      }
      return provider.sendEmail(message, firstAttemptAt);
    },
  };
}
