import { randomBytes, randomUUID } from "node:crypto";
import { createAuthIdentity, createUser, findUserByEmail, findUserById, findUserCredentialsByEmail } from "@argus/database";
import type { EmailProvider, SendEmailResult } from "@argus/email";
import { beforeEach, expect, test, vi } from "vitest";
import { AccountAlreadyExistsError, InvalidSignupOtpError } from "../../src/modules/auth/auth.errors.js";
import { verifyPassword } from "../../src/modules/auth/auth.password.js";
import { digestEmailVerificationCode } from "../../src/modules/auth/email-verification/email-verification.otp.js";
import {
  emailVerificationChallengeKey,
  emailVerificationGlobalIssuanceKey,
  emailVerificationIssuanceKey,
} from "../../src/modules/auth/email-verification/email-verification.repository.js";
import { createEmailVerificationService, type EmailVerificationSettings } from
  "../../src/modules/auth/email-verification/email-verification.service.js";
import { createIntegrationContext, hasRefreshCookie, responseCookie } from "./setup.js";

const email = "verification-owner@example.test";
const otherEmail = "other@example.test";
const api = createIntegrationContext({ signupOtpRecipient: email });
const { db, redis, migrate } = api;
const registration = { email, name: "Verification Owner", password: "signup-password-fixture" };
const key = emailVerificationChallengeKey(email);
const issuanceKey = emailVerificationIssuanceKey(email);
const sendEmail = vi.hoisted(() => vi.fn<EmailProvider["sendEmail"]>());
vi.mock("@argus/email", async (importOriginal) => ({
  ...await importOriginal<typeof import("@argus/email")>(),
  getEmailProvider: () => ({ sendEmail }),
}));
const accepted = { kind: "accepted", providerMessageId: "mock-verification-message" } as const;
const testDelivery = {
  EMAIL_DELIVERY_MODE: "test", EMAIL_PROVIDER_TIMEOUT_MS: 10_000,
  RESEND_API_KEY: "verification-test-key", EMAIL_FROM: "Argus <alerts@example.test>", RESEND_TEST_RECIPIENT: email,
} as const;
const settings: EmailVerificationSettings = {
  secret: randomBytes(32), ttlSeconds: 600, maxAttempts: 5, resendCooldownSeconds: 60, globalDailyLimit: 30,
  email: testDelivery,
};
const service = createEmailVerificationService({ db, redis, settings, provider: { sendEmail } });

beforeEach(() => {
  sendEmail.mockReset().mockResolvedValue(accepted);
});

function sentCode() {
  const code = sendEmail.mock.calls.at(-1)?.[0].text.match(/\b[0-9]{6}\b/)?.[0];
  if (!code) throw new Error("Expected a verification email through the mocked provider.");
  return code;
}

async function issue(address = email) {
  const result = await service.requestSignupOtp(address);
  expect(result).toEqual({ status: "sent", challengeId: expect.any(String) });
  if (result.status !== "sent") throw new Error("Expected an issued challenge.");
  return { challengeId: result.challengeId, otp: sentCode() };
}

async function completeSignup(challenge: { challengeId: string; otp: string }, address = email) {
  const { signup } = await import("../../src/modules/auth/auth.service.js");
  return signup(db, { ...registration, email: address, ...challenge }, service);
}

async function ageIssuances(seconds: number) {
  const members = await redis.zRange(issuanceKey, 0, -1);
  const then = Date.now() - seconds * 1_000;
  await redis.zAdd(issuanceKey, members.map((value, index) => ({ value, score: then - members.length + index })));
}

function wrongCode(otp: string): string {
  return otp === "000000" ? "000001" : "000000";
}

async function requestOtp(address = email) {
  const response = await api.post("/signup/request-otp", { body: { email: address }, origin: null })
    .expect(202).expect("Cache-Control", "no-store");
  expect(response.body).toEqual({ challengeId: expect.any(String), expiresInSeconds: 600, resendCooldownSeconds: 60 });
  expect(hasRefreshCookie(response)).toBe(false);
  return response.body.challengeId as string;
}

function submitSignup(challengeId: string, otp: string, address = email) {
  return api.post("/signup", { body: { ...registration, email: address, challengeId, otp }, origin: null });
}

test("runs public OTP signup, password login, refresh rotation, and logout over HTTP", async () => {
  const address = " " + email.toUpperCase() + " ";
  const challengeId = await requestOtp(address);
  const otp = sentCode();
  expect(await findUserByEmail(db, email)).toBeNull();

  const response = await submitSignup(challengeId, otp, address).expect(201).expect("Cache-Control", "no-store");
  expect(response.body).toEqual({
    id: expect.any(String), name: registration.name, email, avatar_url: null,
    created_at: expect.any(String), updated_at: expect.any(String), email_verified_at: expect.any(String),
  });
  expect(hasRefreshCookie(response)).toBe(false);
  expect((await db.query("SELECT id FROM auth_sessions")).rowCount).toBe(0);
  expect(await redis.exists(key)).toBe(0);
  await submitSignup(challengeId, otp).expect(400, { error: "invalid_signup_otp" });
  const login = await api.post("/login", { body: { email, password: registration.password } }).expect(200);
  expect(login.body.user).toEqual(response.body);
  expect(login.body.accessToken).toEqual(expect.any(String));
  const original = responseCookie(login);
  const initialSession = await api.findCookieSession(original.value);

  const refresh = await api.post("/refresh", { cookie: original.pair }).expect(200);
  expect(refresh.body.accessToken).toEqual(expect.any(String));
  const rotated = responseCookie(refresh);
  const rotatedSession = await api.findCookieSession(rotated.value);
  expect(rotatedSession.session.id).toBe(initialSession.session.id);
  expect(rotatedSession.token.id).not.toBe(initialSession.token.id);
  expect((await api.findCookieSession(original.value)).token.consumed_at).toEqual(expect.any(Date));

  const logout = await api.post("/logout", { cookie: rotated.pair }).expect(204);
  expect(responseCookie(logout).expires?.getTime()).toBe(0);
  expect((await api.findCookieSession(rotated.value)).session.revoked_at).toEqual(expect.any(Date));
  await api.post("/refresh", { cookie: rotated.pair }).expect(401);
});

test("registered and out-of-allowlist addresses receive generic responses without using the delivery budget", async () => {
  const log = vi.spyOn(api.logger, "info");
  const existing = await api.createPasswordUser(registration);
  const challengeId = await requestOtp(" " + email.toUpperCase() + " ");
  await requestOtp(otherEmail);
  expect(sendEmail).not.toHaveBeenCalled();
  expect(await redis.zCard(emailVerificationGlobalIssuanceKey)).toBe(0);
  const limited = await api.post("/signup/request-otp", { body: { email } }).expect(429).expect("Retry-After", /^[1-9]\d*$/);
  expect(log).toHaveBeenCalledWith("Signup email", {
    requestId: expect.any(String), stage: "eligibility", category: "account_exists",
  });
  expect(log).toHaveBeenCalledWith("Signup email", {
    requestId: expect.any(String), stage: "eligibility", category: "test_recipient_mismatch",
  });
  expect(log).toHaveBeenCalledWith("Signup email", {
    requestId: limited.headers["x-request-id"], stage: "issuance", category: "cooldown",
  });
  const entries = JSON.stringify(log.mock.calls);
  for (const value of [email, otherEmail, challengeId, registration.password]) {
    expect(entries.includes(value)).toBe(false);
  }
  await submitSignup(challengeId, "123456").expect(400, { error: "invalid_signup_otp" });
  expect(await findUserByEmail(db, email)).toEqual(existing);
});

test("distinguishes local validation from a Resend failure without logging message contents", async () => {
  const log = vi.spyOn(api.logger, "info");
  sendEmail.mockResolvedValueOnce({ kind: "permanent_failure", code: "invalid_idempotency_key" });
  const first = await requestOtp();
  expect(log).toHaveBeenCalledWith("Signup email", {
    requestId: expect.any(String), stage: "provider_preflight", category: "invalid_idempotency_key",
  });
  await ageIssuances(65);
  sendEmail.mockImplementationOnce(async (_input, _started, onDispatch) => {
    onDispatch?.();
    return { kind: "permanent_failure", code: "authentication_error" };
  });
  const second = await requestOtp();
  expect(log).toHaveBeenCalledWith("Signup email", {
    requestId: expect.any(String), stage: "resend", category: "dispatch_started",
  });
  expect(log).toHaveBeenCalledWith("Signup email", {
    requestId: expect.any(String), stage: "resend", category: "authentication_error",
  });
  const entries = JSON.stringify(log.mock.calls).replace(/[0-9a-f-]{36}/g, "");
  for (const value of [email, first, second, sentCode(), process.env.RESEND_API_KEY!]) {
    expect(entries.includes(value)).toBe(false);
  }
});

test("HTTP signup rejects malformed codes and codes issued to a different email", async () => {
  const challengeId = await requestOtp();
  const otp = sentCode();
  for (const malformedOtp of [123456, "12345", "12345a", "123456\n"]) {
    const response = await api.post("/signup", { body: { ...registration, challengeId, otp: malformedOtp } }).expect(400);
    expect(response.body.error).toBe("invalid_request_body");
  }
  await submitSignup(challengeId, otp, otherEmail).expect(400, { error: "invalid_signup_otp" });
  expect(await redis.hGet(key, "incorrectAttempts")).toBe("0");
  expect(await findUserByEmail(db, email)).toBeNull();
  expect(await findUserByEmail(db, otherEmail)).toBeNull();
});

test("expired OTPs fail over HTTP", async () => {
  const challengeId = await requestOtp();
  const otp = sentCode();
  await redis.pExpire(key, 1);
  await expect.poll(() => redis.exists(key)).toBe(0);
  await submitSignup(challengeId, otp).expect(400, { error: "invalid_signup_otp" });
  expect(await findUserByEmail(db, email)).toBeNull();
});

test("the fifth incorrect submission returns the OTP attempt limit over HTTP", async () => {
  const challengeId = await requestOtp();
  const otp = sentCode();
  for (let count = 1; count < 5; count++) {
    await submitSignup(challengeId, wrongCode(otp)).expect(400, { error: "invalid_signup_otp" });
  }
  await submitSignup(challengeId, wrongCode(otp)).expect(429, { error: "signup_otp_attempts_exhausted" });
  expect(await findUserByEmail(db, email)).toBeNull();
});

test("HTTP signup returns a conflict if an account was created after OTP issuance", async () => {
  const challengeId = await requestOtp();
  const existing = await api.createPasswordUser({ ...registration, name: "Existing Account" });
  const originalCredentials = await findUserCredentialsByEmail(db, email);
  await submitSignup(challengeId, sentCode()).expect(409, { error: "account_already_exists" });
  expect(await findUserByEmail(db, email)).toEqual(existing);
  expect(await findUserCredentialsByEmail(db, email)).toEqual(originalCredentials);
});

test("concurrent HTTP signup submissions create exactly one account", async () => {
  const challengeId = await requestOtp();
  const otp = sentCode();
  const results = await Promise.all([submitSignup(challengeId, otp), submitSignup(challengeId, otp)]);
  expect(results.filter(({ status }) => status === 201)).toHaveLength(1);
  expect([400, 409]).toContain(results.find(({ status }) => status !== 201)?.status);
  expect((await db.query("SELECT id FROM users")).rowCount).toBe(1);
  expect(await redis.exists(key)).toBe(0);
});

test("HTTP signup can retry the same OTP after PostgreSQL rejects the first insert", async () => {
  const challengeId = await requestOtp();
  const otp = sentCode();
  const expiresAt = await redis.pExpireTime(key);
  await db.query("ALTER TABLE users ADD CONSTRAINT reject_verified_signup CHECK (email_verified_at IS NULL) NOT VALID");
  try {
    await submitSignup(challengeId, otp).expect(500, { error: "internal_server_error" });
    expect(await findUserByEmail(db, email)).toBeNull();
    expect(await redis.pExpireTime(key)).toBe(expiresAt);
  } finally {
    await db.query("ALTER TABLE users DROP CONSTRAINT reject_verified_signup");
  }
  await submitSignup(challengeId, otp).expect(201);
  expect(await redis.exists(key)).toBe(0);
});

test("OTP HTTP requests enforce the normalized hourly email limit and the rolling daily delivery budget", async () => {
  await api.post("/signup/request-otp", { body: { email: "invalid" } }).expect(400);
  await requestOtp();
  await api.post("/signup/request-otp", { body: { email: " " + email.toUpperCase() + " " } })
    .expect(429, { error: "rate_limit_exceeded" }).expect("Retry-After", /^[1-9]\d*$/);
  await ageIssuances(65);
  await requestOtp();
  await ageIssuances(65);
  const third = await api.post("/signup/request-otp", { body: { email } }).expect(202);
  const wait = Number(third.headers["retry-after"]);
  expect(wait).toBeGreaterThan(60);
  const blocked = await api.post("/signup/request-otp", { body: { email } }).expect(429);
  expect(Number(blocked.headers["retry-after"])).toBeGreaterThanOrEqual(wait - 1);
  expect(Number(blocked.headers["retry-after"])).toBeLessThanOrEqual(wait);
  await ageIssuances(3_601);

  await redis.zAdd(emailVerificationGlobalIssuanceKey, Array.from({ length: 27 }, () => ({
    value: randomUUID(), score: Date.now(),
  })));
  await api.post("/signup/request-otp", { body: { email } }).expect(429).expect("Retry-After", /^[1-9]\d*$/);
  expect(sendEmail).toHaveBeenCalledTimes(3);
  const members = await redis.zRange(emailVerificationGlobalIssuanceKey, 0, -1);
  await redis.zAdd(emailVerificationGlobalIssuanceKey, [{ value: members[0], score: Date.now() - 86_401_000 }]);
  await requestOtp();
  expect(await redis.zCard(emailVerificationGlobalIssuanceKey)).toBe(30);
  expect(sendEmail).toHaveBeenCalledTimes(4);
});

test("concurrent admissions across addresses share the configurable delivery budget", async () => {
  const makeService = (recipient: string) => createEmailVerificationService({
    db, redis, provider: { sendEmail },
    settings: { ...settings, globalDailyLimit: 1, email: { ...testDelivery, RESEND_TEST_RECIPIENT: recipient } },
  });
  const results = await Promise.all([makeService(email).requestSignupOtp(email), makeService(otherEmail).requestSignupOtp(otherEmail)]);
  expect(results.map(({ status }) => status).sort()).toEqual(["rate_limited", "sent"]);
  expect(await redis.zCard(emailVerificationGlobalIssuanceKey)).toBe(1);
  expect(sendEmail).toHaveBeenCalledTimes(1);
});

test("issuance normalizes the address, sends the OTP, and stores only its digest before an account exists", async () => {
  const { challengeId, otp } = await issue(" " + email.toUpperCase() + " ");
  const stored = await redis.hGetAll(key);
  expect(stored).toEqual({ id: challengeId, state: "pending", incorrectAttempts: "0", digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(Object.values(stored)).not.toContain(otp);
  const ttlMs = await redis.pTTL(key);
  expect(ttlMs).toBeGreaterThan(590_000);
  expect(ttlMs).toBeLessThanOrEqual(600_000);
  expect(sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    recipient: email, idempotencyKey: `argus-email-verification/${challengeId}`, text: expect.stringContaining("10 minutes"),
  }), expect.any(Date), expect.any(Function));

  expect(await findUserByEmail(db, email)).toBeNull();
  expect(await service.verifySignupOtp(email, challengeId, otp)).toEqual({ status: "verified", email, challengeId });
  expect(await findUserByEmail(db, email)).toBeNull();
  expect(await redis.hGet(key, "state")).toBe("validated");
});

test("password signup creates a verified user with a password hash and finalizes the challenge", async () => {
  const challenge = await issue();
  const user = await completeSignup({ ...challenge, challengeId: challenge.challengeId.toUpperCase() }, " " + email.toUpperCase() + " ");
  expect(user).toEqual({
    id: expect.any(String), email, name: registration.name, email_verified_at: expect.any(Date),
    avatar_url: null, created_at: expect.any(Date), updated_at: expect.any(Date),
  });
  expect(await findUserById(db, user.id)).toEqual(user);
  const credentials = await findUserCredentialsByEmail(db, email);
  expect(credentials?.password_hash).toEqual(expect.any(String));
  expect(credentials?.password_hash).not.toBe(registration.password);
  expect(await verifyPassword(registration.password, credentials!.password_hash!)).toBe(true);
  expect((await db.query("SELECT id FROM auth_sessions")).rowCount).toBe(0);
  expect(await redis.exists(key)).toBe(0);
  expect(await service.verifySignupOtp(email, challenge.challengeId, challenge.otp)).toEqual({ status: "invalid_code" });
  await expect(completeSignup(challenge)).rejects.toBeInstanceOf(InvalidSignupOtpError);
});

test("malformed, incorrect and expired codes cannot create an account, and attempts preserve the original TTL", async () => {
  const { challengeId, otp } = await issue();
  await redis.pExpire(key, 5_000);
  await expect(completeSignup({ challengeId, otp: "" })).rejects.toMatchObject({ status: "invalid_code" });
  expect(await redis.hGet(key, "incorrectAttempts")).toBe("0");
  await expect(completeSignup({ challengeId, otp: wrongCode(otp) })).rejects.toMatchObject({ status: "invalid_code" });
  expect(await redis.hGet(key, "incorrectAttempts")).toBe("1");
  expect(await redis.pTTL(key)).toBeLessThanOrEqual(5_000);
  await redis.pExpire(key, 1);
  await expect.poll(() => redis.exists(key), { interval: 10, timeout: 1_000 }).toBe(0);
  await expect(completeSignup({ challengeId, otp })).rejects.toMatchObject({ status: "invalid_code" });
  expect(await findUserByEmail(db, email)).toBeNull();
});

test("five incorrect attempts exhaust the challenge even under parallel requests", async () => {
  const { challengeId, otp } = await issue();
  const failures = await Promise.all(Array.from({ length: 6 }, () => service.verifySignupOtp(email, challengeId, wrongCode(otp))));
  expect(failures.filter(({ status }) => status === "invalid_code")).toHaveLength(4);
  expect(failures.filter(({ status }) => status === "attempts_exhausted")).toHaveLength(2);
  expect(await redis.hGet(key, "incorrectAttempts")).toBe("5");
  await expect(completeSignup({ challengeId, otp })).rejects.toMatchObject({ status: "attempts_exhausted" });
  expect(await findUserByEmail(db, email)).toBeNull();
});

test("the cooldown and rolling hourly limit apply across case variants and simultaneous issuance calls", async () => {
  const simultaneous = await Promise.all([
    service.requestSignupOtp(email), service.requestSignupOtp(" " + email.toUpperCase() + " "),
  ]);
  expect(simultaneous.map(({ status }) => status).sort()).toEqual(["cooldown", "sent"]);
  expect(simultaneous.find(({ status }) => status === "cooldown")).toMatchObject({ retryAfterSeconds: expect.any(Number) });
  expect(sendEmail).toHaveBeenCalledTimes(1);

  await ageIssuances(65);
  await issue();
  await ageIssuances(65);
  const third = await service.requestSignupOtp(email);
  expect(third).toMatchObject({ status: "sent", resendAfterSeconds: expect.any(Number) });
  if (third.status === "sent") expect(third.resendAfterSeconds).toBeGreaterThan(60);
  await ageIssuances(65);
  expect(await service.requestSignupOtp(email)).toMatchObject({ status: "rate_limited", retryAfterSeconds: expect.any(Number) });
  expect(sendEmail).toHaveBeenCalledTimes(3);
  await ageIssuances(3_601);
  await issue();
  expect(sendEmail).toHaveBeenCalledTimes(4);
});

test("a resend replaces the previous pending challenge", async () => {
  const first = await issue();
  await ageIssuances(65);
  const second = await issue();
  expect(second.challengeId).not.toBe(first.challengeId);
  expect(await service.verifySignupOtp(email, first.challengeId, first.otp)).toEqual({ status: "invalid_code" });
  expect(await redis.hGet(key, "incorrectAttempts")).toBe("0");
  expect(await service.verifySignupOtp(email, second.challengeId, second.otp)).toMatchObject({ status: "verified" });
});

test("competing signup requests create only one account", async () => {
  const challenge = await issue();
  const results = await Promise.allSettled([completeSignup(challenge), completeSignup(challenge)]);
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  const rejected = results.find((result) => result.status === "rejected");
  expect([InvalidSignupOtpError, AccountAlreadyExistsError]).toContain(rejected?.reason.constructor);
  expect((await db.query("SELECT id FROM users")).rowCount).toBe(1);
  expect(await redis.exists(key)).toBe(0);
});

test("malformed and ineligible addresses do not receive verification email", async () => {
  expect(await service.requestSignupOtp("invalid-address")).toEqual({ status: "invalid_email" });
  expect(await service.requestSignupOtp(otherEmail)).toEqual({ status: "accepted", challengeId: expect.any(String) });
  expect(await redis.exists(emailVerificationIssuanceKey(otherEmail))).toBe(1);
  expect(await redis.zCard(emailVerificationGlobalIssuanceKey)).toBe(0);
  expect(sendEmail).not.toHaveBeenCalled();
});

test("a challenge cannot verify another email or a digest bound to another purpose", async () => {
  const { challengeId, otp } = await issue();
  await expect(completeSignup({ challengeId, otp }, otherEmail)).rejects.toMatchObject({ status: "invalid_code" });
  expect(await redis.hGet(key, "incorrectAttempts")).toBe("0");
  const digest = digestEmailVerificationCode(settings.secret, { challengeId, email, otp, purpose: "password_reset" });
  await redis.hSet(key, "digest", digest);
  await expect(completeSignup({ challengeId, otp })).rejects.toMatchObject({ status: "invalid_code" });
  expect((await db.query("SELECT id FROM users")).rowCount).toBe(0);
});

test.each(["password", "google"])("an existing %s account cannot be changed or linked using an OTP issued before it existed", async (provider) => {
  const challenge = await issue();
  const existingHash = provider === "password" ? "existing-password-hash" : null;
  const existing = await createUser(db, { email, name: "Existing Account", password_hash: existingHash });
  const identity = provider === "google" ? await createAuthIdentity(db, {
    user_id: existing.id, provider, provider_user_id: "existing-google-subject",
  }) : null;

  expect(sendEmail).toHaveBeenCalledTimes(1);
  expect(await service.requestSignupOtp(email)).toMatchObject({ status: "cooldown" });
  await expect(completeSignup(challenge, email.toUpperCase())).rejects.toBeInstanceOf(AccountAlreadyExistsError);
  expect(await findUserByEmail(db, email)).toEqual(existing);
  expect(await findUserCredentialsByEmail(db, email)).toMatchObject({ password_hash: existingHash });
  expect((await db.query("SELECT * FROM auth_identities")).rows).toEqual(identity ? [identity] : []);
});

test("changing a verified user's email clears its verification timestamp", async () => {
  const user = await completeSignup(await issue());
  await db.query("UPDATE users SET email = $2 WHERE id = $1", [user.id, otherEmail]);
  expect(await findUserById(db, user.id)).toMatchObject({ email: otherEmail, email_verified_at: null });
});

test("a valid challenge resumes after a PostgreSQL insert failure without renewing its TTL", async () => {
  const challenge = await issue();
  const expiresAt = await redis.pExpireTime(key);
  await db.query("ALTER TABLE users ADD CONSTRAINT reject_email_verification CHECK (email_verified_at IS NULL) NOT VALID");
  try {
    await expect(completeSignup(challenge)).rejects.toMatchObject({
      code: "23514", constraint: "reject_email_verification",
    });
    expect(await findUserByEmail(db, email)).toBeNull();
    expect(await redis.hGet(key, "state")).toBe("validated");
    expect(await redis.pExpireTime(key)).toBe(expiresAt);
    await ageIssuances(65);
    expect(await service.requestSignupOtp(email)).toMatchObject({ status: "verification_in_progress", retryAfterSeconds: expect.any(Number) });
    expect(sendEmail).toHaveBeenCalledTimes(1);
  } finally {
    await db.query("ALTER TABLE users DROP CONSTRAINT reject_email_verification");
  }
  await expect(completeSignup(challenge)).resolves.toMatchObject({ email_verified_at: expect.any(Date) });
  expect(await redis.exists(key)).toBe(0);
});

test("an ambiguous provider timeout preserves the challenge without reporting confirmed delivery", async () => {
  sendEmail.mockResolvedValueOnce({ kind: "uncertain", code: "request_timeout" });
  const result = await service.requestSignupOtp(email);
  expect(result).toEqual({ status: "delivery_uncertain", challengeId: expect.any(String) });
  expect(await redis.hGet(key, "state")).toBe("pending");
  expect(await service.verifySignupOtp(email, "challengeId" in result ? result.challengeId : "", sentCode())).toMatchObject({ status: "verified" });
});

test("a definite provider rejection clears only its challenge and keeps the resend limit", async () => {
  sendEmail.mockResolvedValueOnce({ kind: "permanent_failure", code: "validation_error" });
  expect(await service.requestSignupOtp(email)).toEqual({ status: "delivery_failed", challengeId: expect.any(String) });
  expect(await redis.exists(key)).toBe(0);
  expect(await redis.zCard(issuanceKey)).toBe(1);
  expect(await service.requestSignupOtp(email)).toMatchObject({ status: "cooldown" });
});

test("a late provider rejection cannot delete a replacement challenge", async () => {
  let complete!: (delivery: SendEmailResult) => void;
  const delayed = new Promise<SendEmailResult>((resolve) => { complete = resolve; });
  sendEmail.mockReturnValueOnce(delayed);
  const first = service.requestSignupOtp(email);
  try {
    await expect.poll(() => sendEmail.mock.calls.length).toBe(1);
    await ageIssuances(65);
    const replacement = await issue();
    complete({ kind: "permanent_failure", code: "provider_rejected" });
    expect(await first).toEqual({ status: "delivery_failed", challengeId: expect.any(String) });
    expect(await redis.hGet(key, "id")).toBe(replacement.challengeId);
    expect(await service.verifySignupOtp(email, replacement.challengeId, replacement.otp)).toMatchObject({ status: "verified" });
  } finally {
    complete({ kind: "permanent_failure", code: "provider_rejected" });
    await first;
  }
});

test("the migration leaves accounts created before email verification unverified", async () => {
  const legacyId = randomUUID();
  const rollback = await migrate("down", 5);
  try {
    expect(rollback.map(({ name }) => name)).toEqual([
      "017_index_published_outbox_retention", "016_add_user_auth_version", "015_add_monitor_check_retention", "014_add_notification_history_index",
      "013_add_user_email_verification",
    ]);
    await db.query("INSERT INTO users (id, email, name) VALUES ($1, $2, $3)", [legacyId, "legacy@example.test", "Legacy"]);
  } finally {
    await migrate("up");
  }
  expect(await findUserById(db, legacyId)).toMatchObject({ email_verified_at: null });
});
