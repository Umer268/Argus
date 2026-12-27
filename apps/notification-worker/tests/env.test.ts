import { expect, test } from "vitest";
import { parseEmailConfig } from "@argus/email";
import { parseNotificationWorkerConfig } from "../src/config/env.js";

const testConfig = {
  EMAIL_DELIVERY_MODE: "test",
  EMAIL_FROM: "Argus <alerts@example.test>",
  RESEND_API_KEY: "unit-test-key",
  RESEND_TEST_RECIPIENT: "test@example.test",
};

test("defaults to disabled with a ten-second request timeout", () => {
  expect(parseEmailConfig({})).toEqual({ EMAIL_DELIVERY_MODE: "disabled", EMAIL_PROVIDER_TIMEOUT_MS: 10_000 });
  expect(parseEmailConfig({ ...testConfig, EMAIL_DELIVERY_MODE: "disabled" })).not.toHaveProperty("RESEND_API_KEY");
});

test("worker settings require infrastructure only in test mode and keep the request shorter than its claim", () => {
  expect(parseNotificationWorkerConfig({})).toMatchObject({ EMAIL_DELIVERY_MODE: "disabled" });
  expect(() => parseNotificationWorkerConfig(testConfig)).toThrow("DATABASE_URL, REDIS_URL");
  const configured = {
    ...testConfig, DATABASE_URL: "postgresql://localhost/argus_test", REDIS_URL: "redis://127.0.0.1:6379",
  };
  expect(parseNotificationWorkerConfig(configured)).toMatchObject({
    NOTIFICATION_WORKER_CONCURRENCY: 5,
    NOTIFICATION_RATE_LIMIT_MAX: 2,
    NOTIFICATION_RATE_LIMIT_DURATION_MS: 1000,
    NOTIFICATION_CLAIM_DURATION_MS: 30_000,
    NOTIFICATION_MAX_ATTEMPTS: 5,
    NOTIFICATION_RETRY_BASE_MS: 5000,
  });
  expect(() => parseNotificationWorkerConfig({ ...configured, NOTIFICATION_CLAIM_DURATION_MS: "10000" }))
    .toThrow("NOTIFICATION_CLAIM_DURATION_MS must exceed EMAIL_PROVIDER_TIMEOUT_MS");
});

test("accepts test mode only with explicit sender, recipient and API key", () => {
  expect(parseEmailConfig({ ...testConfig, EMAIL_PROVIDER_TIMEOUT_MS: "1500" })).toEqual({
    ...testConfig, EMAIL_PROVIDER_TIMEOUT_MS: 1500,
  });
  for (const key of ["RESEND_API_KEY", "EMAIL_FROM", "RESEND_TEST_RECIPIENT"]) {
    expect(() => parseEmailConfig({ ...testConfig, [key]: undefined })).toThrow(key);
  }
  const production = parseEmailConfig({ ...testConfig, EMAIL_DELIVERY_MODE: "production", RESEND_TEST_RECIPIENT: undefined });
  expect(production).toMatchObject({ EMAIL_DELIVERY_MODE: "production", EMAIL_FROM: testConfig.EMAIL_FROM });
  expect(production).not.toHaveProperty("RESEND_TEST_RECIPIENT");
  expect(() => parseEmailConfig({ ...testConfig, EMAIL_DELIVERY_MODE: "production", EMAIL_FROM: "Argus <Onboarding@RESEND.DEV>" }))
    .toThrow("EMAIL_FROM");
});

test("uses the configured frontend origin without requiring one for email delivery", () => {
  const configured = { ...testConfig, DATABASE_URL: "postgresql://localhost/argus_test", REDIS_URL: "redis://127.0.0.1" };
  expect(parseNotificationWorkerConfig({ ...configured, FRONTEND_ORIGIN: "https://app.example.test/" }))
    .toMatchObject({ FRONTEND_ORIGIN: "https://app.example.test" });
  expect(parseNotificationWorkerConfig({ ...configured, FRONTEND_ORIGIN: "javascript:alert(1)" }))
    .toMatchObject({ FRONTEND_ORIGIN: undefined });
  expect(parseNotificationWorkerConfig({ ...configured, NODE_ENV: "production", FRONTEND_ORIGIN: "http://127.0.0.1:5173" }))
    .toMatchObject({ FRONTEND_ORIGIN: undefined });
});

test("rejects unbounded timeouts, multiple mailboxes, and header controls without exposing values", () => {
  for (const timeout of ["0", "-1", "1.5", "60001", "NaN"]) {
    expect(() => parseEmailConfig({ ...testConfig, EMAIL_PROVIDER_TIMEOUT_MS: timeout })).toThrow("EMAIL_PROVIDER_TIMEOUT_MS");
  }
  expect(() => parseEmailConfig({ ...testConfig, RESEND_TEST_RECIPIENT: "first@example.test,second@example.test" }))
    .toThrow("RESEND_TEST_RECIPIENT");
  expect(() => parseEmailConfig({ ...testConfig, EMAIL_FROM: "Argus\r\n <alerts@example.test>" })).toThrow("EMAIL_FROM");
  expect(() => parseEmailConfig({ ...testConfig, RESEND_API_KEY: "secret with a space" }))
    .toThrow(/^Invalid email configuration \(RESEND_API_KEY\)\.$/);
});
