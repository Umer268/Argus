import { randomInt, timingSafeEqual } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  digestEmailVerificationCode,
  generateEmailVerificationChallengeId,
  generateEmailVerificationCode,
  passwordResetPurpose,
} from "../../src/modules/auth/email-verification/email-verification.otp.js";
import { renderEmailVerification } from "../../src/modules/auth/email-verification/email-verification.template.js";

vi.mock("node:crypto", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:crypto")>(),
  randomInt: vi.fn(),
}));

test("generates six digits and preserves leading zeroes and both range endpoints", () => {
  const random = vi.mocked<(max: number) => number>(randomInt);
  random.mockReturnValueOnce(0).mockReturnValueOnce(42).mockReturnValueOnce(999_999);
  expect(generateEmailVerificationCode()).toBe("000000");
  expect(generateEmailVerificationCode()).toBe("000042");
  expect(generateEmailVerificationCode()).toBe("999999");
  expect(random.mock.calls).toEqual([[1_000_000], [1_000_000], [1_000_000]]);
});

test("generates random challenge UUIDs and binds OTP digests to their full context", () => {
  const challengeId = generateEmailVerificationChallengeId();
  const otherChallengeId = generateEmailVerificationChallengeId();
  expect(challengeId).toMatch(/^[a-f0-9-]{36}$/);
  expect(otherChallengeId).not.toBe(challengeId);
  const secret = Buffer.from("independent-test-secret-for-email-otp");
  const input = { challengeId, purpose: "signup", email: "test@example.test", otp: "000042" };
  const digest = digestEmailVerificationCode(secret, input);
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  expect(timingSafeEqual(Buffer.from(digest), Buffer.from(digestEmailVerificationCode(secret, input)))).toBe(true);
  const alternatives = [{ challengeId: otherChallengeId }, { purpose: "password_reset" }, { email: "other@example.test" }, { otp: "000043" }];
  for (const changed of alternatives) expect(digestEmailVerificationCode(secret, { ...input, ...changed })).not.toBe(digest);
});

test("binds password reset codes to a purpose, account ID, and authentication version", () => {
  const secret = Buffer.from("separate-test-key-for-reset-digests");
  const input = {
    email: "user@example.test", purpose: passwordResetPurpose, otp: "000042",
    challengeId: generateEmailVerificationChallengeId(),
    account: { id: generateEmailVerificationChallengeId(), authVersion: 1 },
  };
  const digest = digestEmailVerificationCode(secret, input);
  expect(digest).not.toBe(digestEmailVerificationCode(secret, { ...input, purpose: "signup" }));
  expect(digest).not.toBe(digestEmailVerificationCode(secret, { ...input, account: undefined }));
  expect(digest).not.toBe(digestEmailVerificationCode(secret, {
    ...input, account: { ...input.account, id: generateEmailVerificationChallengeId() },
  }));
  expect(digest).not.toBe(digestEmailVerificationCode(secret, {
    ...input, account: { ...input.account, authVersion: 2 },
  }));
});

test("renders the OTP and expiration in both bodies and rejects unsafe template inputs", () => {
  const email = renderEmailVerification("000042", 600);
  expect(email.subject).toContain("Argus");
  expect(email.subject).not.toContain("000042");
  for (const body of [email.text, email.html]) {
    expect(body).toContain("000042");
    expect(body).toContain("10 minutes");
  }
  expect(() => renderEmailVerification("<img>", 600)).toThrow("Invalid email verification template input");
});
