import { createHmac, randomInt, randomUUID } from "node:crypto";

export const emailVerificationCodePattern = /^[0-9]{6}$/;
export const signupVerificationPurpose = "signup";
export const passwordResetPurpose = "PASSWORD_RESET";
export const passwordResetTtlSeconds = 600;
export const passwordResetCooldownSeconds = 60;
export const passwordResetMaxAttempts = 5;

export function generateEmailVerificationCode(): string {
  return randomInt(1_000_000).toString().padStart(6, "0");
}

export function generateEmailVerificationChallengeId(): string {
  return randomUUID();
}

export function digestEmailVerificationCode(
  secret: Buffer,
  { challengeId, purpose, email, otp, account }: {
    challengeId: string; purpose: string; email: string; otp: string;
    account?: { id: string; authVersion: number };
  },
): string {
  const fields: Array<string | number> = ["argus-email-verification", purpose, challengeId, email, otp];
  if (account) fields.push(account.id, account.authVersion);
  return createHmac("sha256", secret)
    .update(JSON.stringify(fields))
    .digest("hex");
}
