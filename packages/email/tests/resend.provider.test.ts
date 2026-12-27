import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createEmailVerificationIdempotencyKey, createNotificationIdempotencyKey } from "../src/email.provider.js";
import type { SendEmailInput } from "../src/email.types.js";

const notificationId = "34c9f02e-abd9-4f57-93da-3b39f60823bc";
const testRecipient = "resend-test@example.test";
const sender = "Argus <alerts@example.test>";
const fakeKey = "unit-test-key";
const email: SendEmailInput = Object.freeze({
  sender,
  recipient: testRecipient,
  subject: "Argus: Incident opened",
  html: "<p>Incident content</p>",
  text: "Incident content",
  idempotencyKey: createNotificationIdempotencyKey(notificationId),
});
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("fetch", fetchMock.mockReset());
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("EMAIL_DELIVERY_MODE", "test");
  vi.stubEnv("RESEND_API_KEY", fakeKey);
  vi.stubEnv("EMAIL_FROM", sender);
  vi.stubEnv("RESEND_TEST_RECIPIENT", testRecipient);
  vi.stubEnv("EMAIL_PROVIDER_TIMEOUT_MS", "10000");
  vi.stubEnv("RESEND_DEBUG", undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function getProvider() {
  const { getEmailProvider } = await import("../src/resend.provider.js");
  return getEmailProvider();
}

function respondWithError(name: string, statusCode: number, retryAfter?: string) {
  fetchMock.mockResolvedValueOnce(Response.json({ name, statusCode, message: "Sensitive provider details" }, {
    status: statusCode,
    headers: retryAfter === undefined ? undefined : { "Retry-After": retryAfter },
  }));
}

test("uses a single provider and returns the message ID from a successful SDK response", async () => {
  vi.stubEnv("RESEND_BASE_URL", "https://unexpected.example.test");
  const provider = await getProvider();
  expect(await getProvider()).toBe(provider);
  fetchMock.mockResolvedValueOnce(Response.json({ id: "resend-message-id" }));
  expect(await provider.sendEmail(email, new Date())).toEqual({ kind: "accepted", providerMessageId: "resend-message-id" });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe("https://api.resend.com/emails");
  expect(options).toMatchObject({ method: "POST", signal: expect.any(AbortSignal) });
  expect(new Headers(options?.headers).get("Idempotency-Key")).toBe(`argus-notification/${notificationId}`);
  expect(JSON.parse(String(options?.body))).toEqual({
    from: email.sender, to: email.recipient, subject: email.subject, html: email.html, text: email.text,
  });
});

test("production sends to multiple intended recipients and rejects malformed recipient input before sending", async () => {
  vi.stubEnv("EMAIL_DELIVERY_MODE", "production");
  vi.stubEnv("RESEND_TEST_RECIPIENT", undefined);
  const provider = await getProvider();
  const recipients = ["first@example.test", "second@example.test"];
  for (const recipient of recipients) {
    fetchMock.mockResolvedValueOnce(Response.json({ id: "production-message" }));
    const idempotencyKey = createNotificationIdempotencyKey(crypto.randomUUID());
    expect(await provider.sendEmail({ ...email, idempotencyKey, recipient }, new Date())).toMatchObject({ kind: "accepted" });
  }
  expect(await provider.sendEmail({ ...email, recipient: recipients.join(",") }, new Date())).toEqual({
    kind: "permanent_failure", code: "validation_error",
  });
  expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).to)).toEqual(recipients);
});

test("sends verification emails with an idempotency key separate from incident alerts", async () => {
  const key = createEmailVerificationIdempotencyKey(notificationId);
  fetchMock.mockResolvedValueOnce(Response.json({ id: "verification-message-id" }));
  const provider = await getProvider();
  const dispatch = vi.fn();
  expect(await provider.sendEmail({ ...email, idempotencyKey: key }, new Date(), dispatch)).toMatchObject({ kind: "accepted" });
  expect(dispatch).toHaveBeenCalledExactlyOnceWith();
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("Idempotency-Key"))
    .toBe(`argus-email-verification/${notificationId}`);
  expect(key).not.toBe(email.idempotencyKey);
});

test("reuses the exact key and request body on explicit retries after a timeout or concurrent send", async () => {
  vi.stubEnv("EMAIL_PROVIDER_TIMEOUT_MS", "35");
  fetchMock.mockImplementationOnce((_url, options) => new Promise((_, reject) => {
    const signal = options!.signal!;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  respondWithError("concurrent_idempotent_requests", 409, "2");
  fetchMock.mockResolvedValueOnce(Response.json({ id: "accepted-message-id" }));
  const provider = await getProvider();
  const firstAttemptAt = new Date();

  expect(await provider.sendEmail(email, firstAttemptAt)).toEqual({ kind: "uncertain", code: "request_timeout" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(await provider.sendEmail(email, firstAttemptAt)).toEqual({
    kind: "retryable_failure", code: "concurrent_idempotent_requests", retryAfterMs: 2000,
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(await provider.sendEmail(email, firstAttemptAt)).toEqual({ kind: "accepted", providerMessageId: "accepted-message-id" });
  expect(fetchMock).toHaveBeenCalledTimes(3);
  for (const [, options] of fetchMock.mock.calls) {
    expect(new Headers(options?.headers).get("Idempotency-Key")).toBe(email.idempotencyKey);
    expect(options?.body).toBe(fetchMock.mock.calls[0][1]?.body);
  }
  expect(createNotificationIdempotencyKey(notificationId.toUpperCase())).toBe(email.idempotencyKey);
  expect(() => createNotificationIdempotencyKey("invalid-id")).toThrow("Expected a notification UUID");
});

test.each([
  ["application_error", 500, "retryable_failure", "temporary_provider_failure"],
  ["service_unavailable", 503, "retryable_failure", "temporary_provider_failure"],
  ["validation_error", 400, "permanent_failure", "validation_error"],
  ["validation_error", 401, "permanent_failure", "authentication_error"],
  ["restricted_api_key", 403, "permanent_failure", "authentication_error"],
  ["invalid_idempotency_key", 400, "permanent_failure", "invalid_idempotency_key"],
  ["daily_quota_exceeded", 429, "quota_exhausted", "daily_quota_exceeded"],
  ["monthly_quota_exceeded", 429, "quota_exhausted", "monthly_quota_exceeded"],
  ["rate_limit_exceeded", 429, "retryable_failure", "rate_limit_exceeded"],
  ["invalid_idempotent_request", 409, "uncertain", "invalid_idempotent_request"],
] as const)("classifies %s (%s) without retrying or returning raw details", async (name, status, kind, code) => {
  respondWithError(name, status, "3");
  const provider = await getProvider();
  expect(await provider.sendEmail(email, new Date())).toEqual({ kind, code, retryAfterMs: 3000 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("supports a Retry-After HTTP date and ignores malformed values", async () => {
  const now = new Date("2026-12-01T00:00:00Z");
  vi.spyOn(Date, "now").mockReturnValue(now.valueOf());
  const provider = await getProvider();
  respondWithError("service_unavailable", 503, "Tue, 01 Dec 2026 00:00:05 GMT");
  respondWithError("service_unavailable", 503, "0.5");
  expect(await provider.sendEmail(email, now)).toMatchObject({ kind: "retryable_failure", retryAfterMs: 5000 });
  expect(await provider.sendEmail(email, now)).toEqual({ kind: "retryable_failure", code: "temporary_provider_failure" });
});

test("preserves uncertainty on returned and thrown network failures and missing response IDs", async () => {
  const { Resend } = await import("resend");
  const post = vi.spyOn(Resend.prototype, "post");
  const provider = await getProvider();
  const firstAttemptAt = new Date();
  fetchMock.mockRejectedValueOnce(new Error("Sensitive transport details"));
  expect(await provider.sendEmail(email, firstAttemptAt)).toEqual({ kind: "uncertain", code: "network_error" });
  post.mockRejectedValueOnce(new Error("Sensitive thrown details"));
  expect(await provider.sendEmail(email, firstAttemptAt)).toEqual({ kind: "uncertain", code: "network_error" });
  fetchMock.mockResolvedValueOnce(Response.json({ id: "" }));
  expect(await provider.sendEmail(email, firstAttemptAt)).toEqual({ kind: "uncertain", code: "invalid_provider_response" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("prevents attempts at or too close to the end of Resend's idempotency window", async () => {
  const now = 1_800_000_000_000;
  const retentionMs = 24 * 60 * 60 * 1000;
  vi.spyOn(Date, "now").mockReturnValue(now);
  const provider = await getProvider();
  const expired = { kind: "uncertain", code: "idempotency_window_expired" };
  expect(await provider.sendEmail(email, new Date(now - retentionMs))).toEqual(expired);
  expect(await provider.sendEmail(email, new Date(now - retentionMs + 10_000))).toEqual(expired);
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(Response.json({ id: "message-id" }));
  expect(await provider.sendEmail(email, new Date(now - retentionMs + 10_001))).toMatchObject({ kind: "accepted" });
});

test("accepts a first-attempt timestamp from a slightly faster PostgreSQL clock", async () => {
  const now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockReturnValue(now);
  const provider = await getProvider();
  fetchMock.mockResolvedValueOnce(Response.json({ id: "message-id" }));
  expect(await provider.sendEmail(email, new Date(now + 250))).toMatchObject({ kind: "accepted" });
});

test("defaults to disabled and makes no request without credentials", async () => {
  vi.stubEnv("EMAIL_DELIVERY_MODE", undefined);
  vi.stubEnv("RESEND_API_KEY", undefined);
  vi.stubEnv("EMAIL_FROM", undefined);
  vi.stubEnv("RESEND_TEST_RECIPIENT", undefined);
  const provider = await getProvider();
  expect(await provider.sendEmail(email, new Date())).toEqual({ kind: "permanent_failure", code: "delivery_disabled" });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("allows only the exact test recipient and never redirects another recipient's message", async () => {
  const provider = await getProvider();
  for (const recipient of ["another-user@example.test", `${testRecipient},other@example.test`, ` ${testRecipient}`]) {
    expect(await provider.sendEmail({ ...email, recipient }, new Date())).toEqual({
      kind: "permanent_failure", code: "test_recipient_mismatch",
    });
  }
  expect(await provider.sendEmail({ ...email, sender: "different@example.test" }, new Date())).toEqual({
    kind: "permanent_failure", code: "sender_mismatch",
  });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("rejects unsafe headers, invalid keys and invalid attempt timestamps before sending", async () => {
  const provider = await getProvider();
  const dispatch = vi.fn();
  expect(await provider.sendEmail({ ...email, subject: "Incident\r\nBcc: other@example.test" }, new Date())).toEqual({
    kind: "permanent_failure", code: "validation_error",
  });
  expect(await provider.sendEmail({ ...email, idempotencyKey: "random-key" }, new Date(), dispatch)).toEqual({
    kind: "permanent_failure", code: "invalid_idempotency_key",
  });
  for (const invalidDate of [new Date(NaN), new Date(Date.now() + 60_000)]) {
    expect(await provider.sendEmail(email, invalidDate, dispatch)).toEqual({ kind: "permanent_failure", code: "validation_error" });
  }
  expect(dispatch).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("checks configuration and blocks raw SDK debug output before initialization", async () => {
  vi.stubEnv("RESEND_DEBUG", "true");
  await expect(getProvider()).rejects.toThrow("Resend SDK debug logging must be disabled");
  expect(fetchMock).not.toHaveBeenCalled();
});
