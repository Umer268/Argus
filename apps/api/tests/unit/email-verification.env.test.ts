import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const jwtSecret = randomBytes(32).toString("base64url");
const otpSecret = randomBytes(32).toString("base64url");

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("DATABASE_URL", "postgresql://127.0.0.1:55432/argus_test");
  vi.stubEnv("REDIS_URL", "redis://127.0.0.1:6379");
  vi.stubEnv("JWT_SECRET", jwtSecret);
  vi.stubEnv("EMAIL_DELIVERY_MODE", "disabled");
  vi.stubEnv("TRUST_PROXY_CIDRS", undefined);
  vi.stubEnv("MONITORS_PER_USER_LIMIT", undefined);
  vi.stubEnv("EMAIL_OTP_SECRET", otpSecret);
  vi.stubEnv("EMAIL_OTP_TTL_SECONDS", undefined);
  vi.stubEnv("EMAIL_OTP_MAX_ATTEMPTS", undefined);
  vi.stubEnv("EMAIL_OTP_RESEND_COOLDOWN_SECONDS", undefined);
  vi.stubEnv("EMAIL_OTP_IP_MAX_REQUESTS", undefined);
  vi.stubEnv("EMAIL_OTP_IP_WINDOW_SECONDS", undefined);
  vi.stubEnv("EMAIL_OTP_GLOBAL_DAILY_LIMIT", undefined);
});

afterEach(() => vi.unstubAllEnvs());

test("loads a dedicated OTP key and secure defaults", async () => {
  const { env, loadEmailVerificationSettings } = await import("../../src/config/env.js");
  const settings = loadEmailVerificationSettings();
  expect(settings).toMatchObject({ ttlSeconds: 600, maxAttempts: 5, resendCooldownSeconds: 60,
    globalDailyLimit: 30, email: { EMAIL_DELIVERY_MODE: "disabled" } });
  expect(env).toMatchObject({ EMAIL_OTP_IP_MAX_REQUESTS: 10, EMAIL_OTP_IP_WINDOW_SECONDS: 3_600 });
  expect(settings.secret.equals(Buffer.from(otpSecret, "base64url"))).toBe(true);
});

test("existing authentication can load without an OTP secret, while OTP settings require one", async () => {
  vi.stubEnv("EMAIL_OTP_SECRET", "");
  const { loadEmailVerificationSettings } = await import("../../src/config/env.js");
  expect(loadEmailVerificationSettings).toThrow("EMAIL_OTP_SECRET is required");
});

test.each([jwtSecret, Buffer.alloc(32).toString("base64url"), randomBytes(31).toString("base64url"), `${otpSecret}=`])(
  "rejects reused, weak, short, and noncanonical OTP secrets",
  async (invalid) => {
    vi.stubEnv("EMAIL_OTP_SECRET", invalid);
    await expect(import("../../src/config/env.js")).rejects.toThrow("EMAIL_OTP_SECRET");
  },
);

test.each([
  ["EMAIL_OTP_TTL_SECONDS", "601"], ["EMAIL_OTP_MAX_ATTEMPTS", "6"], ["EMAIL_OTP_RESEND_COOLDOWN_SECONDS", "59"],
  ["EMAIL_OTP_TTL_SECONDS", "599"], ["EMAIL_OTP_MAX_ATTEMPTS", "4"], ["EMAIL_OTP_RESEND_COOLDOWN_SECONDS", "61"],
] as const)("rejects %s values outside the fixed signup OTP limits", async (name, value) => {
  vi.stubEnv(name, value);
  await expect(import("../../src/config/env.js")).rejects.toThrow(name);
});

test("validates Nginx addresses explicitly and rejects a trust-all range", async () => {
  vi.stubEnv("TRUST_PROXY_CIDRS", "127.0.0.1/32, ::1/128");
  const { env } = await import("../../src/config/env.js");
  expect(env.TRUST_PROXY_CIDRS).toEqual(["127.0.0.1/32", "::1/128"]);
  expect(env.MONITORS_PER_USER_LIMIT).toBe(20);
  vi.resetModules();
  vi.stubEnv("TRUST_PROXY_CIDRS", "0.0.0.0/0");
  await expect(import("../../src/config/env.js")).rejects.toThrow("TRUST_PROXY_CIDRS");
});

test("requires explicit Redis and an HTTPS origin in production", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("REDIS_URL", undefined);
  vi.stubEnv("FRONTEND_ORIGIN", "http://app.example.test");
  await expect(import("../../src/config/env.js")).rejects.toThrow(/REDIS_URL[\s\S]*FRONTEND_ORIGIN/);
});

test("accepts explicit per-IP limits and a daily issuance budget", async () => {
  vi.stubEnv("EMAIL_OTP_IP_MAX_REQUESTS", "4");
  vi.stubEnv("EMAIL_OTP_IP_WINDOW_SECONDS", "90");
  vi.stubEnv("EMAIL_OTP_GLOBAL_DAILY_LIMIT", "12");
  const { env, loadEmailVerificationSettings } = await import("../../src/config/env.js");
  expect(env).toMatchObject({ EMAIL_OTP_IP_MAX_REQUESTS: 4, EMAIL_OTP_IP_WINDOW_SECONDS: 90 });
  expect(loadEmailVerificationSettings().globalDailyLimit).toBe(12);
});
