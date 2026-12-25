import { createEmailVerificationIdempotencyKey, type EmailProvider, type SendEmailResult } from "@argus/email";
import { beforeEach, expect, test, vi } from "vitest";
import { createIntegrationContext } from "./setup.js";

const api = createIntegrationContext({ productionEmail: true });
const sendEmail = vi.hoisted(() => vi.fn<EmailProvider["sendEmail"]>());
vi.mock("@argus/email", async (importOriginal) => ({
  ...await importOriginal<typeof import("@argus/email")>(),
  getEmailProvider: () => ({ sendEmail }),
}));
const accepted = { kind: "accepted", providerMessageId: "mock-production-email" } as const;
const first = "first@example.test";
const second = "second@example.test";
const password = "synthetic-password-for-testing";

beforeEach(() => { sendEmail.mockReset().mockResolvedValue(accepted); });

async function code(challengeId: string, recipient: string) {
  const key = createEmailVerificationIdempotencyKey(challengeId);
  const findMessage = () => sendEmail.mock.calls.find(([message]) => message.idempotencyKey === key);
  await expect.poll(() => Boolean(findMessage())).toBe(true);
  const [message, firstAttempt] = findMessage()!;
  expect(message.recipient).toBe(recipient);
  expect(firstAttempt).toBeInstanceOf(Date);
  const otp = message.text.match(/\b\d{6}\b/)?.[0];
  if (!otp) throw new Error("Expected a code in the mocked email.");
  return otp;
}

test("delivers signup codes to separate unverified addresses, then sends reset and confirmation to the intended owner", async () => {
  for (const email of [first, second]) {
    const { body } = await api.post("/signup/request-otp", { body: { email } }).expect(202);
    const otp = await code(body.challengeId, email);
    await api.post("/signup", { body: { email, name: "Example User", password, challengeId: body.challengeId, otp } }).expect(201);
  }

  const { body } = await api.post("/forgot-password", { body: { email: second } }).expect(202);
  const otp = await code(body.challengeId, second);
  await api.post("/reset-password", { body: { email: second, challengeId: body.challengeId, otp, newPassword: password + "-new" } }).expect(204);

  await expect.poll(() => sendEmail.mock.calls.length).toBe(4);
  expect(sendEmail.mock.calls.map(([message]) => message.recipient)).toEqual([first, second, second, second]);
  expect(sendEmail.mock.calls[3][0].subject).toBe("Your Argus password was changed");
});

test("returns the same signup response before account lookup or provider completion", async () => {
  await api.createPasswordUser({ email: first, password, name: "Existing User" });
  let complete!: (result: SendEmailResult) => void;
  sendEmail.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
  const lock = await api.db.connect();
  try {
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");

    const existing = await api.post("/signup/request-otp", { body: { email: first } }).timeout({ response: 3_000 }).expect(202);
    const eligible = await api.post("/signup/request-otp", { body: { email: second } }).timeout({ response: 3_000 }).expect(202);
    expect(existing.body).toEqual({ ...eligible.body, challengeId: expect.any(String) });
    expect(sendEmail).not.toHaveBeenCalled();
  } finally {
    await lock.query("ROLLBACK").finally(() => lock.release());
  }
  try {
    await expect.poll(() => sendEmail.mock.calls.length).toBe(1);
    expect(sendEmail.mock.calls[0][0].recipient).toBe(second);
  } finally {
    complete(accepted);
  }
});
